import { FakeModelContext, type FakeTool } from '../../../testing/fake-model-context';
import { installRegistryTap } from './registry-tap';
import type { ModelContextLike, RegisterOptionsLike, ToolLike } from './webmcp-runtime';

const OUTPUT_SCHEMA = { anyOf: [{ type: 'object' }] };

function tool(name: string, extra: Partial<FakeTool> = {}): FakeTool {
  return { name, description: `Tool ${name}`, execute: () => ({ ok: true }), ...extra };
}

/** A context whose registrations stay pending until the spec settles them (like the real polyfill). */
class PendingContext extends EventTarget implements ModelContextLike {
  readonly calls: Array<{
    tool: ToolLike;
    options: RegisterOptionsLike | undefined;
    resolve: () => void;
    reject: (error: unknown) => void;
  }> = [];

  registerTool(registered: ToolLike, options?: RegisterOptionsLike): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.calls.push({ tool: registered, options, resolve, reject });
    });
  }

  getTools(): readonly ToolLike[] {
    return [];
  }
}

/** Keeps its tools in a `#private` field, so a call with the wrong `this` throws a TypeError. */
class PrivateFieldContext extends EventTarget implements ModelContextLike {
  #tools = new Map<string, ToolLike>();

  async registerTool(registered: ToolLike): Promise<void> {
    this.#tools.set(registered.name, registered);
  }

