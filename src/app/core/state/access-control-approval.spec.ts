import { TestBed } from '@angular/core/testing';
import { FakeClock } from '../../../testing/fake-clock';
import { provideVgTestingCore, TEST_NOW } from '../../../testing/testing-providers';
import type { ApprovalDecision, PolicyTier } from '../domain/access-policy';
import {
  AccessControlStore,
  APPROVAL_NOTE_MAX,
  type ApprovalRequestInput,
} from './access-control-store';
import { CLOCK } from './clock';

const MIN = 60_000;

function setup() {
  TestBed.configureTestingModule({ providers: [provideVgTestingCore()] });
  return { store: TestBed.inject(AccessControlStore), clock: TestBed.inject(CLOCK) as FakeClock };
}

const request = (extra: Partial<ApprovalRequestInput> = {}): ApprovalRequestInput => ({
  toolName: 'propose_auto_seating',
  traceId: 'trace_1',
  minTier: 'attendees_unlocked',
  headline: 'Seat 3 unassigned attendees automatically',
  items: [{ label: 'Maya Lin → T2 · Founders VIP', detail: 'VIP zone' }],
  consequence: 'Seats change only after you approve.',
  ...extra,
});

/** Lets every already-queued promise reaction run. */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

/** Records the decision a pending promise settles with, so specs can tell "pending" from "settled". */
function track(promise: Promise<ApprovalDecision>) {
  const state: { decision: ApprovalDecision | null; count: number } = { decision: null, count: 0 };
  void promise.then((decision) => {
    state.decision = decision;
    state.count += 1;
  });
  return state;
}

