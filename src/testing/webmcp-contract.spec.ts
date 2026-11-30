import { installWebMCP } from '@mcp-b/webmcp-polyfill';
import { FakeModelContext, type FakeTool } from './fake-model-context';

/** The slice of the WebMCP `ModelContext` that the app depends on. Everything is awaited. */
interface ContractContext {
  registerTool(tool: FakeTool, options?: { signal?: AbortSignal }): Promise<unknown>;
  getTools(): Promise<readonly { readonly name: string }[]>;
  executeTool(
    tool: { readonly name: string },
    input: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ): Promise<string>;
}

/**
 * Tries to install the real polyfill. jsdom may report `isSecureContext === false`, in which case
 * `installWebMCP()` does nothing and the real-polyfill suite is skipped.
 */
function probeRealPolyfill(): ContractContext | undefined {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'isSecureContext');
  if (!globalThis.isSecureContext) {
    Object.defineProperty(globalThis, 'isSecureContext', { value: true, configurable: true });
  }
  try {
    installWebMCP();
    const context: unknown = Reflect.get(Document.prototype, 'modelContext', document);
    return context ? (context as ContractContext) : undefined;
  } catch {
    return undefined;
  } finally {
    if (original) {
      Object.defineProperty(globalThis, 'isSecureContext', original);
    } else {
      Reflect.deleteProperty(globalThis, 'isSecureContext');
    }
  }
}

const REAL_CONTEXT = probeRealPolyfill();

/**
 * The polyfill validates execution targets with the native `window` getter of `globalThis`. Under
 * Vitest's jsdom environment `window` is a plain data property, so the real `executeTool` cannot run
 * here and the execution cases are skipped for the real polyfill only.
 */
const REAL_EXECUTE_SUPPORTED =
  typeof Object.getOwnPropertyDescriptor(globalThis, 'window')?.get === 'function';

function contractCases(getContext: () => ContractContext, canExecute: boolean): void {
  const controllers: AbortController[] = [];

  afterEach(() => {
    for (const controller of controllers.splice(0)) {
      controller.abort();
    }
  });

  async function register(
    name: string,
    execute: FakeTool['execute'] = () => ({ ok: true }),
  ): Promise<AbortController> {
    const controller = new AbortController();
    controllers.push(controller);
    await getContext().registerTool(
      { name, description: `Contract tool ${name}`, execute },
      { signal: controller.signal },
    );
    return controller;
  }

  async function contractNames(): Promise<string[]> {
    return (await getContext().getTools())
      .map((tool) => tool.name)
      .filter((name) => name.startsWith('contract_'));
  }

  async function execute(name: string, input: Record<string, unknown> = {}): Promise<string> {
    const target = (await getContext().getTools()).find((tool) => tool.name === name);
    if (!target) {
      throw new Error(`tool ${name} is not registered`);
    }
    return getContext().executeTool(target, input);
  }

  it('registers tools and lists them sorted, without execute', async () => {
    await register('contract_list_b');
    await register('contract_list_a');

    expect(await contractNames()).toEqual(['contract_list_a', 'contract_list_b']);
    const metadata = (await getContext().getTools()).find(
      (tool) => tool.name === 'contract_list_a',
    );
    expect(metadata).toBeDefined();
    expect('execute' in (metadata as object)).toBe(false);
  });

  it('rejects a duplicate name with InvalidStateError', async () => {
    await register('contract_duplicate');

    await expect(register('contract_duplicate')).rejects.toMatchObject({
      name: 'InvalidStateError',
    });
    expect(await contractNames()).toEqual(['contract_duplicate']);
  });

  it('removes the tool as soon as its registration signal aborts', async () => {
    const controller = await register('contract_abort');
    expect(await contractNames()).toEqual(['contract_abort']);

    controller.abort();

    expect(await contractNames()).toEqual([]);
    // The name is free again.
    await register('contract_abort');
    expect(await contractNames()).toEqual(['contract_abort']);
  });

  it.skipIf(!canExecute)('passes a client with an AbortSignal to execute', async () => {
    let received: unknown;
    await register('contract_signal', (_input, client) => {
      received = client.signal;
      return { ok: true };
    });

    await execute('contract_signal');

    expect(received).toBeInstanceOf(AbortSignal);
    expect((received as AbortSignal).aborted).toBe(false);
  });

  it.skipIf(!canExecute)(
    'delivers the parsed input and resolves the JSON string of the result',
    async () => {
      await register('contract_echo', (input) => ({ echoed: input }));

      const text = await execute('contract_echo', { x: 1, nested: { y: 'two' } });

      expect(JSON.parse(text)).toEqual({ echoed: { x: 1, nested: { y: 'two' } } });
    },
  );

  it.skipIf(!canExecute)('rejects input that is not JSON serializable', async () => {
    await register('contract_json');

    await expect(execute('contract_json', { big: 10n })).rejects.toMatchObject({
      name: 'TypeError',
    });
  });
}