  getTools(): readonly ToolLike[] {
    return [...this.#tools.values()];
  }

  get size(): number {
    return this.#tools.size;
  }
}

function abortError(): DOMException {
  return new DOMException('The registration was aborted', 'AbortError');
}

describe('installRegistryTap (intercept mode)', () => {
  it('records the complete tool, including outputSchema and execute', async () => {
    const context = new FakeModelContext();
    const tap = installRegistryTap(context, () => 1_234);
    const full = tool('inspect_venue_state', { outputSchema: OUTPUT_SCHEMA, title: 'Inspect' });

    await context.registerTool(full, { signal: new AbortController().signal });

    expect(tap.mode).toBe('intercept');
    const [entry] = tap.snapshot();
    expect(entry.name).toBe('inspect_venue_state');
    expect(entry.tool).toBe(full);
    expect((entry.tool as FakeTool).outputSchema).toBe(OUTPUT_SCHEMA);
    expect(typeof entry.tool.execute).toBe('function');
    expect(entry.registeredAt).toBe(1_234);
    expect(tap.errors).toEqual([]);
  });

  it('still registers the tool on the real context', async () => {
    const context = new FakeModelContext();
    installRegistryTap(context);

    await context.registerTool(tool('check_layout_rules'));

    expect(context.names()).toEqual(['check_layout_rules']);
  });

  it('removes the entry as soon as the registration signal aborts', async () => {
    const context = new FakeModelContext();
    const tap = installRegistryTap(context);
    const controller = new AbortController();
    await context.registerTool(tool('switch_studio_view'), { signal: controller.signal });
    expect(tap.snapshot()).toHaveLength(1);

    controller.abort();

    expect(tap.snapshot()).toEqual([]);
    expect(context.names()).toEqual([]);
  });

  it('listens for abort with { once: true }', async () => {
    const context = new FakeModelContext();
    installRegistryTap(context);
    const controller = new AbortController();
    const spy = vi.spyOn(controller.signal, 'addEventListener');

    await context.registerTool(tool('one'), { signal: controller.signal });

    expect(spy).toHaveBeenCalledWith('abort', expect.any(Function), { once: true });
  });

  it('keeps the first entry of a duplicate name, records the error and re-throws the rejection', async () => {
    const context = new FakeModelContext();
    const tap = installRegistryTap(context, () => 77);
    const first = tool('seat_attendee');
    await context.registerTool(first);

    await expect(context.registerTool(tool('seat_attendee'))).rejects.toMatchObject({
      name: 'InvalidStateError',
    });

    expect(tap.snapshot()).toHaveLength(1);
    expect(tap.snapshot()[0].tool).toBe(first);
    expect(tap.errors).toEqual([
      {
        toolName: 'seat_attendee',
        kind: 'InvalidStateError',
        message: 'A tool named seat_attendee is already registered',
        at: 77,
      },
    ]);
  });

  it('drops the entry and records the error when registration fails for another reason', async () => {
    const context = new FakeModelContext();
    const tap = installRegistryTap(context);

    await expect(context.registerTool(tool('bad name'))).rejects.toMatchObject({
      name: 'InvalidStateError',
    });

    expect(tap.snapshot()).toEqual([]);
    expect(tap.errors).toHaveLength(1);
    expect(tap.errors[0].toolName).toBe('bad name');
  });

  it('does not treat an abort as an error, but re-throws it', async () => {
    const context = new FakeModelContext();
    const tap = installRegistryTap(context);
    const controller = new AbortController();
    controller.abort();

    await expect(
      context.registerTool(tool('late'), { signal: controller.signal }),
    ).rejects.toMatchObject({
      name: 'AbortError',
    });

    expect(tap.snapshot()).toEqual([]);
    expect(tap.errors).toEqual([]);
  });

  it('identity check: the abort of an old registration never deletes a newer entry of the same name', async () => {
    const context = new PendingContext();
    const tap = installRegistryTap(context);
    const first = new AbortController();
    const second = new AbortController();

    const firstRegistration = context.registerTool(tool('reposition_table'), {
      signal: first.signal,
    });
    first.abort();
    expect(tap.snapshot()).toEqual([]);

    // The route is entered again before the first (still pending) registration settles.
    const secondTool = tool('reposition_table', { description: 'Second registration' });
    void context.registerTool(secondTool, { signal: second.signal });
    expect(tap.snapshot()).toHaveLength(1);

    context.calls[0].reject(abortError());
    await expect(firstRegistration).rejects.toMatchObject({ name: 'AbortError' });

    expect(tap.snapshot()).toHaveLength(1);
    expect(tap.snapshot()[0].tool).toBe(secondTool);
    expect(tap.errors).toEqual([]);
  });

  it('calls the original with the context as receiver (private fields keep working)', async () => {
    const context = new PrivateFieldContext();
    const tap = installRegistryTap(context);

    await context.registerTool(tool('add_floor_table'));

    expect(context.size).toBe(1);
    expect(tap.snapshot().map((entry) => entry.name)).toEqual(['add_floor_table']);
  });

  it('records a synchronous throw and re-throws it', () => {
    const context: ModelContextLike = {
      registerTool: () => {
        throw new TypeError('registerTool is not allowed here');
      },
      getTools: () => [],
      addEventListener: () => undefined,
    };
    const tap = installRegistryTap(context);

    expect(() => context.registerTool(tool('sync'))).toThrow('registerTool is not allowed here');

    expect(tap.snapshot()).toEqual([]);
    expect(tap.errors.map((error) => error.kind)).toEqual(['TypeError']);
  });

  it('passes a synchronous result through unchanged', () => {
    const context: ModelContextLike = {
      registerTool: () => 'sync-result',
      getTools: () => [],
      addEventListener: () => undefined,
    };
    const tap = installRegistryTap(context);

    expect(context.registerTool(tool('plain'))).toBe('sync-result');
    expect(tap.snapshot()).toHaveLength(1);
  });

  it('tells subscribers about every change until they unsubscribe', async () => {
    const context = new FakeModelContext();
    const tap = installRegistryTap(context);
    const listener = vi.fn();
    const stop = tap.subscribe(listener);
    const controller = new AbortController();

    await context.registerTool(tool('a'), { signal: controller.signal });
    expect(listener).toHaveBeenCalledTimes(1);

    controller.abort();
    expect(listener).toHaveBeenCalledTimes(2);

    stop();
    await context.registerTool(tool('b'));
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('keeps going when a listener throws', async () => {
    const context = new FakeModelContext();
    const tap = installRegistryTap(context);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const healthy = vi.fn();
    tap.subscribe(() => {
      throw new Error('listener failed');
    });
    tap.subscribe(healthy);

    await context.registerTool(tool('resilient'));

    expect(healthy).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalled();
  });

  it('returns the same tap when installed twice on one context', async () => {
    const context = new FakeModelContext();
    const first = installRegistryTap(context);
    const second = installRegistryTap(context);

    await context.registerTool(tool('once'));

    expect(second).toBe(first);
    expect(first.snapshot()).toHaveLength(1);
    expect(first.errors).toEqual([]);
  });

  it('caps the error list', async () => {
    const context = new FakeModelContext();
    const tap = installRegistryTap(context);

    for (let index = 0; index < 60; index += 1) {
      await context.registerTool(tool(`bad name ${index}`)).catch(() => undefined);
    }

    expect(tap.errors).toHaveLength(50);
    expect(tap.errors[49].toolName).toBe('bad name 59');
  });
});

describe('installRegistryTap (toolchange mode)', () => {
  it('falls back to toolchange for a context that cannot be extended', async () => {
    const context = new FakeModelContext();
    Object.preventExtensions(context);
    const tap = installRegistryTap(context);
    await tap.refresh();

    expect(tap.mode).toBe('toolchange');

    const controller = new AbortController();
    await context.registerTool(tool('inspect_venue_state', { title: 'Inspect' }), {
      signal: controller.signal,
    });
    await tap.refresh();

    const [entry] = tap.snapshot();
    expect(entry.name).toBe('inspect_venue_state');
    // Only metadata is available in this mode.
    expect(entry.tool.execute).toBeUndefined();
    expect(entry.target).toBe(entry.tool);

    controller.abort();
    await tap.refresh();
    expect(tap.snapshot()).toEqual([]);
  });

  it('falls back when defineProperty refuses to replace registerTool', async () => {
    const context = new FakeModelContext();
    Object.defineProperty(context, 'registerTool', {
      value: context.registerTool.bind(context),
      configurable: false,
      writable: false,
    });

    const tap = installRegistryTap(context);

    expect(tap.mode).toBe('toolchange');
  });

  it('follows toolchange events and keeps the first registration time of a tool', async () => {
    const context = new FakeModelContext();
    Object.preventExtensions(context);
    let clock = 100;
    const tap = installRegistryTap(context, () => clock);
    const listener = vi.fn();
    tap.subscribe(listener);

    await context.registerTool(tool('one'));
    await vi.waitFor(() => expect(tap.snapshot().map((entry) => entry.name)).toEqual(['one']));

    clock = 200;
    await context.registerTool(tool('two'));
    await vi.waitFor(() =>
      expect(tap.snapshot().map((entry) => entry.name)).toEqual(['one', 'two']),
    );

    expect(tap.snapshot().map((entry) => entry.registeredAt)).toEqual([100, 200]);
    expect(listener).toHaveBeenCalled();
  });

  it('records a failure of getTools()', async () => {
    const context: ModelContextLike = {
      registerTool: () => undefined,
      getTools: () => Promise.reject(new Error('registry unavailable')),
      addEventListener: () => undefined,
    };
    Object.preventExtensions(context);

    const tap = installRegistryTap(context);
    await tap.refresh();

    expect(tap.errors.map((error) => error.message)).toContain('registry unavailable');
  });
});
