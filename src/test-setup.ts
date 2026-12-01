import type { MockInstance } from 'vitest';
import { FakeModelContext } from './testing/fake-model-context';

declare global {
  // Both are installed by the hooks below, for specs that need direct access.
  var __vgFakeModelContext: FakeModelContext | undefined;
  var __vgConsoleError: MockInstance<typeof console.error> | undefined;
}

/** Defines `value` on `target[key]` only when the key is missing (jsdom lacks several browser APIs). */
function defineIfMissing(target: object, key: string, value: unknown): void {
  if (!(key in target)) {
    Object.defineProperty(target, key, { value, configurable: true, writable: true });
  }
}

class PointerEventStub extends MouseEvent {
  readonly pointerId: number;
  readonly pointerType: string;
  readonly isPrimary: boolean;

  constructor(
    type: string,
    init: MouseEventInit & { pointerId?: number; pointerType?: string; isPrimary?: boolean } = {},
  ) {
    super(type, init);
    this.pointerId = init.pointerId ?? 1;
    this.pointerType = init.pointerType ?? 'mouse';
    this.isPrimary = init.isPrimary ?? true;
  }
}

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

function matchMediaStub(query: string): MediaQueryList {
  return {
    matches: false,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  };
}

/**
 * Browsers expose `window` as an accessor on the global object; jsdom under Vitest makes it a plain
 * data property. The WebMCP polyfill captures that accessor once, when it loads, and uses it to
 * validate execution targets, so without a getter the real `executeTool` always fails. This runs
 * before any spec imports the polyfill.
 */
function ensureWindowAccessor(): void {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
  if (descriptor?.configurable && typeof descriptor.get !== 'function') {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      enumerable: descriptor.enumerable,
      get: () => globalThis,
    });
  }
}

ensureWindowAccessor();
defineIfMissing(globalThis, 'PointerEvent', PointerEventStub);
defineIfMissing(Element.prototype, 'setPointerCapture', () => undefined);
defineIfMissing(Element.prototype, 'releasePointerCapture', () => undefined);
defineIfMissing(Element.prototype, 'hasPointerCapture', () => false);
defineIfMissing(globalThis, 'ResizeObserver', ResizeObserverStub);
defineIfMissing(window, 'matchMedia', matchMediaStub);
defineIfMissing(SVGElement.prototype, 'getBBox', () => ({ x: 0, y: 0, width: 0, height: 0 }));
defineIfMissing(Element.prototype, 'scrollIntoView', () => undefined);

function installFakeModelContext(context: FakeModelContext): void {
  Object.defineProperty(document, 'modelContext', { configurable: true, get: () => context });
  globalThis.__vgFakeModelContext = context;
}

beforeEach(() => {
  installFakeModelContext(new FakeModelContext());
  // Silent spy: any console.error during a test is a failure (see afterEach).
  globalThis.__vgConsoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  const spy = globalThis.__vgConsoleError;
  globalThis.__vgConsoleError = undefined;
  if (!spy) {
    return;
  }
  const calls = spy.mock.calls;
  spy.mockRestore();
  if (calls.length > 0) {
    const first = calls[0]
      .map((part) => (part instanceof Error ? part.message : String(part)))
      .join(' ');
    throw new Error(
      `console.error was called ${calls.length} time(s) during the test. First call: ${first}`,
    );
  }
});
