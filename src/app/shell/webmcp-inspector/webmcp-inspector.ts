import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  linkedSignal,
  signal,
} from '@angular/core';
import { MatIcon } from '@angular/material/icon';
import type { AuditOutcome } from '../../core/domain/access-policy';
import type { RegisteredToolMeta, ToolScopeKind } from '../../core/domain/tool-registry';
import { AccessControlStore } from '../../core/state/access-control-store';
import { CLOCK } from '../../core/state/clock';
import { TOOL_CATALOG } from '../../core/webmcp/tool-catalog';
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

const EMPTY_AUDIT = 'No tool calls yet. Try the Simulator in the WebMCP Inspector.';

export type InspectorTab = 'tools' | 'simulator' | 'audit';

interface InspectorTabDef {
  id: InspectorTab;
  label: string;
}

const TABS: readonly InspectorTabDef[] = [
  { id: 'tools', label: 'Active Tools' },
  { id: 'simulator', label: 'Simulator' },
  { id: 'audit', label: 'Live Audit Feed' },
];

/** The payload a tool the catalog does not know gets: no fields, plus one it cannot accept. */
const UNKNOWN_TOOL_MALFORMED = { injected: true };

/** The result panel of the Simulator. */
interface SimulatorRun {
  toolName: string;
  tokens: JsonToken[];
  /** `{n.n} ms` */
  latency: string;
  /** The `outcome` of a guard rejection, when the result is one. */
  outcome: string | null;
}

type PayloadParse = { ok: true; value: Record<string, unknown> } | { ok: false; message: string };

function parsePayload(text: string): PayloadParse {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'unreadable text';
    return { ok: false, message: `That is not valid JSON (${detail}). Fix it, then run again.` };
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {
      ok: false,
      message: 'The payload must be a JSON object, like {"key": "value"}. Fix it, then run again.',
    };
  }
  return { ok: true, value: value as Record<string, unknown> };
}

function exampleFor(toolName: string | null): string {
  const entry = TOOL_CATALOG.find((candidate) => candidate.name === toolName);
  return prettyJson(entry?.example ?? {});
}

function malformedFor(toolName: string): string {
  const entry = TOOL_CATALOG.find((candidate) => candidate.name === toolName);
  return prettyJson(entry?.malformedExample ?? UNKNOWN_TOOL_MALFORMED);
}

function outcomeOf(result: unknown): string | null {
  if (typeof result !== 'object' || result === null) return null;
  const { outcome } = result as { outcome?: unknown };
  return typeof outcome === 'string' ? outcome : null;
}

