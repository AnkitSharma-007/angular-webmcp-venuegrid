import * as z from 'zod';
import { POLICY_TIERS } from '../domain/access-policy';
import { DIETARY_OPTIONS } from '../domain/attendee';
import { isRecord } from '../domain/format';
import type { VgToolName } from '../domain/tool-registry';
import { CAPACITY, TABLE_SIZE } from '../domain/venue';
import { EPS } from '../engine/geometry';

/**
 * Zod 4 is the single source of truth for every tool contract (D8). Input schemas are strict
 * objects and are never loosened: no `z.coerce`, `.passthrough()`, `.loose()` or `.catchall()`.
 * `z.number()` already rejects `Infinity` and `NaN` in Zod 4, so the deprecated `.finite()` is not used.
 */

export const STUDIO_VIEWS = ['studio', 'attendees', 'controls'] as const;
export type StudioView = (typeof STUDIO_VIEWS)[number];

/**
 * Budgets from Chrome's WebMCP guidance (R1.5). Names and descriptions are checked when a tool is
 * defined; `outputMax` (characters of JSON) is enforced by ToolGuard on every result.
 */
export const TOOL_BUDGETS = {
  nameMax: 30,
  descriptionMax: 500,
  parameterNameMax: 30,
  parameterDescriptionMax: 150,
  outputMax: 1_500,
} as const;

export const MAX_FIELD_ERRORS = 8;
export const MAX_REJECTION_MESSAGE = 300;
export const MAX_RETRY_HINT = 160;

const id = (
  what: string,
  source: 'inspect_venue_state' | 'query_attendees' = 'inspect_venue_state',
) => z.string().min(1).max(40).describe(`${what} id, e.g. from ${source}.`);

const meters = (axis: 'x' | 'y') =>
  z
    .number()
    .describe(
      axis === 'x'
        ? 'Center x in meters, measured east from the west wall.'
        : 'Center y in meters, measured south from the north wall.',
    );

const tableLabel = z.string().trim().min(1).max(40);
const seatCount = z.number().int().min(CAPACITY.min).max(CAPACITY.max);

// Inputs -----------------------------------------------------------------------------------------

export const InspectVenueStateInput = z.strictObject({});

export const CheckLayoutRulesInput = z.strictObject({
  severity: z
    .enum(['all', 'error', 'warning'])
    .optional()
    .describe('Filter issues by severity. Defaults to all.'),
});

export const SwitchStudioViewInput = z.strictObject({
  view: z.enum(STUDIO_VIEWS).describe('Target view to open.'),
});

export const RepositionTableInput = z.strictObject({
  tableId: id('Table'),
  x: meters('x'),
  y: meters('y'),
});

export const AddFloorTableInput = z
  .strictObject({
    label: tableLabel.describe('Short table label shown on the floor, e.g. T9.'),
    shape: z
      .enum(['round', 'rectangular'])
      .describe('Table shape. Round tables use equal widthMeters and heightMeters.'),
    x: meters('x'),
    y: meters('y'),
    widthMeters: z
      .number()
      .min(TABLE_SIZE.min)
      .max(TABLE_SIZE.max)
      .describe('Width in meters (the diameter if round), 1.2 to 4.0.'),
    heightMeters: z
      .number()
      .min(TABLE_SIZE.min)
      .max(TABLE_SIZE.max)
      .describe('Depth in meters (equal to widthMeters if round), 1.2 to 4.0.'),
    capacity: seatCount.describe('Number of seats, a whole number from 2 to 16.'),
    isVipZone: z.boolean().describe('True to mark the table as a VIP zone.'),
  })
  .superRefine((value, ctx) => {
    if (value.shape === 'round' && Math.abs(value.widthMeters - value.heightMeters) > EPS) {
      ctx.addIssue({
        code: 'custom',
        path: ['heightMeters'],
        message: 'Round tables need heightMeters equal to widthMeters (the diameter).',
      });
    }
  });

