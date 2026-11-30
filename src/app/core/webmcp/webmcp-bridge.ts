import { DestroyRef, Service, computed, inject, signal } from '@angular/core';
import type { RegisteredToolMeta, ToolScopeKind } from '../domain/tool-registry';
import { CLOCK } from '../state/clock';
import { TOOL_CATALOG, VG_INVOCATION_SOURCE, type ToolCatalogEntry } from './tool-catalog';
import {
  GuardRejectionSchema,
  TOOL_OUTPUT_SCHEMAS,
  toToolJsonSchema,
  type GuardedToolName,
} from './tool-schemas';
import {
  MAX_TAP_ERRORS,
  describeError,
  type TapEntry,
  type TapError,
  type TapMode,
} from './registry-tap';
import { WEBMCP_RUNTIME, type ToolClientLike } from './webmcp-runtime';

/** A registration that failed (a duplicate name, an invalid definition, a registry that could not be read). */
export type RegistrationError = TapError;

export interface InvokeOptions {
  /** Marks the call as coming from the Dev Simulator (D5). */
  source: 'dev_simulator';
  signal?: AbortSignal;
}

export interface InvokeOutcome {
  /** The structured result, a guard rejection, or whatever a non-guarded tool returned. */
  result: unknown;
  latencyMs: number;
}

export interface WaitForToolsOptions {
  timeoutMs: number;
}

const SCOPE_ORDER: readonly ToolScopeKind[] = [
  'APP',
  'ROUTE',
  'EPHEMERAL',
  'SIGNAL_FORM',
  'UNKNOWN',
];

const round1 = (value: number): number => Math.round(value * 10) / 10;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Schemas arrive as objects from the tap and as JSON text from a native `getTools()`. */
function asSchema(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      return isRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return isRecord(value) ? value : null;
}

/** The published output schema of a guarded tool, rebuilt from Zod for contexts that drop it. */
function publishedOutputSchema(name: string): Record<string, unknown> | null {
  const schema = TOOL_OUTPUT_SCHEMAS[name as GuardedToolName];
  if (!schema) return null;
  return {
    anyOf: [toToolJsonSchema(schema, 'output'), toToolJsonSchema(GuardRejectionSchema, 'output')],
  };
}

/** Inspector tags (R7.1): `readOnly`, `approvalGate`, and `zodGuarded` (`signalForm` for the form tool). */
function tagsFor(entry: ToolCatalogEntry | undefined): string[] {
  if (!entry) return [];
  const tags: string[] = [];
  if (entry.readOnly) tags.push('readOnly');
  if (entry.approval !== 'none') tags.push('approvalGate');
  tags.push(entry.scope === 'SIGNAL_FORM' ? 'signalForm' : 'zodGuarded');
  return tags;
}

function toMeta(entry: TapEntry, mode: TapMode): RegisteredToolMeta {
  const catalog = TOOL_CATALOG.find((candidate) => candidate.name === entry.name);
  const { tool } = entry;
  return {
    name: entry.name,
    description: tool.description ?? '',
    scope: catalog?.scope ?? 'UNKNOWN',
    inputSchema: asSchema(tool.inputSchema) ?? {},
    // A context that cannot be wrapped never shows `outputSchema`, so the catalog supplies it (D4).
    outputSchema:
      asSchema(tool.outputSchema) ??
      (mode === 'toolchange' ? publishedOutputSchema(entry.name) : null),
    annotations: isRecord(tool.annotations) ? tool.annotations : {},
    tags: tagsFor(catalog),
    registeredAt: entry.registeredAt,
  };
}

