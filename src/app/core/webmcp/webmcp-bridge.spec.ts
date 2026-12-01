import { TestBed } from '@angular/core/testing';
import {
  FakeModelContext,
  type FakeTool,
  type FakeToolClient,
} from '../../../testing/fake-model-context';
import { TEST_NOW, provideVgTestingCore } from '../../../testing/testing-providers';
import { MAX_TAP_ERRORS, installRegistryTap } from './registry-tap';
import { VG_INVOCATION_SOURCE } from './tool-catalog';
import { WebMcpBridge } from './webmcp-bridge';
import {
  WEBMCP_RUNTIME,
  type ModelContextLike,
  type WebMcpMode,
  type WebMcpRuntime,
} from './webmcp-runtime';

function tool(name: string, extra: Partial<FakeTool> = {}): FakeTool {
  return { name, description: `Tool ${name}`, execute: () => ({ ok: true }), ...extra };
}

interface Setup {
  context: FakeModelContext;
  bridge: WebMcpBridge;
  runtime: WebMcpRuntime;
}

/**
 * Wires a fresh fake context, a tap on it and the bridge. `beforeBridge` runs after the tap is
 * installed (as in `main.ts`) but before the bridge exists.
 */
function setup(
  options: {
    extensible?: boolean;
    mode?: WebMcpMode;
    beforeBridge?: (context: FakeModelContext) => void;
  } = {},
): Setup {
  const context = new FakeModelContext();
  if (options.extensible === false) Object.preventExtensions(context);
  const runtime: WebMcpRuntime = {
    mode: options.mode ?? 'polyfill',
    context,
    tap: installRegistryTap(context, () => TEST_NOW),
  };
  options.beforeBridge?.(context);
  TestBed.configureTestingModule({
    providers: [provideVgTestingCore(), { provide: WEBMCP_RUNTIME, useValue: runtime }],
  });
  return { context, bridge: TestBed.inject(WebMcpBridge), runtime };
}