export const SeatAttendeeInput = z.strictObject({
  attendeeId: id('Attendee', 'query_attendees'),
  tableId: z.string().max(40).describe('Target table id, or "" to unassign.'),
});

export const ProposeAutoSeatingInput = z.strictObject({
  groupByDietary: z.boolean().describe('Prefer tables already hosting the same dietary option.'),
});

export const ResetVenueLayoutInput = z.strictObject({
  mode: z
    .enum(['restore_seed_scenario', 'clear_unpinned_tables'])
    .describe(
      'restore_seed_scenario resets to the Summit Gala 2026 seed; clear_unpinned_tables removes every unpinned table.',
    ),
});

export const EditFocusedTableInput = z
  .strictObject({
    label: tableLabel.optional().describe('New table label.'),
    capacity: seatCount.optional().describe('New seat count, a whole number from 2 to 16.'),
    isVipZone: z.boolean().optional().describe('Set the VIP zone flag.'),
    remove: z.boolean().optional().describe('True to remove the table after organizer approval.'),
  })
  .superRefine((value, ctx) => {
    const edits = (['label', 'capacity', 'isVipZone'] as const).filter(
      (key) => value[key] !== undefined,
    );
    if (edits.length === 0 && value.remove !== true) {
      ctx.addIssue({
        code: 'custom',
        path: [],
        message: 'Provide label, capacity, isVipZone, or remove: true.',
      });
    }
    if (value.remove === true && edits.length > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['remove'],
        message: 'remove cannot be combined with other edits.',
      });
    }
  });

export const QueryAttendeesInput = z.strictObject({
  search: z
    .string()
    .max(60)
    .optional()
    .describe('Case-insensitive text matched against name, company and role.'),
  onlyUnassigned: z.boolean().optional().describe('True to return only attendees without a table.'),
  onlyVip: z.boolean().optional().describe('True to return only VIP attendees.'),
});

/** `knownIds` is read at validation time, so the schema always sees the current roster. */
export const DefinePairingRuleInput = (knownIds: () => ReadonlySet<string>) =>
  z
    .strictObject({
      type: z
        .enum(['seat_together', 'keep_apart'])
        .describe(
          'seat_together keeps both at one table; keep_apart seats them at different tables.',
        ),
      attendeeIdA: id('First attendee', 'query_attendees'),
      attendeeIdB: id('Second attendee', 'query_attendees'),
      reason: z
        .string()
        .trim()
        .min(3)
        .max(80)
        .describe('Short reason shown to the organizer, 3 to 80 characters.'),
    })
    .superRefine((value, ctx) => {
      if (value.attendeeIdA === value.attendeeIdB) {
        ctx.addIssue({
          code: 'custom',
          path: ['attendeeIdB'],
          message: 'attendeeIdB must differ from attendeeIdA.',
        });
      }
      for (const key of ['attendeeIdA', 'attendeeIdB'] as const) {
        if (!knownIds().has(value[key])) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: `Unknown attendee id "${value[key]}". Use query_attendees to list valid ids.`,
          });
        }
      }
    });

export const EnrollAttendeePayload = z.strictObject({
  firstName: z.string().trim().min(2).max(40).describe('Given name, 2 to 40 characters.'),
  lastName: z.string().trim().min(1).max(40).describe('Family name.'),
  company: z.string().trim().min(1).max(60).describe('Company or organization.'),
  role: z.string().trim().min(1).max(40).describe('Job title or role.'),
  dietaryOption: z.enum(DIETARY_OPTIONS).describe('Dietary option for catering.'),
  isVip: z.boolean().describe('True for VIP guests, who are seated in VIP zones.'),
  tags: z
    .array(z.string().trim().min(1).max(24))
    .min(1)
    .max(8)
    .describe('One to eight short labels such as Speaker or Sponsor.'),
});