function compareTools(a: RegisteredToolMeta, b: RegisteredToolMeta): number {
  const byScope = SCOPE_ORDER.indexOf(a.scope) - SCOPE_ORDER.indexOf(b.scope);
  if (byScope !== 0) return byScope;
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

const errorKey = (error: TapError): string =>
  `${error.toolName}\u0000${error.kind}\u0000${error.message}`;

/** What a caller receives when the guard cannot even be reached (the `GuardRejection` envelope, D7). */
function runtimeError(message: string, retryHint: string): Record<string, unknown> {
  return {
    ok: false,
    outcome: 'RUNTIME_ERROR',
    message,
    fieldErrors: [],
    requiredTier: null,
    retryHint,
  };
}

function parseWireResult(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

interface ToolWaiter {
  check(): void;
  cancel(): void;
}

/**
 * The reactive view of the WebMCP registry. It mirrors the registry tap into signals (so the
 * Inspector, the HUD and `switch_studio_view` can react to tools appearing and disappearing) and is
 * the single place that calls a registered tool on behalf of the Dev Simulator.
 */
@Service()
export class WebMcpBridge {
  private readonly runtime = inject(WEBMCP_RUNTIME);
  private readonly clock = inject(CLOCK);

  private readonly toolsState = signal<readonly RegisteredToolMeta[]>([]);
  private readonly errorsState = signal<readonly RegistrationError[]>([]);
  private readonly waiters = new Set<ToolWaiter>();
  private reported: readonly RegistrationError[] = [];

  readonly runtimeMode = signal(this.runtime.mode).asReadonly();
  /** Registered tools: APP, then ROUTE, EPHEMERAL, SIGNAL_FORM and unknown ones, each group by name. */
  readonly tools = this.toolsState.asReadonly();
  readonly toolCount = computed(() => this.toolsState().length);
  readonly registrationErrors = this.errorsState.asReadonly();

  constructor() {
    const { tap } = this.runtime;
    if (tap) {
      this.sync();
      const stop = tap.subscribe(() => this.sync());
      inject(DestroyRef).onDestroy(() => {
        stop();
        for (const waiter of [...this.waiters]) waiter.cancel();
      });
    }
  }

  /**
   * Resolves `true` as soon as every name is registered, or `false` when `timeoutMs` passes first.
   * It never rejects. An empty list resolves `true` at once.
   */
  waitForTools(names: readonly string[], options: WaitForToolsOptions): Promise<boolean> {
    const allPresent = (): boolean => {
      const present = new Set(this.toolsState().map((tool) => tool.name));
      return names.every((name) => present.has(name));
    };
    if (allPresent()) return Promise.resolve(true);

    return new Promise<boolean>((resolve) => {
      const settle = (outcome: boolean): void => {
        clearTimeout(timer);
        this.waiters.delete(waiter);
        resolve(outcome);
      };
      const waiter: ToolWaiter = {
        check: () => {
          if (allPresent()) settle(true);
        },
        cancel: () => settle(false),
      };
      const timer = setTimeout(() => settle(false), Math.max(0, options.timeoutMs));
      this.waiters.add(waiter);
    });
  }

  /**
   * Calls a registered tool the way an agent would, but marked as `dev_simulator` (D5). It never
   * rejects: an unknown name or a failure comes back as a `RUNTIME_ERROR` result.
   *
   * With a wrappable context the tapped `execute` runs, with the app's symbol on the client. A
   * context that was only read through `toolchange` can run tools through `executeTool()`, which
   * cannot carry the symbol, so the guard then sees an external agent.
   */
  async invoke(
    name: string,
    args: unknown,
    options: InvokeOptions = { source: 'dev_simulator' },
  ): Promise<InvokeOutcome> {
    const startedAt = performance.now();
    const outcome = (result: unknown): InvokeOutcome => ({
      result,
      latencyMs: round1(performance.now() - startedAt),
    });

    const { tap, context } = this.runtime;
    const entry = tap?.snapshot().find((candidate) => candidate.name === name);
    if (!tap || !context || !entry) {
      return outcome(
        runtimeError(
          `Tool "${name}" is not registered.`,
          'Open the view that provides this tool, then try again.',
        ),
      );
    }

    try {
      if (tap.mode === 'intercept' && typeof entry.tool.execute === 'function') {
        const client: ToolClientLike = { [VG_INVOCATION_SOURCE]: options.source };
        if (options.signal) client.signal = options.signal;
        return outcome(await entry.tool.execute(args, client));
      }
      if (typeof context.executeTool !== 'function') {
        return outcome(
          runtimeError(
            `Tool "${name}" cannot be called from this browser.`,
            'Use an agent client to call it instead.',
          ),
        );
      }
      const input = isRecord(args) ? args : {};
      const raw = await context.executeTool(
        entry.target ?? name,
        input,
        options.signal ? { signal: options.signal } : undefined,
      );
      return outcome(parseWireResult(raw));
    } catch (error) {
      return outcome(
        runtimeError(
          `Tool "${name}" failed: ${describeError(error).message}`,
          'Check the tool and its registration, then try again.',
        ),
      );
    }
  }

  /** Records a registration failure that the caller saw (for example a tool declared by a component). */
  reportRegistrationError(name: string, error: unknown): void {
    this.reported = [
      ...this.reported,
      { toolName: name, ...describeError(error), at: this.clock.now() },
    ];
    this.syncErrors();
  }

  private sync(): void {
    const { tap } = this.runtime;
    if (!tap) return;
    this.toolsState.set(
      tap
        .snapshot()
        .map((entry) => toMeta(entry, tap.mode))
        .sort(compareTools),
    );
    this.syncErrors();
    for (const waiter of [...this.waiters]) waiter.check();
  }

  /** The tap already records failures it sees; a failure reported here as well is listed once. */
  private syncErrors(): void {
    const seen = new Set<string>();
    const merged: RegistrationError[] = [];
    for (const error of [...(this.runtime.tap?.errors ?? []), ...this.reported]) {
      const key = errorKey(error);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(error);
    }
    this.errorsState.set(merged.slice(-MAX_TAP_ERRORS));
  }
}