/** Badge text for each audit outcome (the raw outcome name, as it appears in exports). */
export const OUTCOME_LABEL: Readonly<Record<AuditOutcome, string>> = {
  SUCCESS: 'SUCCESS',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  POLICY_BLOCKED: 'POLICY_BLOCKED',
  PENDING_APPROVAL: 'PENDING_APPROVAL',
  DECLINED_BY_USER: 'DECLINED_BY_USER',
  CANCELLED: 'CANCELLED',
  RUNTIME_ERROR: 'RUNTIME_ERROR',
};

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
  private readonly acl = inject(AccessControlStore);
  private readonly clock = inject(CLOCK);
  private stopFeedback: (() => void) | null = null;
  private runController: AbortController | null = null;

  protected readonly tabs = TABS;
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

  /** Tools the browser refused to register, newest first. */
  protected readonly registrationErrors = computed(() =>
    [...this.bridge.registrationErrors()].reverse(),
  );

  protected readonly copyAnnouncement = computed(() => {
    const result = this.copyResult();
    if (!result) return '';
    return result.ok ? 'Copied to the clipboard' : 'Copy is not available in this browser';
  });

  // Simulator ----------------------------------------------------------------------------------

  protected readonly simulatorTools = computed(() => this.bridge.tools().map((tool) => tool.name));

  /** The tool to run: kept while it stays registered, otherwise the first one on the list. */
  protected readonly selectedTool = linkedSignal<readonly RegisteredToolMeta[], string | null>({
    source: () => this.bridge.tools(),
    computation: (tools, previous) => {
      const kept = previous?.value;
      return kept && tools.some((tool) => tool.name === kept) ? kept : (tools[0]?.name ?? null);
    },
  });

  /** The JSON text box. Choosing another tool replaces it with that tool's catalog example. */
  protected readonly payload = linkedSignal<string | null, string>({
    source: this.selectedTool,
    computation: (toolName) => exampleFor(toolName),
  });

  protected readonly payloadError = signal<string | null>(null);
  protected readonly running = signal(false);
  protected readonly lastRun = signal<SimulatorRun | null>(null);
  protected readonly runAnnouncement = computed(() => {
    const run = this.lastRun();
    return run ? `${run.toolName} finished in ${run.latency}.` : '';
  });

  // Live Audit Feed ----------------------------------------------------------------------------

  /** Newest first, exactly as the access control store keeps it. */
  protected readonly auditRows = computed(() => this.acl.audit());
  protected readonly outcomeLabel = OUTCOME_LABEL;
  protected readonly emptyAuditText = EMPTY_AUDIT;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.stopFeedback?.();
      this.runController?.abort();
    });
  }

  protected selectTab(tab: InspectorTab): void {
    this.activeTab.set(tab);
  }

  /** Arrow keys, Home and End move between tabs (the tab list is one tab stop). */
  protected moveTab(event: KeyboardEvent): void {
    const keys: Readonly<Record<string, number>> = { ArrowRight: 1, ArrowLeft: -1 };
    const ids = this.tabs.map((tab) => tab.id);
    const current = ids.indexOf(this.activeTab());
    let next: number;
    if (event.key in keys) next = (current + keys[event.key] + ids.length) % ids.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = ids.length - 1;
    else return;
    event.preventDefault();
    this.activeTab.set(ids[next]);
    const list = event.currentTarget;
    if (list instanceof HTMLElement) {
      list.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
    }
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

  protected selectTool(event: Event): void {
    if (event.target instanceof HTMLSelectElement) this.selectedTool.set(event.target.value);
  }

  protected editPayload(event: Event): void {
    if (!(event.target instanceof HTMLTextAreaElement)) return;
    this.payload.set(event.target.value);
    this.payloadError.set(null);
  }

  /** Fills the text box with a payload that breaks the schema several ways, then runs it. */
  protected async runMalformedTest(): Promise<void> {
    const toolName = this.selectedTool();
    if (!toolName || this.running()) return;
    this.payload.set(malformedFor(toolName));
    await this.executeTool();
  }

  /** Calls the registered tool as the Dev Simulator. The call goes through ToolGuard like any other. */
  protected async executeTool(): Promise<void> {
    const toolName = this.selectedTool();
    if (!toolName || this.running()) return;

    const parsed = parsePayload(this.payload());
    if (!parsed.ok) {
      this.payloadError.set(parsed.message);
      return;
    }
    this.payloadError.set(null);

    const controller = new AbortController();
    this.runController = controller;
    this.running.set(true);
    try {
      const { result, latencyMs } = await this.bridge.invoke(toolName, parsed.value, {
        source: 'dev_simulator',
        signal: controller.signal,
      });
      this.lastRun.set({
        toolName,
        tokens: tokenizeJson(prettyJson(result)),
        latency: `${latencyMs.toFixed(1)} ms`,
        outcome: outcomeOf(result),
      });
    } finally {
      if (this.runController === controller) this.runController = null;
      this.running.set(false);
    }
  }

  protected cancelRun(): void {
    this.runController?.abort();
  }

  private showCopyResult(key: string, ok: boolean): void {
    this.stopFeedback?.();
    this.copyResult.set({ key, ok });
    this.stopFeedback = this.clock.after(COPY_FEEDBACK_MS, () => {
      this.stopFeedback = null;
      this.copyResult.set(null);
    });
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