/** Every tool's input schema. Only `define_pairing_rule` needs the roster, through `knownAttendeeIds`. */
export function toolInputSchema(
  name: VgToolName,
  knownAttendeeIds: () => ReadonlySet<string> = () => new Set<string>(),
): z.ZodType {
  switch (name) {
    case 'inspect_venue_state':
      return InspectVenueStateInput;
    case 'check_layout_rules':
      return CheckLayoutRulesInput;
    case 'switch_studio_view':
      return SwitchStudioViewInput;
    case 'reposition_table':
      return RepositionTableInput;
    case 'add_floor_table':
      return AddFloorTableInput;
    case 'seat_attendee':
      return SeatAttendeeInput;
    case 'propose_auto_seating':
      return ProposeAutoSeatingInput;
    case 'reset_venue_layout':
      return ResetVenueLayoutInput;
    case 'edit_focused_table':
      return EditFocusedTableInput;
    case 'query_attendees':
      return QueryAttendeesInput;
    case 'define_pairing_rule':
      return DefinePairingRuleInput(knownAttendeeIds);
    case 'enroll_attendee':
      return EnrollAttendeePayload;
  }
}

/** Tool names that have a published output schema (everything except the Signal Form tool). */
export type GuardedToolName = Exclude<VgToolName, 'enroll_attendee'>;

// Outputs ----------------------------------------------------------------------------------------

const TableSummary = z.strictObject({
  id: z.string(),
  label: z.string(),
  x: z.number(),
  y: z.number(),
  widthMeters: z.number(),
  heightMeters: z.number(),
  capacity: z.number(),
  occupied: z.number(),
  isVipZone: z.boolean(),
  pinned: z.boolean(),
});

const IssueSummary = z.strictObject({
  code: z.string(),
  severity: z.enum(['error', 'warning']),
  entityIds: z.array(z.string()),
  message: z.string(),
  suggestedFix: z.string(),
});

const AttendeeSummary = z.strictObject({
  id: z.string(),
  fullName: z.string(),
  company: z.string(),
  isVip: z.boolean(),
  dietaryOption: z.enum(DIETARY_OPTIONS),
  tableId: z.string().nullable(),
  pinned: z.boolean(),
});

export const InspectVenueStateOutput = z.strictObject({
  currentView: z.enum([...STUDIO_VIEWS, 'unknown']),
  policy: z.strictObject({
    tier: z.enum(POLICY_TIERS),
    isActive: z.boolean(),
    remainingSeconds: z.number().nullable(),
  }),
  venue: z.strictObject({
    widthMeters: z.number(),
    heightMeters: z.number(),
    minWalkwayMeters: z.number(),
  }),
  tables: z.array(TableSummary),
  unassignedCount: z.number(),
  issueCount: z.number(),
  omittedTableCount: z.number().optional(),
});

export const CheckLayoutRulesOutput = z.strictObject({
  isClear: z.boolean(),
  issueCount: z.number(),
  summary: z.string(),
  issues: z.array(IssueSummary),
});

export const SwitchStudioViewOutput = z.strictObject({
  activeView: z.enum(STUDIO_VIEWS),
  availableRouteTools: z.array(z.string()),
});

export const RepositionTableOutput = z.strictObject({
  success: z.boolean(),
  message: z.string(),
  table: z.strictObject({ id: z.string(), x: z.number(), y: z.number() }).nullable(),
  remainingIssues: z.number(),
});

export const AddFloorTableOutput = z.strictObject({
  success: z.boolean(),
  createdTableId: z.string().nullable(),
  message: z.string(),
  spatialWarnings: z.array(z.string()),
});

export const SeatAttendeeOutput = z.strictObject({
  success: z.boolean(),
  message: z.string(),
  triggeredIssues: z.array(z.string()),
});

export const ProposeAutoSeatingOutput = z.strictObject({
  status: z.enum(['noop', 'approved', 'declined', 'cancelled']),
  appliedCount: z.number(),
  summary: z.string(),
});

