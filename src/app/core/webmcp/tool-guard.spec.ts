import { inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import * as z from 'zod';
import { FakeClock } from '../../../testing/fake-clock';
import { provideVgTestingCore, TEST_NOW } from '../../../testing/testing-providers';
import type { PolicyTier } from '../domain/access-policy';
import { AccessControlStore } from '../state/access-control-store';
import { ActivityPulseStore } from '../state/activity-pulse-store';
import { CLOCK } from '../state/clock';
import { defineVgTool, toWireResult } from './define-tool';
import { VG_INVOCATION_SOURCE } from './tool-catalog';
import {
  AUDIT_ARGS_MAX,
  auditArgs,
  createGuardedToolExecutor,
  type ToolContext,
  type VgToolSpec,
} from './tool-guard';
import { GuardRejectionSchema, type GuardRejection } from './tool-schemas';
import type { ToolClientLike } from './webmcp-runtime';

const MIN = 60_000;

const Input = z.strictObject({
  x: z.number().describe('Center x in meters.'),
  y: z.number().describe('Center y in meters.'),
  widthMeters: z.number().min(1.2).max(4).optional().describe('Width in meters, 1.2 to 4.'),
});
type In = z.infer<typeof Input>;

const Output = z.strictObject({
  success: z.boolean(),
  message: z.string(),
  tableIds: z.array(z.string()),
});
type Out = z.infer<typeof Output>;

const moved: Out = { success: true, message: 'Moved table_5.', tableIds: ['table_5'] };

function makeSpec(overrides: Partial<VgToolSpec<In, Out>> = {}) {
  const handler = vi.fn<(args: In, ctx: ToolContext) => Out | Promise<Out>>(async () => moved);
  const spec: VgToolSpec<In, Out> = {
    name: 'test_tool',
    description: 'A fake tool for the guard specs.',
    minTier: 'floor_and_attendees',
    input: () => Input,
    output: Output,
    annotations: { readOnlyHint: false },
    handler,
    ...overrides,
  };
  return { spec, handler };
}

const approvalSpec = {
  headline: 'Seat 3 unassigned attendees automatically',
  items: [{ label: 'Maya Lin → T2' }],
  consequence: 'Seats change only after you approve.',
};

const withApproval = (extra: Partial<VgToolSpec<In, Out>> = {}) =>
  makeSpec({
    approval: () => approvalSpec,
    declinedResult: (note) => ({
      success: false,
      message: `Organizer declined. Note: "${note}"`,
      tableIds: [],
    }),
    cancelledResult: () => ({ success: false, message: 'Cancelled.', tableIds: [] }),
    ...extra,
  });

function setup(spec: VgToolSpec<In, Out>) {
  TestBed.configureTestingModule({ providers: [provideVgTestingCore()] });
  const execute = createGuardedToolExecutor(spec);
  return {
    call: (args: unknown, client?: ToolClientLike) =>
      TestBed.runInInjectionContext(() => execute(args, client)),
    acl: TestBed.inject(AccessControlStore),
    clock: TestBed.inject(CLOCK) as FakeClock,
    pulses: TestBed.inject(ActivityPulseStore),
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

const asRejection = (result: unknown): GuardRejection => {
  const parsed = GuardRejectionSchema.safeParse(result);
  if (!parsed.success) throw new Error(`Not a guard rejection: ${JSON.stringify(result)}`);
  return parsed.data;
};

const clockText = (epochMs: number): string => {
  const date = new Date(epochMs);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
};

describe('ToolGuard policy', () => {
  it('runs the handler and returns its structured result when the policy allows', async () => {
    const { spec, handler } = makeSpec();
    const { call, acl } = setup(spec);
    const result = await call({ x: 4, y: 5 });
    expect(result).toEqual(moved);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler.mock.calls[0][0]).toEqual({ x: 4, y: 5 });
    expect(acl.audit()).toHaveLength(1);
    expect(acl.audit()[0]).toMatchObject({
      toolName: 'test_tool',
      source: 'external_agent',
      outcome: 'SUCCESS',
      args: { x: 4, y: 5 },
      summary: 'Moved table_5.',
    });
    expect(acl.audit()[0].traceId).toEqual(expect.any(String));
  });

  it('checks policy before validation: expired policy plus a malformed payload is POLICY_BLOCKED', async () => {
    const { spec, handler } = makeSpec();
    const { call, clock, acl } = setup(spec);
    clock.advance(15 * MIN);

    const result = asRejection(await call({ x: 'twelve', injected: true }));
    expect(result).toEqual({
      ok: false,
      outcome: 'POLICY_BLOCKED',
      message: `"test_tool" requires the Floor & Attendees session policy, but the active policy is Observe Only (expired at ${clockText(TEST_NOW + 15 * MIN)}).`,
      fieldErrors: [],
      requiredTier: 'floor_and_attendees',
      retryHint:
        'Ask the organizer to grant Floor & Attendees access in Access Controls, then retry.',
    });
    expect(handler).not.toHaveBeenCalled();
    expect(acl.audit()[0]).toMatchObject({
      outcome: 'POLICY_BLOCKED',
      args: { x: 'twelve', injected: true },
    });
  });

  it('allows the call one millisecond before expiry and blocks it at expiry', async () => {
    const { spec, handler } = makeSpec();
    const { call, clock } = setup(spec);
    clock.advance(15 * MIN - 1);
    expect(await call({ x: 1, y: 1 })).toEqual(moved);
    clock.advance(1);
    expect(asRejection(await call({ x: 1, y: 1 })).outcome).toBe('POLICY_BLOCKED');
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('blocks mutating tools after a revoke and names the revocation', async () => {
    const { spec, handler } = makeSpec();
    const { call, acl } = setup(spec);
    acl.revoke();
    const result = asRejection(await call({ x: 1, y: 1 }));
    expect(result.outcome).toBe('POLICY_BLOCKED');
    expect(result.message).toBe(
      '"test_tool" requires the Floor & Attendees session policy, but the active policy is Observe Only (revoked).',
    );
    expect(handler).not.toHaveBeenCalled();
  });

  it('names the active tier when the grant is simply too low', async () => {
    const { spec } = makeSpec({ minTier: 'full_supervised' });
    const { call } = setup(spec);
    const result = asRejection(await call({ x: 1, y: 1 }));
    expect(result.message).toBe(
      '"test_tool" requires the Full Supervised session policy, but the active policy is Floor & Attendees.',
    );
    expect(result.requiredTier).toBe('full_supervised');
  });

  it.each(['expired', 'revoked'] as const)(
    'still runs observe_only tools when the policy is %s',
    async (state) => {
      const { spec, handler } = makeSpec({ minTier: 'observe_only' as PolicyTier });
      const { call, clock, acl } = setup(spec);
      if (state === 'revoked') acl.revoke();
      else clock.advance(15 * MIN);
      expect(await call({ x: 1, y: 1 })).toEqual(moved);
      expect(handler).toHaveBeenCalledTimes(1);
    },
  );
});

describe('ToolGuard zero-trust validation (PRD 8.2)', () => {
  it.each([
    ['x is a string', { x: 'twelve', y: 4 }, 'x: expected number, received string.'],
    ['y is missing', { x: 4 }, 'y: expected number, received undefined.'],
    [
      'widthMeters is out of range',
      { x: 4, y: 4, widthMeters: 25 },
      'widthMeters: must be between 1.2 and 4.',
    ],
    [
      'an unknown property is injected',
      { x: 4, y: 4, injected: true },
      'injected: unknown property; allowed properties are x, y, widthMeters.',
    ],
  ])(
    'rejects the call when %s, never reaching the handler',
    async (_label, payload, fieldError) => {
      const { spec, handler } = makeSpec();
      const { call, acl } = setup(spec);

      const result = asRejection(await call(payload));
      expect(result.outcome).toBe('VALIDATION_ERROR');
      expect(result.fieldErrors).toEqual([fieldError]);
      expect(result.message).toBe('Input rejected by VenueGrid validation (1 problem).');
      expect(result.retryHint).toBe(
        'Fix the listed fields and call test_tool again with only the documented properties.',
      );
      expect(result.requiredTier).toBeNull();
      expect(handler).not.toHaveBeenCalled();
      expect(acl.audit()[0]).toMatchObject({ outcome: 'VALIDATION_ERROR', toolName: 'test_tool' });
      expect(acl.audit()[0].summary).toBe(`Rejected: ${fieldError}`);
      expect(acl.telemetry().validationBlocked).toBe(1);
    },
  );

  it('treats a missing payload as an empty object', async () => {
    TestBed.configureTestingModule({ providers: [provideVgTestingCore()] });
    const noArgs: VgToolSpec<Record<string, never>, Out> = {
      name: 'test_tool',
      description: 'A fake tool without arguments.',
      minTier: 'observe_only',
      input: () => z.strictObject({}),
      output: Output,
      annotations: { readOnlyHint: true },
      handler: () => moved,
    };
    const execute = createGuardedToolExecutor(noArgs);
    expect(await TestBed.runInInjectionContext(() => execute(undefined))).toEqual(moved);
    expect(await TestBed.runInInjectionContext(() => execute(null))).toEqual(moved);
    expect(
      asRejection(await TestBed.runInInjectionContext(() => execute({ injected: true }))).outcome,
    ).toBe('VALIDATION_ERROR');
  });

  it('never coerces: a numeric string stays a validation error', async () => {
    const { spec, handler } = makeSpec();
    const { call } = setup(spec);
    expect(asRejection(await call({ x: '4', y: 4 })).outcome).toBe('VALIDATION_ERROR');
    expect(handler).not.toHaveBeenCalled();
  });
});

describe('ToolGuard approval', () => {
  it('keeps the handler waiting until the organizer approves, then succeeds with approval recorded', async () => {
    const { spec, handler } = withApproval();
    const { call, acl } = setup(spec);

    const pending = call({ x: 1, y: 2 });
    await flush();
    expect(handler).not.toHaveBeenCalled();
    expect(acl.approvals()).toHaveLength(1);
    expect(acl.approvals()[0]).toMatchObject({
      toolName: 'test_tool',
      minTier: 'floor_and_attendees',
      headline: approvalSpec.headline,
      traceId: acl.audit()[0].traceId,
    });
    expect(acl.audit()).toHaveLength(1);
    expect(acl.audit()[0]).toMatchObject({
      outcome: 'PENDING_APPROVAL',
      summary: `Waiting for organizer approval: ${approvalSpec.headline}`,
    });

    acl.approve(acl.approvals()[0].id);
    expect(await pending).toEqual(moved);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(acl.audit()).toHaveLength(1);
    expect(acl.audit()[0]).toMatchObject({ outcome: 'SUCCESS', approval: 'approved' });
    expect(acl.telemetry().approved).toBe(1);
  });

  it('returns the tool declined result with the trimmed note and never calls the handler', async () => {
    const { spec, handler } = withApproval();
    const { call, acl } = setup(spec);

    const pending = call({ x: 1, y: 2 });
    await flush();
    acl.decline(acl.approvals()[0].id, '  Keep T1 unchanged  ');

    expect(await pending).toEqual({
      success: false,
      message: 'Organizer declined. Note: "Keep T1 unchanged"',
      tableIds: [],
    });
    expect(handler).not.toHaveBeenCalled();
    expect(acl.audit()).toHaveLength(1);
    expect(acl.audit()[0]).toMatchObject({
      outcome: 'DECLINED_BY_USER',
      approval: 'declined',
      summary: 'Organizer declined: "Keep T1 unchanged"',
    });
    expect(acl.telemetry().declined).toBe(1);
  });

  it('cancels when the signal aborts during the wait: queue empties, no handler call', async () => {
    const { spec, handler } = withApproval();
    const { call, acl } = setup(spec);
    const controller = new AbortController();

    const pending = call({ x: 1, y: 2 }, { signal: controller.signal });
    await flush();
    expect(acl.approvals()).toHaveLength(1);
    controller.abort();

    expect(await pending).toEqual({ success: false, message: 'Cancelled.', tableIds: [] });
    expect(acl.approvals()).toEqual([]);
    expect(handler).not.toHaveBeenCalled();
    expect(acl.audit()[0]).toMatchObject({ outcome: 'CANCELLED', approval: 'cancelled' });
  });

  it('returns a guard failure on abort when the tool defines no cancelled result', async () => {
    const { spec, handler } = withApproval({ cancelledResult: undefined });
    const { call, acl } = setup(spec);
    const controller = new AbortController();

    const pending = call({ x: 1, y: 2 }, { signal: controller.signal });
    await flush();
    controller.abort();

    expect(asRejection(await pending).outcome).toBe('RUNTIME_ERROR');
    expect(handler).not.toHaveBeenCalled();
    expect(acl.audit()[0].outcome).toBe('CANCELLED');
  });

  it('does not start when the signal is already aborted', async () => {
    const { spec, handler } = withApproval();
    const { call, acl } = setup(spec);
    const controller = new AbortController();
    controller.abort();

    expect(await call({ x: 1, y: 2 }, { signal: controller.signal })).toEqual({
      success: false,
      message: 'Cancelled.',
      tableIds: [],
    });
    expect(handler).not.toHaveBeenCalled();
    expect(acl.approvals()).toEqual([]);
    expect(acl.audit()[0].outcome).toBe('CANCELLED');
  });

  it('turns a revoke during the wait into POLICY_BLOCKED', async () => {
    const { spec, handler } = withApproval();
    const { call, acl } = setup(spec);

    const pending = call({ x: 1, y: 2 });
    await flush();
    acl.revoke();

    const result = asRejection(await pending);
    expect(result.outcome).toBe('POLICY_BLOCKED');
    expect(result.requiredTier).toBe('floor_and_attendees');
    expect(handler).not.toHaveBeenCalled();
    expect(acl.audit()).toHaveLength(1);
    expect(acl.audit()[0].outcome).toBe('POLICY_BLOCKED');
    expect(acl.approvals()).toEqual([]);
  });

  it('checks the policy again after approval (time of check, time of use)', async () => {
    const { spec, handler } = withApproval();
    const { call, acl } = setup(spec);

    const pending = call({ x: 1, y: 2 });
    await flush();
    // Approve, then revoke before the guard resumes: the queue is already empty, so only the
    // second policy check can catch it.
    acl.approve(acl.approvals()[0].id);
    acl.revoke();

    expect(asRejection(await pending).outcome).toBe('POLICY_BLOCKED');
    expect(handler).not.toHaveBeenCalled();
    expect(acl.audit()[0]).toMatchObject({ outcome: 'POLICY_BLOCKED', approval: 'approved' });
  });

  it('answers straight away when the approval hook returns an early result', async () => {
    const early: Out = {
      success: true,
      message: 'All attendees are already seated.',
      tableIds: [],
    };
    const { spec, handler } = withApproval({ approval: () => ({ early }) });
    const { call, acl } = setup(spec);

    expect(await call({ x: 1, y: 2 })).toEqual(early);
    expect(handler).not.toHaveBeenCalled();
    expect(acl.approvals()).toEqual([]);
    expect(acl.audit()).toHaveLength(1);
    expect(acl.audit()[0]).toMatchObject({
      outcome: 'SUCCESS',
      summary: 'All attendees are already seated.',
    });
    expect(acl.audit()[0].approval).toBeUndefined();
  });

  it('keeps the injection context alive for the handler after the approval wait (D9)', async () => {
    const { spec } = withApproval({
      handler: async () => {
        inject(AccessControlStore);
        return moved;
      },
    });
    const { call, acl } = setup(spec);

    const pending = call({ x: 1, y: 2 });
    await flush();
    acl.approve(acl.approvals()[0].id);
    expect(await pending).toEqual(moved);
  });

  it('runs the approval hook with the parsed arguments and the context', async () => {
    const approval = vi.fn((_args: In, _ctx: ToolContext) => null);
    const { spec } = makeSpec({ approval });
    const { call } = setup(spec);
    await call({ x: 3, y: 4 }, { [VG_INVOCATION_SOURCE]: 'dev_simulator' });
    expect(approval).toHaveBeenCalledWith(
      { x: 3, y: 4 },
      expect.objectContaining({ actor: 'simulator' }),
    );
  });
});

describe('ToolGuard runtime safety', () => {
  it('turns a throwing handler into a generic RUNTIME_ERROR without leaking details', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { spec } = makeSpec({
      handler: () => {
        throw new Error('database password hunter2 at /srv/app/secret.ts:12');
      },
    });
    const { call, acl } = setup(spec);

    const result = asRejection(await call({ x: 1, y: 2 }));
    expect(result.outcome).toBe('RUNTIME_ERROR');
    expect(result.message).toBe('"test_tool" failed unexpectedly, so no change was confirmed.');
    expect(JSON.stringify(result)).not.toMatch(/hunter2|secret\.ts|\bat \//);
    expect(JSON.stringify(acl.audit())).not.toMatch(/hunter2|secret\.ts/);
    expect(acl.audit()[0].outcome).toBe('RUNTIME_ERROR');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('turns a rejected promise from the handler into RUNTIME_ERROR', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { spec } = makeSpec({ handler: () => Promise.reject(new Error('boom')) });
    const { call } = setup(spec);
    expect(asRejection(await call({ x: 1, y: 2 })).outcome).toBe('RUNTIME_ERROR');
    warn.mockRestore();
  });

  it('refuses an invalid output and never returns the malformed value', async () => {
    const { spec } = makeSpec({
      handler: () => ({ success: 'yes', message: 'leaked-secret', tableIds: [] }) as unknown as Out,
    });
    const { call, acl } = setup(spec);

    const result = asRejection(await call({ x: 1, y: 2 }));
    expect(result.outcome).toBe('RUNTIME_ERROR');
    expect(result.message).toBe('Tool produced an invalid result; no data was returned.');
    expect(JSON.stringify(result)).not.toContain('leaked-secret');
    expect(JSON.stringify(acl.audit())).not.toContain('leaked-secret');
    expect(acl.audit()[0].outcome).toBe('RUNTIME_ERROR');
  });

  it('refuses an output over 1,500 characters', async () => {
    const { spec } = makeSpec({
      handler: () => ({ success: true, message: 'x'.repeat(1_600), tableIds: [] }),
    });
    const { call, acl } = setup(spec);
    const result = asRejection(await call({ x: 1, y: 2 }));
    expect(result.outcome).toBe('RUNTIME_ERROR');
    expect(result.message).toBe('Output exceeded the 1,500-character budget.');
    expect(acl.audit()[0].outcome).toBe('RUNTIME_ERROR');
  });

  it('shrinks an over-budget output with fitToBudget, and re-validates what it returns', async () => {
    const big: Out = { success: true, message: 'x'.repeat(1_600), tableIds: [] };
    const fit = vi.fn((out: Out): Out => ({ ...out, message: out.message.slice(0, 100) }));
    const { spec } = makeSpec({ handler: () => big, fitToBudget: fit });
    const { call } = setup(spec);
    expect(await call({ x: 1, y: 2 })).toEqual({
      success: true,
      message: 'x'.repeat(100),
      tableIds: [],
    });
    expect(fit).toHaveBeenCalledTimes(1);

    const stillBig = makeSpec({ handler: () => big, fitToBudget: (out) => out });
    TestBed.resetTestingModule();
    expect(asRejection(await setup(stillBig.spec).call({ x: 1, y: 2 })).message).toBe(
      'Output exceeded the 1,500-character budget.',
    );

    const broken = makeSpec({
      handler: () => big,
      fitToBudget: () => ({ nope: true }) as unknown as Out,
    });
    TestBed.resetTestingModule();
    expect(asRejection(await setup(broken.spec).call({ x: 1, y: 2 })).message).toBe(
      'Tool produced an invalid result; no data was returned.',
    );
  });

  it('does not call fitToBudget for an output that already fits', async () => {
    const fit = vi.fn((out: Out) => out);
    const { spec } = makeSpec({ fitToBudget: fit });
    const { call } = setup(spec);
    await call({ x: 1, y: 2 });
    expect(fit).not.toHaveBeenCalled();
  });

  it('records a domain refusal as SUCCESS with a "Refused:" summary', async () => {
    const refusal: Out = {
      success: false,
      message: 'Table "table_1" is pinned by the organizer.',
      tableIds: [],
    };
    const { spec } = makeSpec({ handler: () => refusal });
    const { call, acl } = setup(spec);
    expect(await call({ x: 1, y: 2 })).toEqual(refusal);
    expect(acl.audit()[0]).toMatchObject({
      outcome: 'SUCCESS',
      summary: 'Refused: Table "table_1" is pinned by the organizer.',
    });
  });
});

describe('ToolGuard source, actor and audit detail', () => {
  it('treats an ordinary call as an external agent and passes actor "agent" to the handler', async () => {
    const { spec, handler } = makeSpec();
    const { call, acl } = setup(spec);
    await call({ x: 1, y: 2 }, { signal: new AbortController().signal });
    expect(acl.audit()[0].source).toBe('external_agent');
    expect(handler.mock.calls[0][1]).toMatchObject({ actor: 'agent', source: 'external_agent' });
    expect(handler.mock.calls[0][1].traceId).toBe(acl.audit()[0].traceId);
  });

  it('reads the simulator marker from the app symbol: audit source dev_simulator, actor "simulator"', async () => {
    const { spec, handler } = makeSpec();
    const { call, acl } = setup(spec);
    await call({ x: 1, y: 2 }, { [VG_INVOCATION_SOURCE]: 'dev_simulator' });
    expect(acl.audit()[0].source).toBe('dev_simulator');
    expect(handler.mock.calls[0][1]).toMatchObject({ actor: 'simulator', source: 'dev_simulator' });
  });

  it('ignores look-alike markers that are not the app symbol or not the right value', async () => {
    const { spec } = makeSpec();
    const { call, acl } = setup(spec);
    const forged = {
      source: 'dev_simulator',
      [Symbol('venuegrid.v1.invocationSource')]: 'dev_simulator',
    };
    await call({ x: 1, y: 2 }, forged as ToolClientLike);
    await call({ x: 1, y: 2 }, { [VG_INVOCATION_SOURCE]: 'admin' });
    expect(acl.audit().map((r) => r.source)).toEqual(['external_agent', 'external_agent']);
  });

  it('stores args as a JSON-safe clone with strings cut to 200 characters', async () => {
    const { spec } = makeSpec();
    const { call, acl } = setup(spec);
    await call({
      x: 'y'.repeat(500),
      y: 3,
      nested: {
        deep: { deeper: { deepest: { gone: 1 } } },
        list: [1, 'z'.repeat(300), undefined, () => 1],
      },
      big: 10n,
      notFinite: Infinity,
    });
    const stored = acl.audit()[0].args as Record<string, unknown>;
    expect(stored['x']).toBe('y'.repeat(200));
    expect(stored['y']).toBe(3);
    expect(stored['big']).toBe('10');
    expect(stored['notFinite']).toBe('Infinity');
    expect((stored['nested'] as { list: unknown[] }).list).toEqual([
      1,
      'z'.repeat(200),
      null,
      null,
    ]);
    expect(JSON.parse(JSON.stringify(stored))).toEqual(stored);
    expect(JSON.stringify(stored)).not.toContain('gone');
  });

  it(`caps the stored args of a 30×30×30 payload at ${AUDIT_ARGS_MAX} characters`, async () => {
    const level = (make: () => unknown): Record<string, unknown> =>
      Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, make()]));
    const payload = level(() => level(() => level(() => 'q'.repeat(200))));
    const { spec } = makeSpec();
    const { call, acl } = setup(spec);

    await call(payload);

    const { args, outcome } = acl.audit()[0];
    expect(outcome).toBe('VALIDATION_ERROR');
    expect(args).toMatchObject({ truncated: true, preview: expect.any(String) });
    expect(JSON.stringify(args).length).toBeLessThanOrEqual(AUDIT_ARGS_MAX);
  });

  it('keeps the cap when the preview is full of characters that JSON escapes', () => {
    const quotes = Object.fromEntries(
      Array.from({ length: 30 }, (_, i) => [`k${i}`, '"\\'.repeat(100)]),
    );
    const args = auditArgs(quotes);
    expect(args['truncated']).toBe(true);
    expect(JSON.stringify(args).length).toBeLessThanOrEqual(AUDIT_ARGS_MAX);
  });

  it('keeps small args exactly as they were sent', () => {
    expect(auditArgs({ x: 1, label: 'T5', tags: ['a', 'b'] })).toEqual({
      x: 1,
      label: 'T5',
      tags: ['a', 'b'],
    });
  });

  it('stores non-object payloads under "value" and a missing payload as {}', async () => {
    const { spec } = makeSpec();
    const { call, acl } = setup(spec);
    await call('hello');
    await call(undefined);
    await call([1, 2]);
    expect(acl.audit().map((r) => r.args)).toEqual([{ value: [1, 2] }, {}, { value: 'hello' }]);
  });

  it('rounds durationMs to 0.1', async () => {
    let now = 100;
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 12.3456));
    const { spec } = makeSpec();
    const { call, acl } = setup(spec);
    await call({ x: 1, y: 2 });
    vi.restoreAllMocks();
    const { durationMs } = acl.audit()[0];
    expect(Math.round(durationMs * 10) / 10).toBe(durationMs);
    expect(durationMs).toBeGreaterThan(0);
  });

  it('keeps the first 400 characters of the result as a preview', async () => {
    const { spec } = makeSpec({
      handler: () => ({ success: true, message: 'm'.repeat(900), tableIds: [] }),
    });
    const { call, acl } = setup(spec);
    await call({ x: 1, y: 2 });
    const preview = acl.audit()[0].resultPreview as string;
    expect(preview).toHaveLength(400);
    expect(preview.startsWith('{"success":true,"message":"mmm')).toBe(true);
  });
});

