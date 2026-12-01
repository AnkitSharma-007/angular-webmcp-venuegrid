import { DestroyRef, Service, computed, inject, signal } from '@angular/core';
import {
  TIER_RANK,
  type ApprovalDecision,
  type ApprovalRequest,
  type PolicyTier,
  type SessionPolicy,
  type ToolAuditRecord,
} from '../domain/access-policy';
import { AuditLogSchema, SessionPolicySchema } from '../domain/persisted-state';
import { AppStorage, STORAGE_KEYS } from './app-storage';
import { CLOCK, ID_FACTORY } from './clock';
import { DEFAULT_POLICY_DURATION_MS } from './seed-scenario';

export const AUDIT_CAP = 200;
/** Largest audit log kept, in characters of JSON. The oldest lines go first. */
export const AUDIT_LOG_MAX_CHARS = 200_000;
export const POLICY_TICK_MS = 1_000;
export const APPROVAL_NOTE_MAX = 200;

/** What a tool supplies to ask the organizer; the store adds the id and the time. */
export type ApprovalRequestInput = Omit<ApprovalRequest, 'id' | 'createdAt'>;

/** One queued request: how to settle it, and how to stop listening for its abort signal. */
interface PendingApproval {
  request: ApprovalRequest;
  resolve: (decision: ApprovalDecision) => void;
  signal: AbortSignal | undefined;
  onAbort: () => void;
}

const ABORTED: ApprovalDecision = { approved: false, cancelled: true, reason: 'aborted' };
const POLICY_REVOKED: ApprovalDecision = {
  approved: false,
  cancelled: false,
  reason: 'policy_revoked',
};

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

/**
 * The narrowest policy there is: revoked, `observe_only`, no expiry. Its JSON is as short as a
 * policy gets, so it fits wherever a policy was saved before.
 */
export function lockedPolicy(now: number): SessionPolicy {
  return { tier: 'observe_only', grantedAt: now, expiresAt: null, revoked: true };
}

