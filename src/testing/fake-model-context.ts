/**
 * Deterministic in-memory mirror of the WebMCP `ModelContext` semantics that the app relies on.
 * It follows the W3C polyfill contract: duplicate names are rejected, an abort removes the tool
 * synchronously, inputs make a JSON round trip, and a `toolchange` event fires on every change.
 *
 * Like the polyfill, `registerTool`, `getTools` and `executeTool` return promises. Their side effects
 * still happen synchronously, so specs can inspect the registry right after the call.
 */

const TOOL_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,128}$/;

/** Second argument of a tool `execute` callback. Extra (symbol) keys are allowed. */
export interface FakeToolClient {
  signal: AbortSignal;
  [key: symbol]: unknown;
}

export type FakeToolExecute = (input: never, client: FakeToolClient) => unknown;

/** The full tool object as registered. Unlike the real polyfill, `outputSchema` is kept. */
export interface FakeTool {
  name: string;
  title?: string;
  description: string;
  inputSchema?: object;
  outputSchema?: object;
  annotations?: object;
  execute: FakeToolExecute;
}

/** What `getTools()` reports: metadata only, never `execute`. */
export interface FakeToolMeta {
  name: string;
  title: string;
  description: string;
  annotations?: object;
  inputSchema?: object;
}

export interface FakeRegisterOptions {
  signal?: AbortSignal;
}

export interface FakeExecuteOptions {
  signal?: AbortSignal;
}

/** A registered-tool reference, or a bare tool name. */
export type FakeToolRef = string | { name: string };

function invalidState(message: string): DOMException {
  return new DOMException(message, 'InvalidStateError');
}

function refName(ref: FakeToolRef): string {
  return typeof ref === 'string' ? ref : ref.name;
}

export class FakeModelContext extends EventTarget {
  private readonly tools = new Map<string, FakeTool>();

  async registerTool(tool: FakeTool, options: FakeRegisterOptions = {}): Promise<void> {
    const signal = options.signal;
    signal?.throwIfAborted();
    // Same order as the polyfill: duplicate, then name, then description.
    if (this.tools.has(tool.name)) {
      throw invalidState(`A tool named ${tool.name} is already registered`);
    }
    if (!TOOL_NAME_PATTERN.test(tool.name)) {
      throw invalidState(
        `Tool names are 1 to 128 characters of ASCII alphanumerics, "_", "-" or ".": ${tool.name}`,
      );
    }
    if (!tool.description) {
      throw invalidState('A tool description cannot be empty');
    }
    if (typeof tool.execute !== 'function') {
      throw new TypeError('execute must be a function');
    }

    const stored: FakeTool = tool;
    this.tools.set(stored.name, stored);
    signal?.addEventListener(
      'abort',
      () => {
        // Only remove our own registration, never a later tool that reused the name.
        if (this.tools.get(stored.name) === stored) {
          this.tools.delete(stored.name);
          this.notifyToolChange();
        }
      },
      { once: true },
    );
    this.notifyToolChange();
  }

  async getTools(): Promise<FakeToolMeta[]> {
    return this.names().map((name) => {
      const tool = this.tools.get(name) as FakeTool;
      const meta: FakeToolMeta = { name, title: tool.title ?? '', description: tool.description };
      if (tool.annotations !== undefined) {
        meta.annotations = tool.annotations;
      }
      if (tool.inputSchema !== undefined) {
        meta.inputSchema = tool.inputSchema;
      }
      return meta;
    });
  }

  async executeTool(
    ref: FakeToolRef,
    input: Record<string, unknown> = {},
    options: FakeExecuteOptions = {},
  ): Promise<string> {
    const callerSignal = options.signal;
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      throw new TypeError('inputObject must be an object');
    }
    const serialized = JSON.stringify(input);
    callerSignal?.throwIfAborted();

    const tool = this.tools.get(refName(ref));
    if (!tool) {
      throw new DOMException('Tool execution failed', 'UnknownError');
    }
    const parsed: unknown = JSON.parse(serialized);

    return new Promise<string>((resolve, reject) => {
      const inner = new AbortController();
      const onCallerAbort = (): void => {
        reject(callerSignal?.reason);
        inner.abort();
      };
      callerSignal?.addEventListener('abort', onCallerAbort, { once: true });

      Promise.resolve()
        .then(() => tool.execute(parsed as never, { signal: inner.signal }))
        .then(
          (result) => {
            callerSignal?.removeEventListener('abort', onCallerAbort);
            if (callerSignal?.aborted) {
              return;
            }
            const text = JSON.stringify(result);
            if (text === undefined) {
              reject(new DOMException('Tool execution failed', 'UnknownError'));
            } else {
              resolve(text);
            }
          },
          () => {
            callerSignal?.removeEventListener('abort', onCallerAbort);
            reject(new DOMException('Tool execution failed', 'UnknownError'));
          },
        );
    });
  }

  // ---- Test helpers (not part of the WebMCP contract) ----

  /** Registered tool names, sorted. */
  names(): string[] {
    return [...this.tools.keys()].sort();
  }

  /** The full stored tool object (including `outputSchema`), or `undefined`. */
  tool(name: string): FakeTool | undefined {
    return this.tools.get(name);
  }

  /**
   * Calls the stored `execute` directly and returns the raw result object (no JSON round trip).
   * The client defaults to a fresh, never-aborted signal; extra keys (for example symbols) are kept.
   */
  async invoke(
    name: string,
    args: unknown,
    client: Partial<FakeToolClient> = {},
  ): Promise<unknown> {
    const tool = this.tools.get(name);
    if (!tool) {
      throw new Error(`FakeModelContext: no tool named ${name}`);
    }
    const signal = client.signal ?? new AbortController().signal;
    return tool.execute(args as never, { ...client, signal });
  }

  /** Drops every tool without waiting for abort signals. */
  reset(): void {
    if (this.tools.size > 0) {
      this.tools.clear();
      this.notifyToolChange();
    }
  }

  private notifyToolChange(): void {
    this.dispatchEvent(new Event('toolchange'));
  }
}