describe('ToolGuard activity pulses', () => {
  const TOAST = 'Agent · test_tool → T5 (15.20m, 7.80m)';
  const announcing = (out: Out = moved) => ({
    handler: (_args: In, ctx: ToolContext): Out => {
      if (out.tableIds.length > 0) ctx.announce({ tableIds: out.tableIds, summary: TOAST });
      return out;
    },
  });

  it('emits a pulse and a toast on SUCCESS for what the handler announced', async () => {
    const { spec } = makeSpec(announcing());
    const { call, pulses } = setup(spec);
    await call({ x: 1, y: 2 });
    expect(pulses.pulses()).toHaveLength(1);
    expect(pulses.pulses()[0]).toMatchObject({ toolName: 'test_tool', tableIds: ['table_5'] });
    expect(pulses.latestToast()?.summary).toBe(TOAST);
  });

  it('emits every announcement, keeping each delay', async () => {
    const { spec } = makeSpec({
      handler: (_args, ctx) => {
        ctx.announce({ tableIds: ['table_2'], summary: TOAST });
        ctx.announce({ tableIds: ['table_6'], summary: TOAST, delayMs: 250 });
        return moved;
      },
    });
    const { call, pulses, clock } = setup(spec);
    await call({ x: 1, y: 2 });
    expect(pulses.pulses().map((p) => p.tableIds[0])).toEqual(['table_2']);
    clock.advance(250);
    expect(pulses.pulses().map((p) => p.tableIds[0])).toEqual(['table_2', 'table_6']);
  });

  it('emits nothing when the handler announces nothing', async () => {
    const { spec } = makeSpec(announcing({ success: false, message: 'Refused.', tableIds: [] }));
    const { call, pulses } = setup(spec);
    await call({ x: 1, y: 2 });
    expect(pulses.pulses()).toEqual([]);
    expect(pulses.latestToast()).toBeNull();
  });

  it('emits nothing when the result fails output validation', async () => {
    const { spec } = makeSpec({
      handler: (_args, ctx) => {
        ctx.announce({ tableIds: ['table_5'], summary: TOAST });
        return { ...moved, extra: true } as Out;
      },
    });
    const { call, pulses } = setup(spec);
    expect(asRejection(await call({ x: 1, y: 2 })).outcome).toBe('RUNTIME_ERROR');
    expect(pulses.pulses()).toEqual([]);
    expect(pulses.latestToast()).toBeNull();
  });

  it('emits nothing for blocked, invalid, declined or failed calls', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { spec } = withApproval(announcing());
    const { call, acl, pulses } = setup(spec);

    expect(asRejection(await call({ x: 'bad', y: 2 })).outcome).toBe('VALIDATION_ERROR');

    const declined = call({ x: 1, y: 2 });
    await flush();
    acl.decline(acl.approvals()[0].id);
    await declined;

    acl.revoke();
    expect(asRejection(await call({ x: 1, y: 2 })).outcome).toBe('POLICY_BLOCKED');

    expect(pulses.pulses()).toEqual([]);
    expect(pulses.latestToast()).toBeNull();

    const failing = makeSpec({
      handler: (_args, ctx) => {
        ctx.announce({ tableIds: ['table_5'], summary: TOAST });
        throw new Error('boom');
      },
    });
    TestBed.resetTestingModule();
    const second = setup(failing.spec);
    await second.call({ x: 1, y: 2 });
    expect(second.pulses.pulses()).toEqual([]);
    warn.mockRestore();
  });
});

