import { DestroyRef, Service, computed, inject, signal } from '@angular/core';
import {
  TIER_RANK,
  type PolicyTier,
  type SessionPolicy,
  type ToolAuditRecord,
} from '../domain/access-policy';
import { AuditLogSchema, SessionPolicySchema } from '../domain/persisted-state';
import { AppStorage, STORAGE_KEYS } from './app-storage';
import { CLOCK, ID_FACTORY } from './clock';
import { DEFAULT_POLICY_DURATION_MS } from './seed-scenario';

export const AUDIT_CAP = 200;
export const POLICY_TICK_MS = 1_000;

/** What a caller supplies for a new audit line; the store adds the id (and defaults the rest). */
export type NewAuditRecord = Pick<ToolAuditRecord, 'toolName' | 'source' | 'outcome' | 'summary'> &
  Partial<Omit<ToolAuditRecord, 'id' | 'toolName' | 'source' | 'outcome' | 'summary'>>;

export type AuditPatch = Partial<Omit<ToolAuditRecord, 'id'>>;

export interface SecurityTelemetry {
  total: number;
  policyBlocked: number;
  validationBlocked: number;
  approved: number;
  declined: number;
}

/** `mm:ss`, or `h:mm:ss` from one hour up. */
export function formatCountdown(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${String(m).padStart(2, '0')}:${ss}`;
}

/**
 * The organizer's session policy (what an agent may do, and for how long) plus the tool audit log.
 *
 * Policy is persisted the moment it changes, including the first-launch default, so a reload can
 * never hand out a fresh grant. `canExecute` reads the clock directly: the 1-second `now` signal is
 * only for what the screen shows, so expiry is exact to the millisecond (D14).
 */
@Service()
export class AccessControlStore {
  private readonly storage = inject(AppStorage);
  private readonly clock = inject(CLOCK);
  private readonly ids = inject(ID_FACTORY);

  private readonly policyState = signal<SessionPolicy>(this.loadPolicy());
  private readonly nowState = signal(this.clock.now());
  private readonly auditState = signal<readonly ToolAuditRecord[]>(
    this.storage.read(STORAGE_KEYS.audit, AuditLogSchema, []).slice(0, AUDIT_CAP),
  );
  private stopTicker: (() => void) | null = null;

  readonly policy = this.policyState.asReadonly();
  /** Epoch ms, refreshed once a second while the policy has an expiry. Display only. */
  readonly now = this.nowState.asReadonly();
  readonly audit = this.auditState.asReadonly();

  private readonly expired = computed(() => {
    const { expiresAt } = this.policyState();
    return expiresAt !== null && this.nowState() >= expiresAt;
  });

  readonly effectiveTier = computed<PolicyTier>(() => {
    const policy = this.policyState();
    return policy.revoked || this.expired() ? 'observe_only' : policy.tier;
  });

  /** True while the grant is neither revoked nor expired. */
  readonly isActive = computed(() => !this.policyState().revoked && !this.expired());

  /** Whole seconds left (rounded up, never negative), or `null` when the grant has no expiry. */
  readonly remainingSeconds = computed<number | null>(() => {
    const { expiresAt } = this.policyState();
    if (expiresAt === null) return null;
    return Math.max(0, Math.ceil((expiresAt - this.nowState()) / 1000));
  });

  /** `Revoked`, `No expiry`, `Expired`, or the countdown (`14:59`, `1:00:00`). */
  readonly statusLabel = computed(() => {
    if (this.policyState().revoked) return 'Revoked';
    const remaining = this.remainingSeconds();
    if (remaining === null) return 'No expiry';
    return this.expired() ? 'Expired' : formatCountdown(remaining);
  });

  readonly telemetry = computed<SecurityTelemetry>(() => {
    const records = this.auditState();
    return {
      total: records.length,
      policyBlocked: records.filter((r) => r.outcome === 'POLICY_BLOCKED').length,
      validationBlocked: records.filter((r) => r.outcome === 'VALIDATION_ERROR').length,
      approved: records.filter((r) => r.approval === 'approved').length,
      declined: records.filter((r) => r.approval === 'declined').length,
    };
  });

  constructor() {
    // Persist the starting policy too, so the first-launch default is granted exactly once.
    this.storage.write(STORAGE_KEYS.policy, this.policyState());
    this.syncTicker();
    inject(DestroyRef).onDestroy(() => this.stopTick());
  }

  // Policy -------------------------------------------------------------------------------------

  /** Starts a fresh grant: clears any revocation and counts the duration from now. */
  grant(tier: PolicyTier, durationMs: number | null): void {
    const now = this.clock.now();
    this.nowState.set(now);
    this.setPolicy({
      tier,
      grantedAt: now,
      expiresAt: durationMs === null ? null : now + durationMs,
      revoked: false,
    });
  }

  /** Ends the grant at once. The tier stays on record, but nothing beyond `observe_only` is allowed. */
  revoke(): void {
    this.nowState.set(this.clock.now());
    this.setPolicy({ ...this.policyState(), revoked: true });
  }

  /** The tier in force right now, read from the clock rather than the ticking signal. */
  effectiveTierNow(): PolicyTier {
    const policy = this.policyState();
    if (policy.revoked) return 'observe_only';
    if (policy.expiresAt !== null && this.clock.now() >= policy.expiresAt) return 'observe_only';
    return policy.tier;
  }

  /** Whether the policy in force right now allows a tool that needs `minTier`. */
  canExecute(minTier: PolicyTier): boolean {
    return TIER_RANK[this.effectiveTierNow()] >= TIER_RANK[minTier];
  }

  // Audit log ----------------------------------------------------------------------------------

  /** Adds a line at the top of the log (newest first, 200 lines kept) and returns its id. */
  recordAudit(record: NewAuditRecord): string {
    const id = this.ids.next('audit');
    const entry: ToolAuditRecord = {
      args: {},
      durationMs: 0,
      timestamp: this.clock.now(),
      ...record,
      id,
    };
    this.setAudit([entry, ...this.auditState()].slice(0, AUDIT_CAP));
    return id;
  }

  /** Changes a line in place (for example `PENDING_APPROVAL` → `SUCCESS`). Unknown ids are ignored. */
  updateAudit(id: string, patch: AuditPatch): void {
    const records = this.auditState();
    if (!records.some((r) => r.id === id)) return;
    this.setAudit(records.map((r) => (r.id === id ? { ...r, ...patch, id } : r)));
  }

  /** The whole log as pretty-printed JSON, newest first. */
  exportAuditJson(): string {
    return JSON.stringify(this.auditState(), null, 2);
  }

  // Internals ----------------------------------------------------------------------------------

  private loadPolicy(): SessionPolicy {
    const now = this.clock.now();
    return this.storage.read<SessionPolicy>(STORAGE_KEYS.policy, SessionPolicySchema, {
      tier: 'floor_and_attendees',
      grantedAt: now,
      expiresAt: now + DEFAULT_POLICY_DURATION_MS,
      revoked: false,
    });
  }

  private setPolicy(policy: SessionPolicy): void {
    this.policyState.set(policy);
    this.storage.write(STORAGE_KEYS.policy, policy);
    this.syncTicker();
  }

  private setAudit(records: readonly ToolAuditRecord[]): void {
    this.auditState.set(records);
    this.storage.write(STORAGE_KEYS.audit, records);
  }

  /** The 1-second ticker runs only while there is an expiry to count down to. */
  private syncTicker(): void {
    this.stopTick();
    if (this.policyState().expiresAt === null) return;
    this.stopTicker = this.clock.every(POLICY_TICK_MS, () => this.tick());
  }

  private stopTick(): void {
    this.stopTicker?.();
    this.stopTicker = null;
  }

  private tick(): void {
    this.nowState.set(this.clock.now());
  }
}
