import type { ModelContextLike, RegisterOptionsLike, ToolLike } from './webmcp-runtime';

/**
 * The registry tap (D4). `getTools()` loses `execute` and the polyfill drops `outputSchema`, so the
 * app records every registration at the source, before the polyfill sees it. The tap is plain
 * TypeScript: it has no Angular dependency and runs before `bootstrapApplication`.
 *
 * - `intercept`: `registerTool` is wrapped on the context. Entries hold the complete tool.
 * - `toolchange`: the context cannot be wrapped (frozen or sealed), so entries are read back with
 *   `getTools()` whenever the context fires `toolchange`. They hold metadata only.
 */
export type TapMode = 'intercept' | 'toolchange';

export interface TapEntry {
  readonly name: string;
  /** The complete tool in `intercept` mode (with `execute` and `outputSchema`); metadata in `toolchange` mode. */
  readonly tool: ToolLike;
  readonly registeredAt: number;
  readonly options: RegisterOptionsLike | undefined;
  /** `toolchange` mode only: the value `executeTool()` expects for this tool. */
  readonly target?: unknown;
}

export interface TapError {
  toolName: string;
  /** The error's `name`, for example `InvalidStateError`. */
  kind: string;
  message: string;
  at: number;
}

export interface RegistryTap {
  readonly mode: TapMode;
  /** Registration failures other than an abort, oldest first (at most `MAX_TAP_ERRORS`). */
  readonly errors: readonly TapError[];
  /** Live registrations in registration order. */
  snapshot(): readonly TapEntry[];
  /** Calls `listener` after every change to the snapshot or to `errors`. Returns the unsubscribe function. */
  subscribe(listener: () => void): () => void;
  /** `toolchange` mode: reads the registry again. Resolves once the snapshot is current. A no-op in `intercept` mode. */
  refresh(): Promise<void>;
}

export const MAX_TAP_ERRORS = 50;

const installed = new WeakMap<object, RegistryTap>();

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

/**
 * Name and message of anything that was thrown. It reads the fields instead of using `instanceof`,
 * because a `DOMException` from another realm (or jsdom) is not an `Error`.
 */
export function describeError(error: unknown): { kind: string; message: string } {
  const record =
    typeof error === 'object' && error !== null
      ? (error as { name?: unknown; message?: unknown })
      : {};
  return {
    kind: typeof record.name === 'string' && record.name !== '' ? record.name : 'Error',
    message: typeof record.message === 'string' ? record.message : String(error),
  };
}

/** An aborted registration is a normal part of unregistering a tool, not a failure. */
function isAbortError(error: unknown): boolean {
  return describeError(error).kind === 'AbortError';
}

interface TapCore {
  readonly entries: Map<string, TapEntry>;
  notify(): void;
  record(toolName: string, error: unknown): void;
  /** The public view over the entries, the listeners and the (live) error list. */
  expose(mode: TapMode, refresh: () => Promise<void>): RegistryTap;
}

function createCore(now: () => number): TapCore {
  const entries = new Map<string, TapEntry>();
  const listeners = new Set<() => void>();
  let errors: readonly TapError[] = [];

  const notify = (): void => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (error) {
        // One broken listener must never stop a registration or the other listeners.
        console.warn('[VenueGrid] A registry tap listener failed:', error);
      }
    }
  };

  return {
    entries,
    notify,
    record(toolName, error) {
      errors = [...errors, { toolName, ...describeError(error), at: now() }].slice(-MAX_TAP_ERRORS);
      notify();
    },
    expose: (mode, refresh) => ({
      mode,
      refresh,
      get errors() {
        return errors;
      },
      snapshot: () => [...entries.values()],
      subscribe(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    }),
  };
}

/** Replaces `ctx.registerTool` with a recording wrapper. Returns `false` when the context cannot be changed. */
function interceptRegistration(ctx: ModelContextLike, core: TapCore, now: () => number): boolean {
  if (!Object.isExtensible(ctx) || typeof ctx.registerTool !== 'function') return false;
  const original = ctx.registerTool;

  const wrapper = (tool: ToolLike, options?: RegisterOptionsLike): unknown => {
    const name: string | null = typeof tool?.name === 'string' ? tool.name : null;

    // The first registration of a name owns the entry. A second one fails as a duplicate, so the
    // entry that is really registered must not be replaced.
    let entry: TapEntry | null = null;
    if (name !== null && !core.entries.has(name)) {
      entry = { name, tool, registeredAt: now(), options };
      core.entries.set(name, entry);
    }

    /** Identity check: only the registration that created the entry may remove it. */
    const forget = (): void => {
      if (entry !== null && name !== null && core.entries.get(name) === entry) {
        core.entries.delete(name);
        core.notify();
      }
    };

    if (entry !== null) {
      options?.signal?.addEventListener('abort', forget, { once: true });
      core.notify();
    }

    const fail = (error: unknown): never => {
      forget();
      if (!isAbortError(error)) core.record(name ?? '(unnamed)', error);
      throw error;
    };

    let result: unknown;
    try {
      // `original.call(ctx, …)` keeps the polyfill's `#private` receiver intact.
      result = original.call(ctx, tool, options);
    } catch (error) {
      return fail(error);
    }
    return isThenable(result) ? Promise.resolve(result).then(undefined, fail) : result;
  };

  try {
    Object.defineProperty(ctx, 'registerTool', {
      value: wrapper,
      configurable: true,
      writable: true,
      enumerable: true,
    });
  } catch {
    return false;
  }
  return true;
}

/** Fallback for a context that cannot be wrapped: follow its `toolchange` event and read `getTools()`. */
function followToolChanges(
  ctx: ModelContextLike,
  core: TapCore,
  now: () => number,
): () => Promise<void> {
  let latest = 0;

  const refresh = async (): Promise<void> => {
    const ticket = ++latest;
    let tools: readonly ToolLike[];
    try {
      tools = await ctx.getTools();
    } catch (error) {
      core.record('(registry)', error);
      return;
    }
    // A newer refresh started while this one was waiting; let it publish the result.
    if (ticket !== latest) return;
    const previous = new Map(core.entries);
    core.entries.clear();
    for (const tool of tools) {
      if (typeof tool?.name !== 'string') continue;
      const known = previous.get(tool.name);
      core.entries.set(tool.name, {
        name: tool.name,
        tool,
        registeredAt: known?.registeredAt ?? now(),
        options: undefined,
        target: tool,
      });
    }
    core.notify();
  };

  ctx.addEventListener('toolchange', () => {
    void refresh();
  });
  void refresh();
  return refresh;
}

/**
 * Starts recording registrations on `ctx`. Call it once, after the polyfill is installed and before
 * `bootstrapApplication`. Calling it again for the same context returns the existing tap.
 * `now` is the time source for `registeredAt` and error times.
 */
export function installRegistryTap(
  ctx: ModelContextLike,
  now: () => number = Date.now,
): RegistryTap {
  const existing = installed.get(ctx);
  if (existing) return existing;

  const core = createCore(now);
  const tap = interceptRegistration(ctx, core, now)
    ? core.expose('intercept', () => Promise.resolve())
    : core.expose('toolchange', followToolChanges(ctx, core, now));
  installed.set(ctx, tap);
  return tap;
}
