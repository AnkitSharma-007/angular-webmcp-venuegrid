import { TestBed } from '@angular/core/testing';
import { FakeClock } from '../../../testing/fake-clock';
import { MemoryStorage } from '../../../testing/memory-storage';
import { provideVgTestingCore, TEST_NOW } from '../../../testing/testing-providers';
import type { AuditOutcome } from '../domain/access-policy';
import {
  AccessControlStore,
  AUDIT_CAP,
  AUDIT_LOG_MAX_CHARS,
  formatCountdown,
  type NewAuditRecord,
} from './access-control-store';
import { STORAGE_KEYS } from './app-storage';
import { CLOCK } from './clock';

const MIN = 60_000;

function setup(storage = new MemoryStorage(), now = TEST_NOW) {
  TestBed.configureTestingModule({ providers: [provideVgTestingCore({ storage, now })] });
  return {
    store: TestBed.inject(AccessControlStore),
    clock: TestBed.inject(CLOCK) as FakeClock,
    storage,
  };
}

/** `MemoryStorage` with a quota in characters of keys and values; a write past it throws, as in a browser. */
class QuotaStorage extends MemoryStorage {
  limit = Number.POSITIVE_INFINITY;

  used(): number {
    let total = 0;
    for (const [key, value] of this.items) total += key.length + value.length;
    return total;
  }

  override setItem(key: string, value: string): void {
    const previous = this.items.get(key);
    const freed = previous === undefined ? 0 : key.length + previous.length;
    if (this.used() - freed + key.length + value.length > this.limit) {
      throw new DOMException('quota', 'QuotaExceededError');
    }
    super.setItem(key, value);
  }
}

/** Simulates a page reload at `now`: a fresh injector and clock over the same storage. */
function reload(storage: MemoryStorage, now = TEST_NOW) {
  TestBed.resetTestingModule();
  return setup(storage, now);
}

const audit = (outcome: AuditOutcome, extra: Partial<NewAuditRecord> = {}): NewAuditRecord => ({
  toolName: 'reposition_table',
  source: 'external_agent',
  outcome,
  summary: `${outcome} summary`,
  ...extra,
});

