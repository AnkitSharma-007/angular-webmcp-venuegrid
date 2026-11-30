import { installRegistryTap } from './registry-tap';
import type { ModelContextLike, WebMcpRuntime } from './webmcp-runtime';

/** Where a browser publishes the context. Read through this shape so no global typings are needed. */
interface ContextHost {
  modelContext?: unknown;
}

function isModelContext(value: unknown): value is ModelContextLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { registerTool?: unknown }).registerTool === 'function'
  );
}

function findContext(doc: Document, nav: Navigator): ModelContextLike | null {
  const candidates = [(doc as ContextHost).modelContext, (nav as ContextHost).modelContext];
  return candidates.find(isModelContext) ?? null;
}

/**
 * Decides how WebMCP is available and starts the registry tap. Run it before `bootstrapApplication`:
 * Angular looks the context up when a tool is declared and silently skips registration when there is none.
 *
 * 1. A native `modelContext` is used as it is, and the polyfill chunk is never downloaded.
 * 2. Otherwise the polyfill is loaded lazily and installed. It only installs in a secure context.
 * 3. With no context at all the app still runs, in `unavailable` mode.
 */
export async function prepareWebMcpRuntime(
  doc: Document = document,
  nav: Navigator = navigator,
): Promise<WebMcpRuntime> {
  let context = findContext(doc, nav);
  let mode: WebMcpRuntime['mode'] = context ? 'native' : 'unavailable';

  if (!context) {
    try {
      const { installWebMCP } = await import('@mcp-b/webmcp-polyfill');
      installWebMCP();
    } catch (error) {
      // A missing chunk or an unsupported realm must not stop the app from starting.
      console.warn('[VenueGrid] The WebMCP polyfill could not be installed:', error);
    }
    context = findContext(doc, nav);
    if (context) mode = 'polyfill';
  }

  return { mode, context, tap: context ? installRegistryTap(context) : null };
}