describe('WebMcpBridge registry mirror', () => {
  it('mirrors registrations and unregistrations', async () => {
    const { context, bridge } = setup();
    expect(bridge.toolCount()).toBe(0);
    const controller = new AbortController();

    await context.registerTool(tool('inspect_venue_state'), { signal: controller.signal });
    await context.registerTool(tool('check_layout_rules'));

    expect(bridge.tools().map((entry) => entry.name)).toEqual([
      'check_layout_rules',
      'inspect_venue_state',
    ]);
    expect(bridge.toolCount()).toBe(2);

    controller.abort();

    expect(bridge.tools().map((entry) => entry.name)).toEqual(['check_layout_rules']);
    expect(bridge.toolCount()).toBe(1);
  });

  it('picks up tools that were registered before it was created', async () => {
    const { bridge } = setup({
      beforeBridge: (context) => void context.registerTool(tool('switch_studio_view')),
    });

    expect(bridge.tools().map((entry) => entry.name)).toEqual(['switch_studio_view']);
  });

  it('sorts by scope (APP, ROUTE, EPHEMERAL, SIGNAL_FORM, unknown) and then by name', async () => {
    const { context, bridge } = setup();
    for (const name of [
      'zz_debug_tool',
      'enroll_attendee',
      'edit_focused_table',
      'seat_attendee',
      'reposition_table',
      'inspect_venue_state',
      'check_layout_rules',
      'switch_studio_view',
      'aa_debug_tool',
    ]) {
      await context.registerTool(tool(name));
    }

    expect(bridge.tools().map((entry) => `${entry.scope}:${entry.name}`)).toEqual([
      'APP:check_layout_rules',
      'APP:inspect_venue_state',
      'APP:switch_studio_view',
      'ROUTE:reposition_table',
      'ROUTE:seat_attendee',
      'EPHEMERAL:edit_focused_table',
      'SIGNAL_FORM:enroll_attendee',
      'UNKNOWN:aa_debug_tool',
      'UNKNOWN:zz_debug_tool',
    ]);
  });

  it('describes each tool with its catalog scope and inspector tags, and keeps outputSchema', async () => {
    const { context, bridge } = setup();
    const outputSchema = { anyOf: [{ type: 'object' }] };
    await context.registerTool(
      tool('inspect_venue_state', {
        description: 'Reads the plan',
        inputSchema: { type: 'object', properties: {}, required: [] },
        outputSchema,
        annotations: { readOnlyHint: true },
      }),
    );
    await context.registerTool(tool('propose_auto_seating'));
    await context.registerTool(tool('enroll_attendee'));
    await context.registerTool(tool('mystery_tool'));

    const byName = new Map(bridge.tools().map((entry) => [entry.name, entry]));
    expect(byName.get('inspect_venue_state')).toEqual({
      name: 'inspect_venue_state',
      description: 'Reads the plan',
      scope: 'APP',
      inputSchema: { type: 'object', properties: {}, required: [] },
      outputSchema,
      annotations: { readOnlyHint: true },
      tags: ['readOnly', 'zodGuarded'],
      registeredAt: TEST_NOW,
    });
    expect(byName.get('propose_auto_seating')?.tags).toEqual(['approvalGate', 'zodGuarded']);
    expect(byName.get('enroll_attendee')?.tags).toEqual(['signalForm']);
    expect(byName.get('mystery_tool')).toMatchObject({
      scope: 'UNKNOWN',
      tags: [],
      outputSchema: null,
      annotations: {},
    });
  });

  it('reads the catalog output schema when the context cannot be wrapped', async () => {
    const { context, bridge, runtime } = setup({ extensible: false });
    await context.registerTool(tool('check_layout_rules'));
    await runtime.tap?.refresh();

    const [entry] = bridge.tools();

    expect(runtime.tap?.mode).toBe('toolchange');
    const anyOf = (entry.outputSchema as { anyOf: { properties?: Record<string, unknown> }[] })
      .anyOf;
    expect(anyOf).toHaveLength(2);
    expect(Object.keys(anyOf[0].properties ?? {})).toContain('issueCount');
    expect(Object.keys(anyOf[1].properties ?? {})).toContain('outcome');
  });

  it('exposes the runtime mode', () => {
    const { bridge } = setup({ mode: 'native' });

    expect(bridge.runtimeMode()).toBe('native');
  });

  it('works without a runtime: no tools, mode unavailable', async () => {
    TestBed.configureTestingModule({ providers: [provideVgTestingCore()] });
    const bridge = TestBed.inject(WebMcpBridge);

    expect(bridge.runtimeMode()).toBe('unavailable');
    expect(bridge.tools()).toEqual([]);
    const { result } = await bridge.invoke('inspect_venue_state', {});
    expect(result).toMatchObject({ ok: false, outcome: 'RUNTIME_ERROR' });
  });

  it('stops listening to the tap when it is destroyed', async () => {
    const { context, bridge } = setup();
    await context.registerTool(tool('one'));
    expect(bridge.toolCount()).toBe(1);

    TestBed.resetTestingModule();
    await context.registerTool(tool('two'));

    expect(bridge.toolCount()).toBe(1);
  });
});