describe('AccessControlStore policy', () => {
  it('starts with a 15-minute floor_and_attendees grant on first launch', () => {
    const { store } = setup();
    expect(store.policy()).toEqual({
      tier: 'floor_and_attendees',
      grantedAt: TEST_NOW,
      expiresAt: TEST_NOW + 15 * MIN,
      revoked: false,
    });
    expect(store.effectiveTier()).toBe('floor_and_attendees');
    expect(store.isActive()).toBe(true);
    expect(store.remainingSeconds()).toBe(900);
    expect(store.statusLabel()).toBe('15:00');
  });

  it('saves the first-launch default so a reload cannot grant it again', () => {
    const { storage } = setup();
    const saved = JSON.parse(storage.snapshot()[STORAGE_KEYS.policy]);
    expect(saved.expiresAt).toBe(TEST_NOW + 15 * MIN);

    // Back 20 minutes later: the stored grant is used as it was, and it has run out.
    const second = reload(storage, TEST_NOW + 20 * MIN);
    expect(second.store.policy().expiresAt).toBe(TEST_NOW + 15 * MIN);
    expect(second.store.canExecute('floor_and_attendees')).toBe(false);
    expect(second.store.statusLabel()).toBe('Expired');
  });

  it('allows a tool at expiresAt - 1 ms and blocks it at expiresAt', () => {
    const { store, clock } = setup();
    clock.advance(15 * MIN - 1);
    expect(store.canExecute('floor_and_attendees')).toBe(true);
    clock.advance(1);
    expect(store.canExecute('floor_and_attendees')).toBe(false);
    expect(store.canExecute('attendees_unlocked')).toBe(false);
    expect(store.canExecute('observe_only')).toBe(true);
    expect(store.effectiveTierNow()).toBe('observe_only');
  });

  it('snapshotNow reads the whole status from the clock in one go', () => {
    const { store, clock } = setup();
    store.grant('full_supervised', 1_200);
    clock.advance(1_000);
    expect(store.snapshotNow()).toEqual({
      tier: 'full_supervised',
      isActive: true,
      expired: false,
      remainingSeconds: 1,
    });
    clock.advance(200);
    expect(store.snapshotNow()).toEqual({
      tier: 'observe_only',
      isActive: false,
      expired: true,
      remainingSeconds: 0,
    });
  });

  it('judges expiry from the clock, not from the once-a-second signal', () => {
    const { store, clock } = setup();
    // 500 ms short of the next tick: the signal still shows time left, the clock says it is over.
    store.grant('full_supervised', 1_200);
    clock.advance(1_000); // one tick: now = +1000, still active
    expect(store.isActive()).toBe(true);
    clock.advance(200); // clock reaches expiresAt; the next tick is 800 ms away
    expect(store.canExecute('full_supervised')).toBe(false);
    expect(store.isActive()).toBe(true);
    clock.advance(800);
    expect(store.isActive()).toBe(false);
    expect(store.statusLabel()).toBe('Expired');
    expect(store.remainingSeconds()).toBe(0);
  });

  it('only allows tiers up to the granted one', () => {
    const { store } = setup();
    store.grant('attendees_unlocked', null);
    expect(store.canExecute('observe_only')).toBe(true);
    expect(store.canExecute('attendees_unlocked')).toBe(true);
    expect(store.canExecute('floor_and_attendees')).toBe(false);
    expect(store.canExecute('full_supervised')).toBe(false);
  });

  it('revoke blocks mutating tiers but still allows observe_only', () => {
    const { store } = setup();
    store.revoke();
    expect(store.canExecute('attendees_unlocked')).toBe(false);
    expect(store.canExecute('floor_and_attendees')).toBe(false);
    expect(store.canExecute('observe_only')).toBe(true);
    expect(store.effectiveTier()).toBe('observe_only');
    expect(store.isActive()).toBe(false);
    expect(store.statusLabel()).toBe('Revoked');
  });

  it('keeps the revoked state across a reload', () => {
    const first = setup();
    first.store.revoke();

    const { store } = reload(first.storage);
    expect(store.policy().revoked).toBe(true);
    expect(store.canExecute('floor_and_attendees')).toBe(false);
    expect(store.statusLabel()).toBe('Revoked');
  });

  it('keeps an expired grant expired across a reload', () => {
    const first = setup();
    first.store.grant('full_supervised', 1_000);

    const { store } = reload(first.storage, TEST_NOW + 1_000);
    expect(store.canExecute('full_supervised')).toBe(false);
    expect(store.canExecute('observe_only')).toBe(true);
  });

  describe('when storage is full', () => {
    beforeEach(() => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('gives back audit space so a policy change is still saved', () => {
      const storage = new QuotaStorage();
      const first = setup(storage);
      first.store.grant('full_supervised', 60 * MIN);
      for (let i = 0; i < 10; i++)
        first.store.recordAudit(audit('SUCCESS', { summary: `call ${i}` }));
      storage.limit = storage.used();

      // "attendees_unlocked" is longer than "full_supervised", so this save needs more room.
      first.store.grant('attendees_unlocked', 30 * MIN);

      const { store } = reload(storage);
      expect(store.policy()).toMatchObject({ tier: 'attendees_unlocked', revoked: false });
      expect(store.audit()).toHaveLength(5);
      expect(store.audit()[0].summary).toBe('call 9');
    });

    it('saves a revoked policy when nothing can be freed, so a reload never restores the wider grant', () => {
      const storage = new QuotaStorage();
      const first = setup(storage);
      first.store.grant('full_supervised', 60 * MIN);
      storage.limit = storage.used();

      first.store.grant('attendees_unlocked', 30 * MIN);
      expect(first.store.policy().tier).toBe('attendees_unlocked');

      const { store } = reload(storage);
      expect(store.policy()).toMatchObject({ tier: 'observe_only', revoked: true });
      expect(store.canExecute('attendees_unlocked')).toBe(false);
      expect(store.statusLabel()).toBe('Revoked');
    });

    it('keeps a revoke across a reload after an agent floods the audit log', () => {
      const storage = new QuotaStorage();
      const first = setup(storage);
      first.store.grant('full_supervised', 60 * MIN);
      for (let i = 0; i < 40; i++) {
        first.store.recordAudit(audit('VALIDATION_ERROR', { args: { blob: 'x'.repeat(1_900) } }));
      }
      storage.limit = storage.used();

      first.store.revoke();

      const { store } = reload(storage);
      expect(store.policy().revoked).toBe(true);
      expect(store.canExecute('full_supervised')).toBe(false);
    });
  });

  describe('with an invalid saved policy', () => {
    beforeEach(() => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it.each([
      ['no longer matches the schema', '{"tier":"root"}'],
      [
        'adds a field the schema does not know',
        JSON.stringify({
          tier: 'full_supervised',
          grantedAt: TEST_NOW,
          expiresAt: null,
          revoked: false,
          extra: 1,
        }),
      ],
      ['is not JSON', '{not json'],
    ])('starts revoked when the saved policy %s, never with a fresh grant', (_label, saved) => {
      const { store, storage } = setup(new MemoryStorage({ [STORAGE_KEYS.policy]: saved }));

      expect(store.policy()).toEqual({
        tier: 'observe_only',
        grantedAt: TEST_NOW,
        expiresAt: null,
        revoked: true,
      });
      expect(store.canExecute('attendees_unlocked')).toBe(false);
      expect(store.statusLabel()).toBe('Revoked');
      // The locked policy is saved, so it stays locked after the next reload too.
      expect(reload(storage).store.policy().revoked).toBe(true);
    });
  });

  it('grant clears a revocation, restamps grantedAt and counts from now', () => {
    const { store, clock } = setup();
    store.revoke();
    clock.advance(5 * MIN);
    store.grant('full_supervised', 30 * MIN);
    expect(store.policy()).toEqual({
      tier: 'full_supervised',
      grantedAt: TEST_NOW + 5 * MIN,
      expiresAt: TEST_NOW + 35 * MIN,
      revoked: false,
    });
    expect(store.canExecute('full_supervised')).toBe(true);
    expect(store.remainingSeconds()).toBe(30 * 60);
  });

  it('counts down once a second', () => {
    const { store, clock } = setup();
    clock.advance(3_000);
    expect(store.remainingSeconds()).toBe(897);
    expect(store.statusLabel()).toBe('14:57');
  });

  it('rounds remaining seconds up', () => {
    const { store } = setup();
    store.grant('floor_and_attendees', 1_500);
    expect(store.remainingSeconds()).toBe(2);
  });

  it('reports "No expiry" with null remaining seconds', () => {
    const { store } = setup();
    store.grant('floor_and_attendees', null);
    expect(store.remainingSeconds()).toBeNull();
    expect(store.statusLabel()).toBe('No expiry');
    expect(store.isActive()).toBe(true);
  });

  it('runs the ticker only while the grant has an expiry', () => {
    const { store, clock } = setup();
    expect(clock.activeTimerCount).toBe(1);
    store.grant('floor_and_attendees', null);
    expect(clock.activeTimerCount).toBe(0);
    store.grant('floor_and_attendees', MIN);
    expect(clock.activeTimerCount).toBe(1);
    store.grant('full_supervised', 2 * MIN);
    expect(clock.activeTimerCount).toBe(1);
  });

  it('stops the ticker when the store is destroyed', () => {
    const { clock } = setup();
    expect(clock.activeTimerCount).toBe(1);
    TestBed.resetTestingModule();
    expect(clock.activeTimerCount).toBe(0);
  });
});

describe('formatCountdown', () => {
  it.each([
    [0, '00:00'],
    [5, '00:05'],
    [59, '00:59'],
    [60, '01:00'],
    [899, '14:59'],
    [3_599, '59:59'],
    [3_600, '1:00:00'],
    [3_725, '1:02:05'],
    [-4, '00:00'],
  ])('formats %i s as %s', (seconds, text) => {
    expect(formatCountdown(seconds)).toBe(text);
  });
});

describe('AccessControlStore audit log', () => {
  it('records newest first and returns the new id', () => {
    const { store } = setup();
    const a = store.recordAudit(audit('SUCCESS'));
    const b = store.recordAudit(audit('POLICY_BLOCKED'));
    expect(a).not.toBe(b);
    expect(store.audit().map((r) => r.id)).toEqual([b, a]);
    expect(store.audit()[0]).toMatchObject({ args: {}, durationMs: 0, timestamp: TEST_NOW });
  });

  it('updates a line in place and ignores unknown ids', () => {
    const { store } = setup();
    const id = store.recordAudit(audit('PENDING_APPROVAL'));
    store.updateAudit(id, { outcome: 'SUCCESS', approval: 'approved', durationMs: 12.3 });
    store.updateAudit('audit_missing', { outcome: 'RUNTIME_ERROR' });
    expect(store.audit()).toHaveLength(1);
    expect(store.audit()[0]).toMatchObject({
      id,
      outcome: 'SUCCESS',
      approval: 'approved',
      durationMs: 12.3,
    });
  });

  it(`keeps only the newest ${AUDIT_CAP} lines`, () => {
    const { store } = setup();
    for (let i = 0; i < AUDIT_CAP + 5; i++)
      store.recordAudit(audit('SUCCESS', { summary: `call ${i}` }));
    expect(store.audit()).toHaveLength(AUDIT_CAP);
    expect(store.audit()[0].summary).toBe(`call ${AUDIT_CAP + 4}`);
    expect(store.audit()[AUDIT_CAP - 1].summary).toBe('call 5');
  });

  it(`keeps the log within ${AUDIT_LOG_MAX_CHARS} characters, dropping the oldest lines`, () => {
    const first = setup();
    for (let i = 0; i < AUDIT_CAP; i++) {
      first.store.recordAudit(
        audit('SUCCESS', { summary: `call ${i}`, args: { blob: 'x'.repeat(1_900) } }),
      );
    }

    const kept = first.store.audit();
    expect(kept.length).toBeLessThan(AUDIT_CAP);
    expect(kept[0].summary).toBe(`call ${AUDIT_CAP - 1}`);
    const saved = first.storage.snapshot()[STORAGE_KEYS.audit];
    expect(saved.length).toBeLessThanOrEqual(AUDIT_LOG_MAX_CHARS);

    const { store } = reload(first.storage);
    expect(store.audit()).toEqual(kept);
  });

  it('persists the log and reloads it', () => {
    const first = setup();
    const id = first.store.recordAudit(audit('VALIDATION_ERROR', { args: { x: 'twelve' } }));
    first.store.updateAudit(id, { summary: 'Rejected: x: expected number, received string.' });

    const { store } = reload(first.storage);
    expect(store.audit()).toHaveLength(1);
    expect(store.audit()[0]).toMatchObject({
      id,
      outcome: 'VALIDATION_ERROR',
      args: { x: 'twelve' },
      summary: 'Rejected: x: expected number, received string.',
    });
  });

  it('counts telemetry from the log', () => {
    const { store } = setup();
    expect(store.telemetry()).toEqual({
      total: 0,
      policyBlocked: 0,
      validationBlocked: 0,
      approved: 0,
      declined: 0,
    });

    store.recordAudit(audit('SUCCESS'));
    store.recordAudit(audit('POLICY_BLOCKED'));
    store.recordAudit(audit('POLICY_BLOCKED'));
    store.recordAudit(audit('VALIDATION_ERROR'));
    store.recordAudit(audit('SUCCESS', { approval: 'approved' }));
    store.recordAudit(audit('DECLINED_BY_USER', { approval: 'declined' }));
    store.recordAudit(audit('CANCELLED', { approval: 'cancelled' }));

    expect(store.telemetry()).toEqual({
      total: 7,
      policyBlocked: 2,
      validationBlocked: 1,
      approved: 1,
      declined: 1,
    });
  });

  it('exports every record as valid JSON, newest first', () => {
    const { store } = setup();
    store.recordAudit(audit('SUCCESS', { summary: 'first' }));
    store.recordAudit(audit('VALIDATION_ERROR', { summary: 'second', args: { injected: true } }));

    const exported = JSON.parse(store.exportAuditJson());
    expect(exported).toHaveLength(2);
    expect(exported.map((r: { summary: string }) => r.summary)).toEqual(['second', 'first']);
    expect(exported[0].args).toEqual({ injected: true });
    expect(exported).toEqual(JSON.parse(JSON.stringify(store.audit())));
  });
});