describe('AccessControlStore approval gate', () => {
  it('keeps a request pending until approve, then resolves approved', async () => {
    const { store } = setup();
    const outcome = track(store.requestApproval(request()));
    await flush();
    expect(outcome.decision).toBeNull();
    expect(store.approvals()).toHaveLength(1);

    const [queued] = store.approvals();
    expect(queued).toMatchObject({
      toolName: 'propose_auto_seating',
      traceId: 'trace_1',
      minTier: 'attendees_unlocked',
      headline: 'Seat 3 unassigned attendees automatically',
      createdAt: TEST_NOW,
    });
    expect(queued.id).toEqual(expect.any(String));

    store.approve(queued.id);
    await flush();
    expect(outcome.decision).toEqual({ approved: true });
    expect(store.approvals()).toEqual([]);
  });

  it('declines with the note trimmed', async () => {
    const { store } = setup();
    const outcome = track(store.requestApproval(request()));
    store.decline(store.approvals()[0].id, '  Keep T1 unchanged  ');
    await flush();
    expect(outcome.decision).toEqual({
      approved: false,
      cancelled: false,
      reason: 'declined',
      note: 'Keep T1 unchanged',
    });
    expect(store.approvals()).toEqual([]);
  });

  it(`defaults the decline note to empty and caps it at ${APPROVAL_NOTE_MAX} characters`, async () => {
    const { store } = setup();
    const plain = track(store.requestApproval(request()));
    store.decline(store.approvals()[0].id);
    const long = track(store.requestApproval(request()));
    store.decline(store.approvals()[0].id, 'x'.repeat(500));
    await flush();
    expect(plain.decision).toMatchObject({ reason: 'declined', note: '' });
    expect(long.decision).toMatchObject({
      reason: 'declined',
      note: 'x'.repeat(APPROVAL_NOTE_MAX),
    });
  });

  it('resolves aborted at once for a signal that is already aborted, without queueing', async () => {
    const { store } = setup();
    const controller = new AbortController();
    controller.abort();
    const addListener = vi.spyOn(controller.signal, 'addEventListener');

    const decision = await store.requestApproval(request(), controller.signal);
    expect(decision).toEqual({ approved: false, cancelled: true, reason: 'aborted' });
    expect(store.approvals()).toEqual([]);
    expect(addListener).not.toHaveBeenCalled();
  });

  it('removes an aborted request from the queue and stops listening for the signal', async () => {
    const { store } = setup();
    const controller = new AbortController();
    const addListener = vi.spyOn(controller.signal, 'addEventListener');
    const removeListener = vi.spyOn(controller.signal, 'removeEventListener');

    const outcome = track(store.requestApproval(request(), controller.signal));
    expect(addListener).toHaveBeenCalledWith('abort', expect.any(Function), { once: true });
    expect(store.approvals()).toHaveLength(1);

    controller.abort();
    await flush();
    expect(outcome.decision).toEqual({ approved: false, cancelled: true, reason: 'aborted' });
    expect(store.approvals()).toEqual([]);
    expect(removeListener).toHaveBeenCalledWith('abort', addListener.mock.calls[0][1]);
  });

  it('stops listening for the signal when the organizer decides first', async () => {
    const { store } = setup();
    const controller = new AbortController();
    const removeListener = vi.spyOn(controller.signal, 'removeEventListener');

    const outcome = track(store.requestApproval(request(), controller.signal));
    store.approve(store.approvals()[0].id);
    await flush();
    expect(outcome.decision).toEqual({ approved: true });
    expect(removeListener).toHaveBeenCalledWith('abort', expect.any(Function));

    // A late abort changes nothing.
    controller.abort();
    await flush();
    expect(outcome.decision).toEqual({ approved: true });
    expect(outcome.count).toBe(1);
  });

  it('treats approve and decline after an abort as no-ops (no double resolve)', async () => {
    const { store } = setup();
    const controller = new AbortController();
    const outcome = track(store.requestApproval(request(), controller.signal));
    const { id } = store.approvals()[0];

    controller.abort();
    await flush();
    store.approve(id);
    store.decline(id, 'too late');
    store.approve('approval_unknown');
    await flush();

    expect(outcome.count).toBe(1);
    expect(outcome.decision).toEqual({ approved: false, cancelled: true, reason: 'aborted' });
  });

  it('treats a second answer as a no-op', async () => {
    const { store } = setup();
    const outcome = track(store.requestApproval(request()));
    const { id } = store.approvals()[0];
    store.approve(id);
    store.decline(id, 'changed my mind');
    await flush();
    expect(outcome.count).toBe(1);
    expect(outcome.decision).toEqual({ approved: true });
  });

  it('answers in first-in, first-out order and exposes "1 of 3" position data', async () => {
    const { store } = setup();
    const first = track(store.requestApproval(request({ headline: 'first' })));
    const second = track(store.requestApproval(request({ headline: 'second' })));
    const third = track(store.requestApproval(request({ headline: 'third' })));

    expect(store.approvals().map((r) => r.headline)).toEqual(['first', 'second', 'third']);
    expect(store.currentApproval()?.headline).toBe('first');
    expect(store.approvals().indexOf(store.currentApproval()!) + 1).toBe(1);
    expect(store.approvals()).toHaveLength(3);

    store.approve(store.currentApproval()!.id);
    await flush();
    expect(first.decision).toEqual({ approved: true });
    expect(second.decision).toBeNull();
    expect(store.currentApproval()?.headline).toBe('second');
    expect(store.approvals()).toHaveLength(2);

    store.decline(store.currentApproval()!.id);
    store.approve(store.currentApproval()!.id);
    await flush();
    expect(second.decision).toMatchObject({ reason: 'declined' });
    expect(third.decision).toEqual({ approved: true });
    expect(store.currentApproval()).toBeNull();
  });

  it('settles pending requests as policy_revoked when the policy is revoked', async () => {
    const { store } = setup();
    store.grant('full_supervised', null);
    const a = track(store.requestApproval(request()));
    const b = track(
      store.requestApproval(
        request({ minTier: 'full_supervised', toolName: 'reset_venue_layout' }),
      ),
    );
    await flush();
    expect(store.approvals()).toHaveLength(2);

    store.revoke();
    await flush();
    expect(a.decision).toEqual({ approved: false, cancelled: false, reason: 'policy_revoked' });
    expect(b.decision).toEqual({ approved: false, cancelled: false, reason: 'policy_revoked' });
    expect(store.approvals()).toEqual([]);
  });

  it('leaves a request waiting when the revoked policy still covers its tier', async () => {
    const { store } = setup();
    const readOnly = track(store.requestApproval(request({ minTier: 'observe_only' })));
    store.revoke();
    await flush();
    expect(readOnly.decision).toBeNull();
    expect(store.approvals()).toHaveLength(1);
  });

  it('settles only the requests above the tier when a lower tier is granted', async () => {
    const { store } = setup();
    const low = track(store.requestApproval(request({ minTier: 'attendees_unlocked' })));
    const high = track(store.requestApproval(request({ minTier: 'floor_and_attendees' })));
    store.grant('attendees_unlocked', null);
    await flush();
    expect(low.decision).toBeNull();
    expect(high.decision).toMatchObject({ reason: 'policy_revoked' });
    expect(store.approvals()).toHaveLength(1);
  });

  it('settles pending requests as policy_revoked when the policy expires during the wait', async () => {
    const { store, clock } = setup();
    const outcome = track(store.requestApproval(request({ minTier: 'floor_and_attendees' })));

    clock.advance(15 * MIN - 1_000);
    await flush();
    expect(outcome.decision).toBeNull();

    clock.advance(1_000);
    await flush();
    expect(outcome.decision).toEqual({
      approved: false,
      cancelled: false,
      reason: 'policy_revoked',
    });
    expect(store.approvals()).toEqual([]);
  });

  it('never queues a request the policy already rules out', async () => {
    const { store } = setup();
    store.revoke();
    const decision = await store.requestApproval(request({ minTier: 'floor_and_attendees' }));
    expect(decision).toEqual({ approved: false, cancelled: false, reason: 'policy_revoked' });
    expect(store.approvals()).toEqual([]);
  });

  it('releases pending callers and their abort listeners when the store is destroyed', async () => {
    const { store } = setup();
    const controller = new AbortController();
    const removeListener = vi.spyOn(controller.signal, 'removeEventListener');
    const outcome = track(store.requestApproval(request(), controller.signal));

    TestBed.resetTestingModule();
    await flush();
    expect(outcome.decision).toEqual({ approved: false, cancelled: true, reason: 'aborted' });
    expect(removeListener).toHaveBeenCalled();
  });

  it('keeps each request id unique', () => {
    const { store } = setup();
    const tiers: PolicyTier[] = ['observe_only', 'attendees_unlocked', 'floor_and_attendees'];
    for (const minTier of tiers) void store.requestApproval(request({ minTier }));
    expect(new Set(store.approvals().map((r) => r.id)).size).toBe(3);
  });
});
