import * as z from 'zod';
import { DIETARY_OPTIONS } from './attendee';
import { POLICY_TIERS } from './access-policy';
import { CAPACITY, TABLE_SIZE } from './venue';

const meters = z.number();
const id = z.string().min(1);

export const TableNodeSchema = z.strictObject({
  id,
  label: z.string(),
  shape: z.enum(['round', 'rectangular']),
  x: meters,
  y: meters,
  widthMeters: meters.min(TABLE_SIZE.min).max(TABLE_SIZE.max),
  heightMeters: meters.min(TABLE_SIZE.min).max(TABLE_SIZE.max),
  capacity: z.number().int().min(CAPACITY.min).max(CAPACITY.max),
  isVipZone: z.boolean(),
  pinned: z.boolean(),
});

export const FixtureNodeSchema = z.strictObject({
  id,
  kind: z.enum(['stage', 'entrance', 'bar', 'pillar']),
  label: z.string(),
  x: meters,
  y: meters,
  widthMeters: meters.positive(),
  heightMeters: meters.positive(),
});

export const VenueSchema = z.strictObject({
  widthMeters: meters.positive(),
  heightMeters: meters.positive(),
  minWalkwayMeters: meters.min(0),
  entranceClearanceMeters: meters.min(0),
});

export const AttendeeSchema = z.strictObject({
  id,
  firstName: z.string(),
  lastName: z.string(),
  company: z.string(),
  role: z.string(),
  isVip: z.boolean(),
  dietaryOption: z.enum(DIETARY_OPTIONS),
  tags: z.array(z.string()),
  tableId: z.string().nullable(),
  pinned: z.boolean(),
});

export const PairingRuleSchema = z.strictObject({
  id,
  type: z.enum(['seat_together', 'keep_apart']),
  attendeeIds: z.tuple([id, id]),
  reason: z.string(),
});

export const SessionPolicySchema = z.strictObject({
  tier: z.enum(POLICY_TIERS),
  grantedAt: z.number(),
  expiresAt: z.number().nullable(),
  revoked: z.boolean(),
});

export const AuditRecordSchema = z.strictObject({
  id,
  timestamp: z.number(),
  toolName: z.string(),
  source: z.enum(['external_agent', 'dev_simulator', 'signal_form']),
  args: z.record(z.string(), z.unknown()),
  outcome: z.enum([
    'SUCCESS',
    'VALIDATION_ERROR',
    'POLICY_BLOCKED',
    'PENDING_APPROVAL',
    'DECLINED_BY_USER',
    'CANCELLED',
    'RUNTIME_ERROR',
  ]),
  durationMs: z.number(),
  summary: z.string(),
  resultPreview: z.unknown().optional(),
  traceId: z.string().optional(),
  approval: z.enum(['approved', 'declined', 'cancelled']).optional(),
});

/** `venuegrid.v1.audit`: the tool audit log, newest first. */
export const AuditLogSchema = z.array(AuditRecordSchema);

/** `venuegrid.v1.floorPlan`: the venue, its fixtures and the tables. */
export const FloorPlanStateSchema = z.strictObject({
  venue: VenueSchema,
  fixtures: z.array(FixtureNodeSchema),
  tables: z.array(TableNodeSchema),
});

/** `venuegrid.v1.attendees`: the roster and the pairing rules. */
export const AttendeeStateSchema = z.strictObject({
  attendees: z.array(AttendeeSchema),
  rules: z.array(PairingRuleSchema),
});

/** `venuegrid.v1.ui`: canvas display preferences. */
export const UiPrefsSchema = z.strictObject({
  showClearances: z.boolean(),
  showLabels: z.boolean(),
});

/** `venuegrid.v1.theme`: the chosen color theme. */
export const ThemeSchema = z.enum(['light', 'dark']);

/** `venuegrid.v1.onboarding`: when the Getting Started guide was dismissed (absent: show it). */
export const OnboardingSchema = z.object({ dismissedAt: z.number().nullable() });
