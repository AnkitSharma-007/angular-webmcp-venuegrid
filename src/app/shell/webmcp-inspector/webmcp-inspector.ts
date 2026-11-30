import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { MatIcon } from '@angular/material/icon';
import type { RegisteredToolMeta, ToolScopeKind } from '../../core/domain/tool-registry';
import { CLOCK } from '../../core/state/clock';
import { WebMcpBridge } from '../../core/webmcp/webmcp-bridge';
import type { WebMcpMode } from '../../core/webmcp/webmcp-runtime';

/** How long a Copy button says "Copied" before it goes back to "Copy". */
export const COPY_FEEDBACK_MS = 1_600;

export type JsonTokenKind = 'key' | 'string' | 'literal' | 'punct' | 'space';

export interface JsonToken {
  kind: JsonTokenKind;
  text: string;
}

const JSON_TOKEN =
  /("(?:\\.|[^"\\])*")(\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}[\],:]|\s+/gy;

/**
 * Splits pretty-printed JSON into tokens so the Inspector can tint keys and strings. The text always
 * comes from `JSON.stringify`, so every character belongs to exactly one token.
 */
export function tokenizeJson(text: string): JsonToken[] {
  const tokens: JsonToken[] = [];
  JSON_TOKEN.lastIndex = 0;
  let match = JSON_TOKEN.exec(text);
  while (match !== null) {
    const [whole, quoted, colon] = match;
    if (quoted !== undefined) {
      tokens.push({ kind: colon === undefined ? 'string' : 'key', text: quoted });
      if (colon !== undefined) tokens.push({ kind: 'punct', text: colon });
    } else if (/^\s+$/.test(whole)) {
      tokens.push({ kind: 'space', text: whole });
    } else if (/^[{}[\],:]$/.test(whole)) {
      tokens.push({ kind: 'punct', text: whole });
    } else {
      tokens.push({ kind: 'literal', text: whole });
    }
    match = JSON_TOKEN.exec(text);
  }
  return tokens;
}

export function prettyJson(value: unknown): string {
  return JSON.stringify(value, null, 2) ?? 'null';
}

/** One pretty-printed schema of an expanded tool. */
interface SchemaBlock {
  /** Unique within the list, for `@for` tracking and for the Copy feedback. */
  key: string;
  label: string;
  text: string;
  tokens: JsonToken[];
}

interface ToolRow {
  tool: RegisteredToolMeta;
  isOpen: boolean;
  /** Element id of the expanded panel. */
  panelId: string;
  blocks: SchemaBlock[];
}

interface ToolGroup {
  scope: ToolScopeKind;
  label: string;
  rows: ToolRow[];
}

export const SCOPE_LABEL: Readonly<Record<ToolScopeKind, string>> = {
  APP: 'APP',
  ROUTE: 'ROUTE',
  EPHEMERAL: 'EPHEMERAL',
  SIGNAL_FORM: 'SIGNAL FORM',
  UNKNOWN: 'UNKNOWN',
};

const SCOPE_HINT: Readonly<Record<ToolScopeKind, string>> = {
  APP: 'Always available',
  ROUTE: 'While a view is open',
  EPHEMERAL: 'While a table is focused',
  SIGNAL_FORM: 'While the form is open',
  UNKNOWN: 'Not part of the VenueGrid catalog',
};

const MODE_LABEL: Readonly<Record<WebMcpMode, string>> = {
  native: 'Native Chrome WebMCP',
  polyfill: 'Polyfill runtime',
  unavailable: 'Unavailable',
};

const EMPTY_TOOLS =
  'No WebMCP tools are registered. The runtime is unavailable in insecure contexts; open the app on localhost or HTTPS.';

type InspectorTab = 'tools';

interface InspectorTabDef {
  id: InspectorTab;
  label: string;
}

/**
 * The developer drawer. The header names the WebMCP runtime and counts the registered tools; the
 * tabs list the tools that are live right now, let a developer run them, and show every call.
 */