describe('WebMCP contract: FakeModelContext', () => {
  contractCases(() => globalThis.__vgFakeModelContext as unknown as ContractContext, true);
});

describe.skipIf(!REAL_CONTEXT)('WebMCP contract: real @mcp-b/webmcp-polyfill', () => {
  beforeEach(() => {
    // Expose the prototype getter that the polyfill installed, instead of the fake own property.
    Reflect.deleteProperty(document, 'modelContext');
  });

  afterEach(() => {
    const fake = globalThis.__vgFakeModelContext;
    Object.defineProperty(document, 'modelContext', { configurable: true, get: () => fake });
  });

  contractCases(
    () => Reflect.get(Document.prototype, 'modelContext', document) as ContractContext,
    REAL_EXECUTE_SUPPORTED,
  );
});

describe('FakeModelContext specifics', () => {
  function context(): FakeModelContext {
    return globalThis.__vgFakeModelContext as FakeModelContext;
  }

  it('is the object exposed on document.modelContext', () => {
    expect(Reflect.get(document, 'modelContext')).toBe(context());
  });

  it('rejects invalid names and empty descriptions with InvalidStateError', async () => {
    await expect(
      context().registerTool({ name: 'bad name', description: 'x', execute: () => 1 }),
    ).rejects.toMatchObject({
      name: 'InvalidStateError',
    });
    await expect(
      context().registerTool({ name: 'contract_empty', description: '', execute: () => 1 }),
    ).rejects.toMatchObject({
      name: 'InvalidStateError',
    });
    expect(context().names()).toEqual([]);
  });

  it('keeps the full tool object, including outputSchema', async () => {
    const outputSchema = { type: 'object' };
    await context().registerTool({
      name: 'contract_full',
      description: 'd',
      outputSchema,
      execute: () => 1,
    });

    expect(context().tool('contract_full')?.outputSchema).toBe(outputSchema);
  });

  it('dispatches toolchange on register and on abort', async () => {
    const listener = vi.fn();
    context().addEventListener('toolchange', listener);
    const controller = new AbortController();

    await context().registerTool(
      { name: 'contract_event', description: 'd', execute: () => 1 },
      { signal: controller.signal },
    );
    expect(listener).toHaveBeenCalledTimes(1);

    controller.abort();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(context().names()).toEqual([]);
  });

  it('rejects registration when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      context().registerTool(
        { name: 'contract_late', description: 'd', execute: () => 1 },
        { signal: controller.signal },
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(context().names()).toEqual([]);
  });

  it('rejects with AbortError and aborts the inner signal when the caller aborts', async () => {
    let inner: AbortSignal | undefined;
    await context().registerTool({
      name: 'contract_slow',
      description: 'd',
      execute: (_input, client) => {
        inner = client.signal;
        return new Promise(() => undefined);
      },
    });
    const caller = new AbortController();

    const pending = context().executeTool('contract_slow', {}, { signal: caller.signal });
    await Promise.resolve();
    caller.abort();

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(inner?.aborted).toBe(true);
  });

  it('invoke() returns the raw result and keeps symbol keys on the client', async () => {
    const marker = Symbol('marker');
    let seen: unknown;
    await context().registerTool({
      name: 'contract_invoke',
      description: 'd',
      execute: (input, client) => {
        seen = client[marker];
        return { input };
      },
    });

    const result = await context().invoke('contract_invoke', { a: 1 }, { [marker]: 'present' });

    expect(result).toEqual({ input: { a: 1 } });
    expect(seen).toBe('present');
  });

  it('reset() clears every tool', async () => {
    await context().registerTool({ name: 'contract_reset', description: 'd', execute: () => 1 });

    context().reset();

    expect(context().names()).toEqual([]);
  });
});