export const ResetVenueLayoutOutput = z.strictObject({
  status: z.enum(['approved', 'declined', 'cancelled']),
  message: z.string(),
});

export const EditFocusedTableOutput = z.strictObject({
  success: z.boolean(),
  tableId: z.string(),
  status: z.enum(['updated', 'removed', 'declined', 'blocked', 'cancelled']),
  message: z.string(),
});

export const QueryAttendeesOutput = z.strictObject({
  totalCount: z.number(),
  returnedCount: z.number(),
  attendees: z.array(AttendeeSummary),
});

export const DefinePairingRuleOutput = z.strictObject({
  success: z.boolean(),
  ruleId: z.string().nullable(),
  immediateConflict: z.string().nullable(),
  message: z.string(),
});

export const TOOL_OUTPUT_SCHEMAS: Readonly<Record<GuardedToolName, z.ZodType>> = {
  inspect_venue_state: InspectVenueStateOutput,
  check_layout_rules: CheckLayoutRulesOutput,
  switch_studio_view: SwitchStudioViewOutput,
  reposition_table: RepositionTableOutput,
  add_floor_table: AddFloorTableOutput,
  seat_attendee: SeatAttendeeOutput,
  propose_auto_seating: ProposeAutoSeatingOutput,
  reset_venue_layout: ResetVenueLayoutOutput,
  edit_focused_table: EditFocusedTableOutput,
  query_attendees: QueryAttendeesOutput,
  define_pairing_rule: DefinePairingRuleOutput,
};

/** D7: what a guarded tool returns when the guard itself stops a call. */
export const GuardRejectionSchema = z.strictObject({
  ok: z.literal(false),
  outcome: z.enum(['POLICY_BLOCKED', 'VALIDATION_ERROR', 'RUNTIME_ERROR']),
  message: z.string().max(MAX_REJECTION_MESSAGE),
  fieldErrors: z.array(z.string()).max(MAX_FIELD_ERRORS),
  requiredTier: z.enum(POLICY_TIERS).nullable(),
  retryHint: z.string().max(MAX_RETRY_HINT),
});

export type GuardRejection = z.infer<typeof GuardRejectionSchema>;

// JSON Schema ------------------------------------------------------------------------------------

type JsonObject = Record<string, unknown>;

/** Gives every object schema an explicit `required` list (an empty one when nothing is required). */
function ensureRequired(node: unknown): void {
  if (Array.isArray(node)) {
    node.forEach(ensureRequired);
    return;
  }
  if (!isRecord(node)) return;
  if (node['type'] === 'object' && !Array.isArray(node['required'])) node['required'] = [];
  Object.values(node).forEach(ensureRequired);
}

/** Draft 2020-12 JSON Schema for a tool contract, without `$schema` and with `required` always present. */
export function toToolJsonSchema(schema: z.ZodType, io: 'input' | 'output'): JsonObject {
  const generated: JsonObject = { ...z.toJSONSchema(schema, { target: 'draft-2020-12', io }) };
  delete generated['$schema'];
  ensureRequired(generated);
  return generated;
}

/** The output schema a guarded tool publishes: its own result, or the guard's rejection envelope. */
export function publishedOutputSchemaFor(output: z.ZodType): JsonObject {
  return {
    anyOf: [toToolJsonSchema(output, 'output'), toToolJsonSchema(GuardRejectionSchema, 'output')],
  };
}

/** The strictness probe (D8): a strict input schema reports `unrecognized_keys` for a stray property. */
export function isStrictInputSchema(schema: z.ZodType): boolean {
  const probe = schema.safeParse({ __vg_probe__: 1 });
  return !probe.success && probe.error.issues.some((issue) => issue.code === 'unrecognized_keys');
}

// Error formatting -------------------------------------------------------------------------------