describe('defineVgTool', () => {
  const define = (overrides: Partial<VgToolSpec<In, Out>> = {}) =>
    defineVgTool(makeSpec(overrides).spec);

  it('builds the descriptor Angular registers, with Zod-generated schemas', () => {
    const tool = define({ annotations: { readOnlyHint: true, consequentialHint: false } });
    expect(tool.name).toBe('test_tool');
    expect(tool.description).toBe('A fake tool for the guard specs.');
    expect(tool.annotations).toEqual({ readOnlyHint: true, consequentialHint: false });
    expect(tool.inputSchema).toMatchObject({
      type: 'object',
      additionalProperties: false,
      required: ['x', 'y'],
    });
    expect(tool.inputSchema).not.toHaveProperty('$schema');
    expect(typeof tool.execute).toBe('function');
  });

  it('attaches outputSchema as anyOf[success, GuardRejection] (D3)', () => {
    const tool = define() as unknown as { outputSchema: { anyOf: Record<string, unknown>[] } };
    expect(tool.outputSchema.anyOf).toHaveLength(2);
    expect(tool.outputSchema.anyOf[0]).toMatchObject({
      type: 'object',
      additionalProperties: false,
    });
    expect(Object.keys(tool.outputSchema.anyOf[0]['properties'] as object)).toEqual([
      'success',
      'message',
      'tableIds',
    ]);
    expect(Object.keys(tool.outputSchema.anyOf[1]['properties'] as object)).toEqual([
      'ok',
      'outcome',
      'message',
      'fieldErrors',
      'requiredTier',
      'retryHint',
    ]);
  });

  it('runs the guarded pipeline from execute and returns the structured object (D6)', async () => {
    const tool = define();
    TestBed.configureTestingModule({ providers: [provideVgTestingCore()] });
    const signal = new AbortController().signal;
    const ok = await TestBed.runInInjectionContext(() => tool.execute({ x: 1, y: 2 }, { signal }));
    expect(ok).toEqual(moved);
    const bad = await TestBed.runInInjectionContext(() =>
      tool.execute({ x: 'twelve', y: 2 }, { signal }),
    );
    expect(asRejection(bad).outcome).toBe('VALIDATION_ERROR');
  });

  it('returns the wire result unchanged', () => {
    const value = { a: 1 };
    expect(toWireResult(value)).toBe(value);
  });

  it('throws VG_TOOL_NOT_STRICT for a schema that accepts unknown properties', () => {
    expect(() => define({ input: () => z.object({ x: z.number(), y: z.number() }) })).toThrow(
      /VG_TOOL_NOT_STRICT/,
    );
    expect(() => define({ input: () => z.looseObject({ x: z.number(), y: z.number() }) })).toThrow(
      /VG_TOOL_NOT_STRICT/,
    );
    expect(() =>
      define({ input: () => z.object({ x: z.number(), y: z.number() }).passthrough() }),
    ).toThrow(/VG_TOOL_NOT_STRICT/);
  });

  it('throws VG_TOOL_BUDGET for a 31-character name', () => {
    expect(() => define({ name: 'a'.repeat(30) })).not.toThrow();
    expect(() => define({ name: 'a'.repeat(31) })).toThrow(/VG_TOOL_BUDGET/);
  });

  it('throws VG_TOOL_BUDGET for a description over 500 characters', () => {
    expect(() => define({ description: 'd'.repeat(500) })).not.toThrow();
    expect(() => define({ description: 'd'.repeat(501) })).toThrow(/VG_TOOL_BUDGET/);
  });

  it('throws VG_TOOL_BUDGET for a parameter name over 30 characters or a parameter description over 150', () => {
    const longName = 'p'.repeat(31);
    expect(() =>
      define({ input: () => z.strictObject({ [longName]: z.number() }) as never }),
    ).toThrow(/VG_TOOL_BUDGET/);

    const withDescription = (text: string) => () =>
      z.strictObject({ x: z.number().describe(text) }) as never;
    expect(() => define({ input: withDescription('d'.repeat(150)) })).not.toThrow();
    expect(() => define({ input: withDescription('d'.repeat(151)) })).toThrow(/VG_TOOL_BUDGET/);
  });
});