/** The newest lines (`records` is newest first) whose JSON stays within `AUDIT_LOG_MAX_CHARS`. */
function fitAuditLog(records: readonly ToolAuditRecord[]): readonly ToolAuditRecord[] {
  let size = 2;
  for (let i = 0; i < records.length && i < AUDIT_CAP; i++) {
    size += JSON.stringify(records[i]).length + 1;
    // The newest line is always kept; its size is already bounded by the guard.
    if (size > AUDIT_LOG_MAX_CHARS && i > 0) return records.slice(0, i);
  }
  return records.length > AUDIT_CAP ? records.slice(0, AUDIT_CAP) : records;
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
 * Policy is persisted the moment it changes, including the first-launch default, so a reload does
 * not hand out a fresh grant. When storage is full, the save fails closed: what a reload finds is
 * never wider than the policy in force (see `persistPolicy`). `canExecute` reads the clock directly:
 * the 1-second `now` signal is only for what the screen shows, so expiry is exact to the
 * millisecond (D14).
 */
@Service()
export class AccessControlStore {
  private readonly storage = inject(AppStorage);
  private readonly clock = inject(CLOCK);
  private readonly ids = inject(ID_FACTORY);

  private readonly policyState = signal<SessionPolicy>(this.loadPolicy());
  private readonly nowState = signal(this.clock.now());
  private readonly auditState = signal<readonly ToolAuditRecord[]>(
    fitAuditLog(this.storage.read(STORAGE_KEYS.audit, AuditLogSchema, [])),
  );
  private readonly approvalsState = signal<readonly ApprovalRequest[]>([]);
  private readonly pendingApprovals = new Map<string, PendingApproval>();
  private stopTicker: (() => void) | null = null;

  readonly policy = this.policyState.asReadonly();
  /** Epoch ms, refreshed once a second while the policy has an expiry. Display only. */
  readonly now = this.nowState.asReadonly();
  readonly audit = this.auditState.asReadonly();
  /** Requests waiting for the organizer, oldest first. The first one is the one on screen. */
  readonly approvals = this.approvalsState.asReadonly();
  readonly currentApproval = computed(() => this.approvalsState()[0] ?? null);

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
    this.persistPolicy(this.policyState());
    this.syncTicker();
    inject(DestroyRef).onDestroy(() => {
      this.stopTick();
      // Nobody can answer a request once the store is gone; release its caller and abort listener.
      for (const id of [...this.pendingApprovals.keys()]) this.settle(id, ABORTED);
    });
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

  // Approval gate ------------------------------------------------------------------------------

  /**
   * Queues a request and resolves once the organizer decides, the caller aborts, or the policy no
   * longer allows the tool. A signal that is already aborted resolves at once and never queues.
   */
  requestApproval(input: ApprovalRequestInput, signal?: AbortSignal): Promise<ApprovalDecision> {
    if (signal?.aborted) return Promise.resolve(ABORTED);
    // A request the policy already rules out could never be approved, so it never joins the queue.
    if (!this.canExecute(input.minTier)) return Promise.resolve(POLICY_REVOKED);

    const request: ApprovalRequest = {
      ...input,
      id: this.ids.next('approval'),
      createdAt: this.clock.now(),
    };
    return new Promise<ApprovalDecision>((resolve) => {
      const onAbort = (): void => this.settle(request.id, ABORTED);
      this.pendingApprovals.set(request.id, { request, resolve, signal, onAbort });
      this.approvalsState.update((queue) => [...queue, request]);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** Approves a waiting request. An unknown or already settled id does nothing. */
  approve(id: string): void {
    this.settle(id, { approved: true });
  }

  /** Declines a waiting request with an optional note (trimmed, 200 characters at most). */
  decline(id: string, note = ''): void {
    this.settle(id, {
      approved: false,
      cancelled: false,
      reason: 'declined',
      note: note.trim().slice(0, APPROVAL_NOTE_MAX),
    });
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
    this.setAudit([entry, ...this.auditState()]);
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

  /**
   * The saved policy. Only a first launch (nothing saved) gets the default grant: a saved policy
   * that cannot be read or no longer matches the schema loads as locked, so it fails closed.
   */
  private loadPolicy(): SessionPolicy {
    const now = this.clock.now();
    return this.storage.read<SessionPolicy>(
      STORAGE_KEYS.policy,
      SessionPolicySchema,
      {
        tier: 'floor_and_attendees',
        grantedAt: now,
        expiresAt: now + DEFAULT_POLICY_DURATION_MS,
        revoked: false,
      },
      () => {
        console.warn(
          '[VenueGrid] The saved session policy is invalid, so agent access starts revoked.',
        );
        return lockedPolicy(now);
      },
    );
  }

  private setPolicy(policy: SessionPolicy): void {
    this.policyState.set(policy);
    this.persistPolicy(policy);
    this.syncTicker();
    this.settleBlockedApprovals();
  }

  /**
   * Saves the policy, failing closed. When storage is full, the older half of the audit log is given
   * back and the save is tried once more. If it still fails, the locked policy is saved instead, so a
   * reload can never restore a grant that has since been narrowed or revoked.
   */
  private persistPolicy(policy: SessionPolicy): void {
    if (this.storage.write(STORAGE_KEYS.policy, policy)) return;
    const audit = this.auditState();
    if (audit.length > 0) this.setAudit(audit.slice(0, Math.floor(audit.length / 2)));
    if (this.storage.write(STORAGE_KEYS.policy, policy)) return;
    if (this.storage.write(STORAGE_KEYS.policy, lockedPolicy(this.clock.now()))) {
      console.warn('[VenueGrid] Storage is full; agent access will start revoked after a reload.');
    }
  }

  /** Settles a request exactly once: leaves the queue, stops listening for abort, then resolves. */
  private settle(id: string, decision: ApprovalDecision): void {
    const pending = this.pendingApprovals.get(id);
    if (!pending) return;
    this.pendingApprovals.delete(id);
    this.approvalsState.update((queue) => queue.filter((r) => r.id !== id));
    pending.signal?.removeEventListener('abort', pending.onAbort);
    pending.resolve(decision);
  }

  /** Requests whose tier is above what the policy allows right now can no longer be approved. */
  private settleBlockedApprovals(): void {
    for (const { request } of [...this.pendingApprovals.values()]) {
      if (!this.canExecute(request.minTier)) this.settle(request.id, POLICY_REVOKED);
    }
  }

  private setAudit(records: readonly ToolAuditRecord[]): void {
    const kept = fitAuditLog(records);
    this.auditState.set(kept);
    this.storage.write(STORAGE_KEYS.audit, kept);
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
    this.settleBlockedApprovals();
  }
}