export interface FormattedIssues {
  /** `Input rejected by VenueGrid validation (2 problems).` */
  message: string;
  /** At most 8 lines of the form `path: problem`. */
  fieldErrors: string[];
  retryHint: string;
}

type PathSegment = string | number | symbol;

const pathText = (path: readonly PathSegment[]): string => {
  if (path.length === 0) return '(root)';
  return path.reduce<string>((text, segment) => {
    if (typeof segment === 'number') return `${text}[${segment}]`;
    const name = String(segment);
    return text === '' ? name : `${text}.${name}`;
  }, '');
};

function describeReceived(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function valueAt(input: unknown, path: readonly PathSegment[]): unknown {
  let current: unknown = input;
  for (const segment of path) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<PathSegment, unknown>)[segment];
  }
  return current;
}

/** The JSON Schema node a path points at, or `undefined` when the path leaves the schema. */
function schemaNodeAt(root: JsonObject, path: readonly PathSegment[]): JsonObject | undefined {
  let node: unknown = root;
  for (const segment of path) {
    if (!isRecord(node)) return undefined;
    node =
      typeof segment === 'number'
        ? node['items']
        : (node['properties'] as JsonObject | undefined)?.[String(segment)];
  }
  return isRecord(node) ? node : undefined;
}

function boundsAt(
  root: JsonObject,
  path: readonly PathSegment[],
): { min: number | undefined; max: number | undefined } {
  const node = schemaNodeAt(root, path);
  const pick = (...keys: string[]): number | undefined => {
    for (const key of keys) {
      const value = node?.[key];
      if (typeof value === 'number') return value;
    }
    return undefined;
  };
  return {
    min: pick('minimum', 'minLength', 'minItems'),
    max: pick('maximum', 'maxLength', 'maxItems'),
  };
}

function formatIssue(
  issue: z.core.$ZodIssue,
  input: unknown,
  jsonSchema: JsonObject,
  allowed: readonly string[],
): string[] {
  const prefix = pathText(issue.path);
  switch (issue.code) {
    case 'unrecognized_keys':
      return issue.keys.map((key) => {
        const full = pathText([...issue.path, key]);
        return `${full}: unknown property; allowed properties are ${allowed.join(', ')}.`;
      });
    case 'invalid_type': {
      const received = describeReceived(valueAt(input, issue.path));
      return [`${prefix}: expected ${issue.expected}, received ${received}.`];
    }
    case 'too_small':
    case 'too_big': {
      const { min, max } = boundsAt(jsonSchema, issue.path);
      const low = min ?? (issue.code === 'too_small' ? Number(issue.minimum) : undefined);
      const high = max ?? (issue.code === 'too_big' ? Number(issue.maximum) : undefined);
      if (low !== undefined && high !== undefined)
        return [`${prefix}: must be between ${low} and ${high}.`];
      if (low !== undefined) return [`${prefix}: must be at least ${low}.`];
      return [`${prefix}: must be at most ${high}.`];
    }
    default:
      return [`${prefix}: ${issue.message}`];
  }
}

/**
 * Turns a Zod error into guidance an agent can act on. `input` is the raw payload (to name the type
 * that was received) and `schema` supplies the allowed property names and numeric ranges.
 */
export function formatZodIssues(
  error: z.ZodError,
  input: unknown,
  schema: z.ZodType,
  toolName: string,
): FormattedIssues {
  const jsonSchema = toToolJsonSchema(schema, 'input');
  const allowed = Object.keys(isRecord(jsonSchema['properties']) ? jsonSchema['properties'] : {});
  const all = error.issues.flatMap((issue) => formatIssue(issue, input, jsonSchema, allowed));
  const count = all.length;
  return {
    message: `Input rejected by VenueGrid validation (${count} problem${count === 1 ? '' : 's'}).`,
    fieldErrors: all.slice(0, MAX_FIELD_ERRORS),
    retryHint: `Fix the listed fields and call ${toolName} again with only the documented properties.`,
  };
}
