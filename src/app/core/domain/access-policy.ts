export const POLICY_TIERS = [
  'observe_only',
  'attendees_unlocked',
  'floor_and_attendees',
  'full_supervised',
] as const;

export type PolicyTier = (typeof POLICY_TIERS)[number];

export const TIER_RANK: Readonly<Record<PolicyTier, number>> = {
  observe_only: 0,
  attendees_unlocked: 1,
  floor_and_attendees: 2,
  full_supervised: 3,
};

export const TIER_LABEL: Readonly<Record<PolicyTier, string>> = {
  observe_only: 'Observe Only',
  attendees_unlocked: 'Attendees Unlocked',
  floor_and_attendees: 'Floor & Attendees',
  full_supervised: 'Full Supervised',
};

export interface SessionPolicy {
  tier: PolicyTier;
  /** Epoch ms. */
  grantedAt: number;
  /** Epoch ms, or null for no automatic expiry. */
  expiresAt: number | null;
  revoked: boolean;
}

export interface ApprovalRequest {
  id: string;
  toolName: string;
  traceId: string;
  minTier: PolicyTier;
  headline: string;
  items: Array<{ label: string; detail?: string }>;
  consequence: string;
  createdAt: number;
}

export type ApprovalDecision =
  | { approved: true }
  | { approved: false; cancelled: false; reason: 'declined'; note: string }
  | { approved: false; cancelled: true; reason: 'aborted' }
  | { approved: false; cancelled: false; reason: 'policy_revoked' };

export type AuditOutcome =
  | 'SUCCESS'
  | 'VALIDATION_ERROR'
  | 'POLICY_BLOCKED'
  | 'PENDING_APPROVAL'
  | 'DECLINED_BY_USER'
  | 'CANCELLED'
  | 'RUNTIME_ERROR';

export type InvocationSource = 'external_agent' | 'dev_simulator' | 'signal_form';

export type Actor = 'human' | 'agent' | 'simulator';

export interface ToolAuditRecord {
  id: string;
  timestamp: number;
  toolName: string;
  source: InvocationSource;
  args: Record<string, unknown>;
  outcome: AuditOutcome;
  durationMs: number;
  summary: string;
  resultPreview?: unknown;
  traceId?: string;
  approval?: 'approved' | 'declined' | 'cancelled';
}
