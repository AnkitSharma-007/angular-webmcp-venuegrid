import { InjectionToken } from '@angular/core';
import type { RegistryTap } from './registry-tap';

/**
 * How the browser exposes WebMCP: built in (`native`), through the lazy polyfill (`polyfill`), or not
 * at all (`unavailable`, for example outside a secure context).
 */
export type WebMcpMode = 'native' | 'polyfill' | 'unavailable';

/** What a tool's `execute` receives as its second argument. Symbol keys carry the app's own markers. */
export interface ToolClientLike {
  signal?: AbortSignal;
  [key: symbol]: unknown;
}

/**
 * The parts of a tool the app reads. Declared with method syntax so that the browser's own tool
 * type and the test double are both assignable without casts.
 */
export interface ToolLike {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
  annotations?: unknown;
  execute?(args: unknown, client: ToolClientLike): unknown;
}

export interface RegisterOptionsLike {
  signal?: AbortSignal;
}

export interface ExecuteOptionsLike {
  signal?: AbortSignal;
}

/**
 * The small slice of `ModelContext` the app depends on. It is declared here, not taken from a
 * global `Document` augmentation, so the app never depends on which typings are installed.
 */
export interface ModelContextLike {
  registerTool(tool: ToolLike, options?: RegisterOptionsLike): unknown;
  getTools(): Promise<readonly ToolLike[]> | readonly ToolLike[];
  executeTool?(
    target: unknown,
    input?: Record<string, unknown>,
    options?: ExecuteOptionsLike,
  ): Promise<unknown>;
  addEventListener(type: string, listener: () => void): void;
  /** Chrome 160+: keeps an agent waiting until the promise settles. */
  waitForToolsUntil?(settled: Promise<unknown>): void;
}

export interface WebMcpRuntime {
  mode: WebMcpMode;
  context: ModelContextLike | null;
  /** Records every registration (D4). `null` when there is no context to tap. */
  tap: RegistryTap | null;
}

export const WEBMCP_RUNTIME = new InjectionToken<WebMcpRuntime>('WEBMCP_RUNTIME', {
  providedIn: 'root',
  factory: () => ({ mode: 'unavailable', context: null, tap: null }),
});