describe('WebMcpBridge.waitForTools', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('resolves true at once when every tool is already registered', async () => {
    const { context, bridge } = setup();
    await context.registerTool(tool('reposition_table'));

    await expect(bridge.waitForTools(['reposition_table'], { timeoutMs: 1_500 })).resolves.toBe(
      true,
    );
  });

  it('resolves true for an empty list', async () => {
    const { bridge } = setup();

    await expect(bridge.waitForTools([], { timeoutMs: 1_500 })).resolves.toBe(true);
  });

  it('resolves true as soon as the last missing tool appears', async () => {
    const { context, bridge } = setup();
    const settled = vi.fn();
    const waiting = bridge
      .waitForTools(['reposition_table', 'seat_attendee'], { timeoutMs: 1_500 })
      .then(settled);

    await context.registerTool(tool('reposition_table'));
    await vi.advanceTimersByTimeAsync(100);
    expect(settled).not.toHaveBeenCalled();

    await context.registerTool(tool('seat_attendee'));
    await waiting;

    expect(settled).toHaveBeenCalledWith(true);
  });

  it('resolves false at the timeout, never earlier and never by rejecting', async () => {
    const { context, bridge } = setup();
    await context.registerTool(tool('reposition_table'));
    const settled = vi.fn();
    const waiting = bridge
      .waitForTools(['reposition_table', 'seat_attendee'], { timeoutMs: 1_500 })
      .then(settled);

    await vi.advanceTimersByTimeAsync(1_499);
    expect(settled).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await waiting;

    expect(settled).toHaveBeenCalledWith(false);
  });

  it('clears its timer once the tools arrive', async () => {
    const { context, bridge } = setup();
    const waiting = bridge.waitForTools(['seat_attendee'], { timeoutMs: 1_500 });

    await context.registerTool(tool('seat_attendee'));
    await waiting;

    expect(vi.getTimerCount()).toBe(0);
  });

  it('resolves false for a waiter that is still pending when the bridge is destroyed', async () => {
    const { bridge } = setup();
    const waiting = bridge.waitForTools(['seat_attendee'], { timeoutMs: 60_000 });

    TestBed.resetTestingModule();

    await expect(waiting).resolves.toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('WebMcpBridge.invoke', () => {
  it('calls the tapped execute with the simulator symbol and the caller signal', async () => {
    const { context, bridge } = setup();
    const execute = vi.fn((_args: unknown, _client: FakeToolClient) => ({ echoed: true }));
    await context.registerTool(tool('inspect_venue_state', { execute }));
    const controller = new AbortController();

    const { result } = await bridge.invoke(
      'inspect_venue_state',
      { a: 1 },
      { source: 'dev_simulator', signal: controller.signal },
    );

    expect(result).toEqual({ echoed: true });
    expect(execute).toHaveBeenCalledTimes(1);
    const [args, client] = execute.mock.calls[0];
    expect(args).toEqual({ a: 1 });
    expect(client[VG_INVOCATION_SOURCE]).toBe('dev_simulator');
    expect(client.signal).toBe(controller.signal);
  });

  it('omits the signal when the caller gives none', async () => {
    const { context, bridge } = setup();
    const execute = vi.fn((_args: unknown, _client: FakeToolClient) => 'ok');
    await context.registerTool(tool('check_layout_rules', { execute }));

    await bridge.invoke('check_layout_rules', {});

    expect(execute.mock.calls[0][1].signal).toBeUndefined();
    expect(execute.mock.calls[0][1][VG_INVOCATION_SOURCE]).toBe('dev_simulator');
  });

  it('awaits an asynchronous tool and measures latency in milliseconds with one decimal', async () => {
    const { context, bridge } = setup();
    await context.registerTool(
      tool('check_layout_rules', { execute: async () => ({ done: true }) }),
    );
    vi.spyOn(performance, 'now').mockReturnValueOnce(10).mockReturnValueOnce(52.34);

    const outcome = await bridge.invoke('check_layout_rules', {});

    expect(outcome).toEqual({ result: { done: true }, latencyMs: 42.3 });
  });

  it('resolves a RUNTIME_ERROR result for an unknown tool', async () => {
    const { bridge } = setup();

    const { result, latencyMs } = await bridge.invoke('nope', {});

    expect(result).toEqual({
      ok: false,
      outcome: 'RUNTIME_ERROR',
      message: 'Tool "nope" is not registered.',
      fieldErrors: [],
      requiredTier: null,
      retryHint: expect.any(String),
    });
    expect(latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('does not find a tool after it was unregistered', async () => {
    const { context, bridge } = setup();
    const controller = new AbortController();
    await context.registerTool(tool('seat_attendee'), { signal: controller.signal });
    controller.abort();

    const { result } = await bridge.invoke('seat_attendee', {});

    expect(result).toMatchObject({
      outcome: 'RUNTIME_ERROR',
      message: 'Tool "seat_attendee" is not registered.',
    });
  });

  it('turns a throwing tool into a RUNTIME_ERROR result instead of rejecting', async () => {
    const { context, bridge } = setup();
    await context.registerTool(
      tool('check_layout_rules', {
        execute: () => {
          throw new Error('boom');
        },
      }),
    );

    const { result } = await bridge.invoke('check_layout_rules', {});

    expect(result).toMatchObject({
      ok: false,
      outcome: 'RUNTIME_ERROR',
      message: 'Tool "check_layout_rules" failed: boom',
    });
  });

  it('runs through executeTool and parses the JSON text when the context was only read through toolchange', async () => {
    const { context, bridge, runtime } = setup({ extensible: false });
    const execute = vi.fn((input: unknown, _client: FakeToolClient) => ({ received: input }));
    await context.registerTool(tool('check_layout_rules', { execute }));
    await runtime.tap?.refresh();

    const { result } = await bridge.invoke('check_layout_rules', { severity: 'error' });

    expect(runtime.tap?.mode).toBe('toolchange');
    expect(result).toEqual({ received: { severity: 'error' } });
    // executeTool() cannot carry the simulator symbol, so the guard would see an external agent.
    expect(execute.mock.calls[0][1][VG_INVOCATION_SOURCE]).toBeUndefined();
  });

  it('returns the text itself when the wire result is not JSON', async () => {
    const context: ModelContextLike = {
      registerTool: () => undefined,
      getTools: () => [{ name: 'check_layout_rules', description: 'x' }],
      addEventListener: () => undefined,
      executeTool: () => Promise.resolve('plain text'),
    };
    Object.preventExtensions(context);
    const runtime: WebMcpRuntime = { mode: 'native', context, tap: installRegistryTap(context) };
    await runtime.tap?.refresh();
    TestBed.configureTestingModule({
      providers: [provideVgTestingCore(), { provide: WEBMCP_RUNTIME, useValue: runtime }],
    });

    const { result } = await TestBed.inject(WebMcpBridge).invoke('check_layout_rules', {});

    expect(result).toBe('plain text');
  });

  it('reports a context without executeTool as a RUNTIME_ERROR result', async () => {
    const context: ModelContextLike = {
      registerTool: () => undefined,
      getTools: () => [{ name: 'check_layout_rules', description: 'x' }],
      addEventListener: () => undefined,
    };
    Object.preventExtensions(context);
    const runtime: WebMcpRuntime = { mode: 'native', context, tap: installRegistryTap(context) };
    await runtime.tap?.refresh();
    TestBed.configureTestingModule({
      providers: [provideVgTestingCore(), { provide: WEBMCP_RUNTIME, useValue: runtime }],
    });

    const { result } = await TestBed.inject(WebMcpBridge).invoke('check_layout_rules', {});

    expect(result).toMatchObject({
      outcome: 'RUNTIME_ERROR',
      message: 'Tool "check_layout_rules" cannot be called from this browser.',
    });
  });
});

describe('WebMcpBridge registration errors', () => {
  it('surfaces a registration error that the tap recorded', async () => {
    const { context, bridge } = setup();
    await context.registerTool(tool('seat_attendee'));

    await expect(context.registerTool(tool('seat_attendee'))).rejects.toMatchObject({
      name: 'InvalidStateError',
    });

    expect(bridge.registrationErrors()).toEqual([
      {
        toolName: 'seat_attendee',
        kind: 'InvalidStateError',
        message: 'A tool named seat_attendee is already registered',
        at: TEST_NOW,
      },
    ]);
    expect(bridge.tools()).toHaveLength(1);
  });

  it('records an error reported by a caller with the clock time', () => {
    const { bridge } = setup();

    bridge.reportRegistrationError(
      'edit_focused_table',
      new DOMException('Registry closed', 'InvalidStateError'),
    );

    expect(bridge.registrationErrors()).toEqual([
      {
        toolName: 'edit_focused_table',
        kind: 'InvalidStateError',
        message: 'Registry closed',
        at: TEST_NOW,
      },
    ]);
  });

  it('lists a failure once when both the tap and the caller saw it', async () => {
    const { context, bridge } = setup();
    await context.registerTool(tool('edit_focused_table'));
    const rejection: unknown = await context
      .registerTool(tool('edit_focused_table'))
      .catch((error: unknown) => error);

    bridge.reportRegistrationError('edit_focused_table', rejection);

    expect(bridge.registrationErrors()).toHaveLength(1);
  });

  it('keeps only the newest MAX_TAP_ERRORS reported errors', () => {
    const { bridge } = setup();

    for (let i = 0; i < MAX_TAP_ERRORS + 10; i++) {
      bridge.reportRegistrationError('edit_focused_table', `failure ${i}`);
    }

    const errors = bridge.registrationErrors();
    expect(errors).toHaveLength(MAX_TAP_ERRORS);
    expect(errors[0].message).toBe('failure 10');
    expect(errors.at(-1)?.message).toBe(`failure ${MAX_TAP_ERRORS + 9}`);
  });

  it('accepts a reported value that is not an Error', () => {
    const { bridge } = setup();

    bridge.reportRegistrationError('edit_focused_table', 'registry closed');

    expect(bridge.registrationErrors()[0]).toMatchObject({
      kind: 'Error',
      message: 'registry closed',
    });
  });
});
