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

export type FloorPlanState = z.infer<typeof FloorPlanStateSchema>;
export type AttendeeState = z.infer<typeof AttendeeStateSchema>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The entries of `list` that pass `item` on their own, or `null` when `list` is not an array. */
function validItems<T>(list: unknown, item: z.ZodType<T>): T[] | null {
  if (!Array.isArray(list)) return null;
  return list.flatMap((entry) => {
    const result = item.safeParse(entry);
    return result.success ? [result.data] : [];
  });
}

/**
 * What can be kept of a stored floor plan that fails its schema: the venue, and every fixture and
 * table that is valid on its own. `null` (use the seed) when the venue or a list is unusable, or
 * when none of the stored tables is valid.
 */
export function salvageFloorPlan(stored: unknown): FloorPlanState | null {
  if (!isRecord(stored)) return null;
  const venue = VenueSchema.safeParse(stored['venue']);
  const fixtures = validItems(stored['fixtures'], FixtureNodeSchema);
  const tables = validItems(stored['tables'], TableNodeSchema);
  if (!venue.success || fixtures === null || tables === null) return null;
  if (tables.length === 0 && (stored['tables'] as unknown[]).length > 0) return null;
  return { venue: venue.data, fixtures, tables };
}

/**
 * What can be kept of a stored roster that fails its schema: every attendee that is valid on its
 * own, and every valid rule whose two attendees were kept. `null` (use the seed) when a list is
 * unusable, or when none of the stored attendees is valid.
 */
export function salvageAttendeeState(stored: unknown): AttendeeState | null {
  if (!isRecord(stored)) return null;
  const attendees = validItems(stored['attendees'], AttendeeSchema);
  const rules = validItems(stored['rules'], PairingRuleSchema);
  if (attendees === null || rules === null) return null;
  if (attendees.length === 0 && (stored['attendees'] as unknown[]).length > 0) return null;
  const kept = new Set(attendees.map((a) => a.id));
  return {
    attendees,
    rules: rules.filter((rule) => rule.attendeeIds.every((id) => kept.has(id))),
  };
}

/** `venuegrid.v1.ui`: canvas display preferences. */
export const UiPrefsSchema = z.strictObject({
  showClearances: z.boolean(),
  showLabels: z.boolean(),
});

/** `venuegrid.v1.theme`: the chosen color theme. */
export const ThemeSchema = z.enum(['light', 'dark']);

/** `venuegrid.v1.onboarding`: when the Getting Started guide was dismissed (absent: show it). */
export const OnboardingSchema = z.object({ dismissedAt: z.number().nullable() });