@Component({
  selector: 'vg-webmcp-inspector',
  imports: [MatIcon],
  templateUrl: './webmcp-inspector.html',
  styleUrl: './webmcp-inspector.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class WebMcpInspector {
  private readonly bridge = inject(WebMcpBridge);
  private readonly clock = inject(CLOCK);
  private stopFeedback: (() => void) | null = null;

  protected readonly tabs: readonly InspectorTabDef[] = [{ id: 'tools', label: 'Active Tools' }];
  protected readonly activeTab = signal<InspectorTab>('tools');

  protected readonly emptyToolsText = EMPTY_TOOLS;
  protected readonly scopeLabel = SCOPE_LABEL;
  protected readonly scopeHint = SCOPE_HINT;

  // Header -------------------------------------------------------------------------------------

  protected readonly mode = computed(() => this.bridge.runtimeMode());
  protected readonly modeLabel = computed(() => MODE_LABEL[this.mode()]);
  protected readonly toolCount = computed(() => this.bridge.toolCount());
  protected readonly countLabel = computed(() => {
    const count = this.toolCount();
    return `${count} ${count === 1 ? 'tool' : 'tools'}`;
  });

  // Active Tools -------------------------------------------------------------------------------

  private readonly openNames = signal<ReadonlySet<string>>(new Set());

  /** What the last Copy press did: `key` identifies the button, `ok` tells success from failure. */
  protected readonly copyResult = signal<{ key: string; ok: boolean } | null>(null);

  protected readonly groups = computed<ToolGroup[]>(() => {
    const open = this.openNames();
    const groups: ToolGroup[] = [];
    for (const tool of this.bridge.tools()) {
      let group = groups.find((candidate) => candidate.scope === tool.scope);
      if (!group) {
        group = { scope: tool.scope, label: SCOPE_LABEL[tool.scope], rows: [] };
        groups.push(group);
      }
      const isOpen = open.has(tool.name);
      group.rows.push({
        tool,
        isOpen,
        panelId: `vg-tool-${tool.name}`,
        blocks: isOpen ? schemaBlocks(tool) : [],
      });
    }
    return groups;
  });

  protected readonly copyAnnouncement = computed(() => {
    const result = this.copyResult();
    if (!result) return '';
    return result.ok ? 'Copied to the clipboard' : 'Copy is not available in this browser';
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopFeedback?.());
  }

  protected selectTab(tab: InspectorTab): void {
    this.activeTab.set(tab);
  }

  protected toggleTool(name: string): void {
    this.openNames.update((open) => {
      const next = new Set(open);
      if (!next.delete(name)) next.add(name);
      return next;
    });
  }

  protected async copySchema(block: SchemaBlock): Promise<void> {
    const writeText = navigator.clipboard?.writeText?.bind(navigator.clipboard);
    let ok = false;
    if (writeText) {
      try {
        await writeText(block.text);
        ok = true;
      } catch {
        ok = false;
      }
    }
    this.showCopyResult(block.key, ok);
  }

  protected isCopied(block: SchemaBlock): boolean {
    const result = this.copyResult();
    return result?.key === block.key && result.ok;
  }

  protected copyFailed(block: SchemaBlock): boolean {
    const result = this.copyResult();
    return result?.key === block.key && !result.ok;
  }

  private showCopyResult(key: string, ok: boolean): void {
    this.stopFeedback?.();
    this.copyResult.set({ key, ok });
    const stop = this.clock.every(COPY_FEEDBACK_MS, () => {
      stop();
      if (this.stopFeedback === stop) this.stopFeedback = null;
      this.copyResult.set(null);
    });
    this.stopFeedback = stop;
  }
}

function schemaBlocks(tool: RegisteredToolMeta): SchemaBlock[] {
  const blocks: SchemaBlock[] = [toBlock(tool.name, 'input', 'Input schema', tool.inputSchema)];
  if (tool.outputSchema) {
    blocks.push(toBlock(tool.name, 'output', 'Output schema', tool.outputSchema));
  }
  return blocks;
}

function toBlock(toolName: string, part: string, label: string, schema: unknown): SchemaBlock {
  const text = prettyJson(schema);
  return { key: `${toolName}:${part}`, label, text, tokens: tokenizeJson(text) };
}
