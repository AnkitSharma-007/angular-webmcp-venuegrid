import type { PolicyTier } from '../domain/access-policy';
import type { ToolScopeKind, VgToolName } from '../domain/tool-registry';
import { toolInputSchema, toToolJsonSchema, type StudioView } from './tool-schemas';

/** Marks who is calling a tool (D5). A page script cannot forge a symbol it never created. */
export const VG_INVOCATION_SOURCE = Symbol('venuegrid.v1.invocationSource');

export type ToolApproval = 'none' | 'always' | 'conditional';
export type CatalogScope = Exclude<ToolScopeKind, 'UNKNOWN'>;
export type ToolArgs = Readonly<Record<string, unknown>>;

export interface ToolCatalogEntry {
  name: VgToolName;
  /** Plain-language name for people (Policy Popover, Access Controls). */
  label: string;
  scope: CatalogScope;
  minTier: PolicyTier;
  approval: ToolApproval;
  readOnly: boolean;
  /** Maps to the `consequentialHint` annotation. */
  consequential: boolean;
  /** The view whose route registers the tool; `null` for app-wide tools. */
  view: StudioView | null;
  /** A call that passes validation (used by the Dev Simulator). */
  example: ToolArgs;
  /** A call that fails validation in several ways at once (used by the Dev Simulator). */
  malformedExample: ToolArgs;
}

type CatalogSeed = Omit<ToolCatalogEntry, 'malformedExample'>;

const SEEDS: readonly CatalogSeed[] = [
  {
    name: 'inspect_venue_state',
    label: 'Read the floor plan',
    scope: 'APP',
    minTier: 'observe_only',
    approval: 'none',
    readOnly: true,
    consequential: false,
    view: null,
    example: {},
  },
  {
    name: 'check_layout_rules',
    label: 'Check layout rules',
    scope: 'APP',
    minTier: 'observe_only',
    approval: 'none',
    readOnly: true,
    consequential: false,
    view: null,
    example: { severity: 'error' },
  },
  {
    name: 'switch_studio_view',
    label: 'Switch views',
    scope: 'APP',
    minTier: 'observe_only',
    approval: 'none',
    readOnly: false,
    consequential: false,
    view: null,
    example: { view: 'attendees' },
  },
  {
    name: 'reposition_table',
    label: 'Move tables',
    scope: 'ROUTE',
    minTier: 'floor_and_attendees',
    approval: 'none',
    readOnly: false,
    consequential: false,
    view: 'studio',
    example: { tableId: 'table_5', x: 15.2, y: 7.8 },
  },
  {
    name: 'add_floor_table',
    label: 'Add tables',
    scope: 'ROUTE',
    minTier: 'floor_and_attendees',
    approval: 'none',
    readOnly: false,
    consequential: false,
    view: 'studio',
    example: {
      label: 'T9',
      shape: 'round',
      x: 10,
      y: 10,
      widthMeters: 2.4,
      heightMeters: 2.4,
      capacity: 8,
      isVipZone: false,
    },
  },
  {
    name: 'seat_attendee',
    label: 'Seat attendees',
    scope: 'ROUTE',
    minTier: 'attendees_unlocked',
    approval: 'none',
    readOnly: false,
    consequential: false,
    view: 'studio',
    example: { attendeeId: 'att_03', tableId: 'table_3' },
  },
  {
    name: 'propose_auto_seating',
    label: 'Auto-seat attendees',
    scope: 'ROUTE',
    minTier: 'attendees_unlocked',
    approval: 'always',
    readOnly: false,
    consequential: true,
    view: 'studio',
    example: { groupByDietary: true },
  },
  {
    name: 'reset_venue_layout',
    label: 'Reset the layout',
    scope: 'ROUTE',
    minTier: 'full_supervised',
    approval: 'always',
    readOnly: false,
    consequential: true,
    view: 'studio',
    example: { mode: 'restore_seed_scenario' },
  },
  {
    name: 'edit_focused_table',
    label: 'Edit the focused table',
    scope: 'EPHEMERAL',
    minTier: 'floor_and_attendees',
    approval: 'conditional',
    readOnly: false,
    consequential: true,
    view: 'studio',
    example: { capacity: 10 },
  },
  {
    name: 'query_attendees',
    label: 'Search attendees',
    scope: 'ROUTE',
    minTier: 'observe_only',
    approval: 'none',
    readOnly: true,
    consequential: false,
    view: 'attendees',
    example: { onlyUnassigned: true },
  },
  {
    name: 'define_pairing_rule',
    label: 'Create pairing rules',
    scope: 'ROUTE',
    minTier: 'attendees_unlocked',
    approval: 'none',
    readOnly: false,
    consequential: false,
    view: 'attendees',
    example: {
      type: 'seat_together',
      attendeeIdA: 'att_01',
      attendeeIdB: 'att_02',
      reason: 'Same team',
    },
  },
  {
    name: 'enroll_attendee',
    label: 'Enroll attendees',
    scope: 'SIGNAL_FORM',
    minTier: 'attendees_unlocked',
    approval: 'none',
    readOnly: false,
    consequential: false,
    view: 'attendees',
    example: {
      firstName: 'Priya',
      lastName: 'Nair',
      company: 'Northwind Labs',
      role: 'Product Lead',
      dietaryOption: 'vegetarian',
      isVip: false,
      tags: ['Speaker'],
    },
  },
];

/**
 * The payload an agent could send by mistake: numbers become `"twelve"`, booleans `"yes"`, the first
 * required field is dropped and an unknown `injected` property is added. A tool with no required
 * fields and no example arguments gets `{ injected: true }`.
 */
export function buildMalformedPayload(
  name: VgToolName,
  example: ToolArgs = findSeed(name).example,
): ToolArgs {
  const payload: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(example)) {
    payload[key] =
      typeof value === 'number' ? 'twelve' : typeof value === 'boolean' ? 'yes' : value;
  }
  const required = toToolJsonSchema(toolInputSchema(name), 'input')['required'];
  const [first] = Array.isArray(required) ? (required as string[]) : [];
  if (first !== undefined) delete payload[first];
  payload['injected'] = true;
  return payload;
}

function findSeed(name: VgToolName): CatalogSeed {
  const seed = SEEDS.find((entry) => entry.name === name);
  if (!seed) throw new Error(`Unknown VenueGrid tool "${name}".`);
  return seed;
}

/** The twelve tools in R7.1 order. This is the one place that says what each tool is allowed to do. */
export const TOOL_CATALOG: readonly ToolCatalogEntry[] = SEEDS.map((seed) => ({
  ...seed,
  malformedExample: buildMalformedPayload(seed.name, seed.example),
}));

export function catalogEntry(name: VgToolName): ToolCatalogEntry {
  const entry = TOOL_CATALOG.find((candidate) => candidate.name === name);
  if (!entry) throw new Error(`Unknown VenueGrid tool "${name}".`);
  return entry;
}

/** The WebMCP annotations of a tool, set exactly from the catalog's `readOnly` and `consequential` columns. */
export function toolAnnotations(name: VgToolName): {
  readOnlyHint: boolean;
  consequentialHint: boolean;
} {
  const { readOnly, consequential } = catalogEntry(name);
  return { readOnlyHint: readOnly, consequentialHint: consequential };
}

/** Names of the tools a view registers itself (route tools and its Signal Form). */
export function routeToolsFor(view: StudioView): string[] {
  return TOOL_CATALOG.filter(
    (entry) => entry.view === view && (entry.scope === 'ROUTE' || entry.scope === 'SIGNAL_FORM'),
  ).map((entry) => entry.name);
}
