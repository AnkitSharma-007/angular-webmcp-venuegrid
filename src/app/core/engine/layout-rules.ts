import { fullName, type Attendee, type PairingRule } from '../domain/attendee';
import { plural } from '../domain/format';
import type {
  FixtureNode,
  Point2D,
  QuickFix,
  RuleViolation,
  RuleViolationCode,
  TableNode,
  TableShape,
  VenueDimensions,
} from '../domain/venue';
import {
  EPS,
  bounds,
  ceilTo,
  fixtureShape,
  fmtM,
  fmtVenue,
  legalCenterRange,
  round2,
  signedGap,
  suggestSeparation,
  tableShape,
  type Separation,
} from './geometry';

export interface LayoutInput {
  venue: VenueDimensions;
  fixtures: readonly FixtureNode[];
  tables: readonly TableNode[];
  attendees: readonly Attendee[];
  rules: readonly PairingRule[];
}

/** What the spatial rules (bounds, table pairs, fixtures) read. Seating never changes them. */
export type SpatialInput = Pick<LayoutInput, 'venue' | 'fixtures' | 'tables'>;

export function violationId(code: RuleViolationCode, entityIds: readonly string[]): string {
  return `${code}:${entityIds.join('+')}`;
}

/** One-line summary shared by `check_layout_rules` and the HUD tooltip. */
export function summarizeIssues(violations: readonly RuleViolation[]): string {
  if (violations.length === 0) return 'Layout clear: 0 issues.';
  const errors = violations.filter((v) => v.severity === 'error').length;
  const warnings = violations.length - errors;
  return (
    `${plural(violations.length, 'issue')} ` +
    `(${plural(errors, 'error')}, ${plural(warnings, 'warning')}). ` +
    'Apply each suggestedFix, then call check_layout_rules again.'
  );
}

/** Plain-language card titles used by the UI (the raw code stays visible as a small chip). */
export const ISSUE_TITLES: Readonly<Record<RuleViolationCode, string>> = {
  OUT_OF_BOUNDS: 'Outside the room',
  TABLE_OVERLAP: 'Tables overlap',
  INSUFFICIENT_WALKWAY: 'Walkway too narrow',
  FIXTURE_COLLISION: 'Blocks a fixture',
  OVER_CAPACITY: 'Too many guests',
  VIP_OUTSIDE_VIP_ZONE: 'VIP outside VIP zone',
  SEAT_TOGETHER_BROKEN: 'Pair split up',
  KEEP_APART_BROKEN: 'Pair seated together',
};

/** Pure and deterministic. Output order is semantic; see the numbered sections below. */
export function evaluateLayoutRules(input: LayoutInput): RuleViolation[] {
  return [...evaluateSpatialRules(input), ...evaluateSeatingRules(input)];
}

/** Rules 1-3, which depend only on where things stand. */
export function evaluateSpatialRules(input: SpatialInput): RuleViolation[] {
  return [...outOfBounds(input), ...tablePairs(input), ...fixtureCollisions(input)];
}

/** Rules 4-6, which depend on who sits where. */
export function evaluateSeatingRules(input: SeatingInput): RuleViolation[] {
  return [...overCapacity(input), ...pairingViolations(input), ...vipOutsideZone(input)];
}

function violation(
  code: RuleViolationCode,
  entityIds: string[],
  message: string,
  suggestedFix: string,
  quickFix?: QuickFix,
  severity: RuleViolation['severity'] = 'error',
): RuleViolation {
  const result: RuleViolation = {
    id: violationId(code, entityIds),
    code,
    severity,
    entityIds,
    message,
    suggestedFix,
  };
  if (quickFix) result.quickFix = quickFix;
  return result;
}

const clampTo = (v: number, lo: number, hi: number): number =>
  round2(Math.min(Math.max(v, lo), hi));

/** A `move_table` quick fix: the suggested axis gets the value, the other axis keeps its place. */
function moveFix(
  table: TableNode,
  separation: Separation | null,
  venue: VenueDimensions,
): QuickFix | undefined {
  if (!separation) return undefined;
  const range = legalCenterRange(table, venue);
  return {
    kind: 'move_table',
    tableId: table.id,
    x: separation.axis === 'x' ? separation.value : clampTo(table.x, range.minX, range.maxX),
    y: separation.axis === 'y' ? separation.value : clampTo(table.y, range.minY, range.maxY),
  };
}

// Seating helpers -----------------------------------------------------------------------

export type Occupancy = ReadonlyMap<string, number>;

/** Seated head count per table id (every table is present, empty ones as 0). */
export function occupancyMap(
  tables: readonly TableNode[],
  attendees: readonly Attendee[],
): Map<string, number> {
  const counts = new Map<string, number>(tables.map((t) => [t.id, 0]));
  for (const a of attendees) {
    if (a.tableId !== null && counts.has(a.tableId)) {
      counts.set(a.tableId, (counts.get(a.tableId) ?? 0) + 1);
    }
  }
  return counts;
}

export function openSeats(table: Pick<TableNode, 'id' | 'capacity'>, occupancy: Occupancy): number {
  return Math.max(0, table.capacity - (occupancy.get(table.id) ?? 0));
}

type SeatingInput = Pick<LayoutInput, 'tables' | 'attendees' | 'rules'>;

function openUnpinnedTables(
  tables: readonly TableNode[],
  occupancy: Occupancy,
  excludeIds: readonly string[],
): { table: TableNode; open: number }[] {
  return tables
    .filter((t) => !t.pinned && !excludeIds.includes(t.id))
    .map((table) => ({ table, open: openSeats(table, occupancy) }))
    .filter((entry) => entry.open > 0);
}

const formatSeatList = (entries: readonly { table: TableNode; open: number }[]): string =>
  entries.map((e) => `${e.table.id} [${e.open}]`).join(', ');

/** Unpinned tables other than `excludeId` with open seats, e.g. `table_2 [2], table_3 [3]`. */
export function openSeatList(input: SeatingInput, excludeId: string | null): string {
  const occupancy = occupancyMap(input.tables, input.attendees);
  return formatSeatList(openUnpinnedTables(input.tables, occupancy, excludeId ? [excludeId] : []));
}

/** The best unpinned table with an open seat for `attendee`, or null when none qualifies. */
export function bestTargetTable(
  attendee: Attendee,
  input: SeatingInput,
  excludeIds: readonly string[],
): TableNode | null {
  const occupancy = occupancyMap(input.tables, input.attendees);
  const partnerIds = new Set(
    input.rules
      .filter((r) => r.type === 'keep_apart' && r.attendeeIds.includes(attendee.id))
      .flatMap((r) => r.attendeeIds)
      .filter((id) => id !== attendee.id),
  );
  const blockedTables = new Set(
    input.attendees.filter((a) => partnerIds.has(a.id) && a.tableId !== null).map((a) => a.tableId),
  );

  let candidates = openUnpinnedTables(input.tables, occupancy, excludeIds).filter(
    (entry) => !blockedTables.has(entry.table.id),
  );
  if (attendee.isVip) {
    const vip = candidates.filter((entry) => entry.table.isVipZone);
    if (vip.length > 0) candidates = vip;
  } else {
    const regular = candidates.filter((entry) => !entry.table.isVipZone);
    if (regular.length > 0) candidates = regular;
  }
  // Array.prototype.sort is stable, so equal open-seat counts keep array order.
  const sorted = [...candidates].sort((a, b) => b.open - a.open);
  return sorted[0]?.table ?? null;
}

export type PairingStatus = 'satisfied' | 'conflict' | 'pending';

/** `pending` while either member is missing or unassigned. */
export function evaluatePairingRule(
  rule: PairingRule,
  attendees: readonly Attendee[],
): PairingStatus {
  const [first, second] = rule.attendeeIds.map((id) => attendees.find((a) => a.id === id));
  if (!first || !second || first.tableId === null || second.tableId === null) return 'pending';
  const sameTable = first.tableId === second.tableId;
  if (rule.type === 'keep_apart') return sameTable ? 'conflict' : 'satisfied';
  return sameTable ? 'satisfied' : 'conflict';
}

// 1. OUT_OF_BOUNDS ----------------------------------------------------------------------

interface WallBreach {
  wall: 'west' | 'east' | 'north' | 'south';
  over: number;
  dimension: 'width' | 'depth';
  venueSize: number;
  edge: 'left' | 'right' | 'top' | 'bottom';
  edgePos: number;
  axis: 'x' | 'y';
  limit: number;
  direction: 'less' | 'more';
}

function wallBreaches(table: TableNode, venue: VenueDimensions): WallBreach[] {
  const b = bounds(tableShape(table));
  const range = legalCenterRange(table, venue);
  const breaches: WallBreach[] = [];
  if (b.left < -EPS) {
    breaches.push({
      wall: 'west',
      over: -b.left,
      dimension: 'width',
      venueSize: venue.widthMeters,
      edge: 'left',
      edgePos: b.left,
      axis: 'x',
      limit: range.minX,
      direction: 'more',
    });
  }
  if (b.right > venue.widthMeters + EPS) {
    breaches.push({
      wall: 'east',
      over: b.right - venue.widthMeters,
      dimension: 'width',
      venueSize: venue.widthMeters,
      edge: 'right',
      edgePos: b.right,
      axis: 'x',
      limit: range.maxX,
      direction: 'less',
    });
  }
  if (b.top < -EPS) {
    breaches.push({
      wall: 'north',
      over: -b.top,
      dimension: 'depth',
      venueSize: venue.heightMeters,
      edge: 'top',
      edgePos: b.top,
      axis: 'y',
      limit: range.minY,
      direction: 'more',
    });
  }
  if (b.bottom > venue.heightMeters + EPS) {
    breaches.push({
      wall: 'south',
      over: b.bottom - venue.heightMeters,
      dimension: 'depth',
      venueSize: venue.heightMeters,
      edge: 'bottom',
      edgePos: b.bottom,
      axis: 'y',
      limit: range.maxY,
      direction: 'less',
    });
  }
  return breaches;
}

function outOfBounds({ tables, venue }: SpatialInput): RuleViolation[] {
  const result: RuleViolation[] = [];
  for (const table of tables) {
    const breaches = wallBreaches(table, venue);
    if (breaches.length === 0) continue;
    const [first, ...rest] = breaches;
    let message =
      `Table "${table.id}" extends ${fmtM(first.over)} past the ${first.wall} wall ` +
      `(venue ${first.dimension} ${fmtVenue(first.venueSize)}, ${first.edge} edge at ${fmtM(first.edgePos)}).`;
    for (const extra of rest) {
      message += ` It also extends past the ${extra.wall} wall by ${fmtM(extra.over)}.`;
    }
    let suggestedFix: string;
    if (rest.length === 0) {
      suggestedFix = `Set ${first.axis} to ${fmtM(first.limit)} or ${first.direction}.`;
    } else {
      const r = legalCenterRange(table, venue);
      suggestedFix = `Set x within ${fmtM(r.minX)}..${fmtM(r.maxX)} and y within ${fmtM(r.minY)}..${fmtM(r.maxY)}.`;
    }
    const range = legalCenterRange(table, venue);
    const quickFix: QuickFix | undefined = table.pinned
      ? undefined
      : {
          kind: 'move_table',
          tableId: table.id,
          x: clampTo(table.x, range.minX, range.maxX),
          y: clampTo(table.y, range.minY, range.maxY),
        };
    result.push(violation('OUT_OF_BOUNDS', [table.id], message, suggestedFix, quickFix));
  }
  return result;
}

// 2. TABLE_OVERLAP / INSUFFICIENT_WALKWAY ----------------------------------------------

/** "e.g., x >= 15.20m"; empty when the search found no candidate. */
function example(separation: Separation | null): string {
  return separation ? ` (e.g., ${separation.axis} ${separation.op} ${fmtM(separation.value)})` : '';
}

function tablePairs({ tables, venue }: SpatialInput): RuleViolation[] {
  const result: RuleViolation[] = [];
  const min = venue.minWalkwayMeters;
  for (let i = 0; i < tables.length; i++) {
    for (let j = i + 1; j < tables.length; j++) {
      const a = tables[i];
      const b = tables[j];
      const gap = signedGap(tableShape(a), tableShape(b));
      const overlap = gap < -EPS;
      if (!overlap && !(gap < min - EPS)) continue;

      // Exactly one unpinned -> that one; both unpinned -> the later one; both pinned -> none.
      const mover = a.pinned && b.pinned ? null : !a.pinned && !b.pinned ? b : a.pinned ? b : a;
      const other = mover === null ? b : mover === a ? b : a;
      const first = mover ?? a;

      const message = overlap
        ? `Tables overlap: "${first.id}" intrudes ${fmtM(Math.abs(gap))} into "${other.id}" ` +
          `(minimum clearance is ${fmtM(min)}).`
        : `Walkway too narrow: "${first.id}" is ${fmtM(gap)} from "${other.id}" ` +
          `(minimum clearance is ${fmtM(min)}).`;

      let suggestedFix: string;
      let quickFix: QuickFix | undefined;
      if (mover === null) {
        suggestedFix =
          'Both tables are pinned; ask the organizer to unpin one in the table inspector.';
      } else {
        const deficit = ceilTo(min - gap, 0.01);
        const sep = suggestSeparation(tableShape(mover), tableShape(other), min, venue);
        suggestedFix = `Move unpinned "${mover.id}" at least ${fmtM(deficit)} farther away${example(sep)}.`;
        quickFix = moveFix(mover, sep, venue);
      }
      const code = overlap ? 'TABLE_OVERLAP' : 'INSUFFICIENT_WALKWAY';
      const entityIds = mover === null ? [a.id, b.id] : [mover.id, other.id];
      const found = violation(code, entityIds, message, suggestedFix, quickFix);
      // `entityIds` puts the mover first, but the id keeps one order (the later table first) so
      // pinning either table does not turn an existing issue into a new one.
      found.id = violationId(code, [b.id, a.id]);
      result.push(found);
    }
  }
  return result;
}

// 3. FIXTURE_COLLISION ------------------------------------------------------------------

/** How close a table may come to a fixture: the entrance clearance for an entrance, otherwise 0. */
function fixtureClearance(fixture: FixtureNode, venue: VenueDimensions): number {
  return fixture.kind === 'entrance' ? venue.entranceClearanceMeters : 0;
}

function fixtureCollisions({ tables, fixtures, venue }: SpatialInput): RuleViolation[] {
  const result: RuleViolation[] = [];
  for (const table of tables) {
    for (const fixture of fixtures) {
      const gap = signedGap(tableShape(table), fixtureShape(fixture));
      const isEntrance = fixture.kind === 'entrance';
      const required = fixtureClearance(fixture, venue);
      if (!(gap < required - EPS)) continue;

      const message = isEntrance
        ? `Table "${table.id}" is ${fmtM(gap)} from entrance "${fixture.id}" ` +
          `(minimum entrance clearance is ${fmtM(required)}).`
        : `Table "${table.id}" overlaps fixture "${fixture.id}" (${fixture.label}) by ${fmtM(Math.abs(gap))}.`;

      let suggestedFix: string;
      let quickFix: QuickFix | undefined;
      if (table.pinned) {
        suggestedFix = 'Table is pinned; ask the organizer to unpin it.';
      } else {
        const deficit = ceilTo(required - gap, 0.01);
        const sep = suggestSeparation(tableShape(table), fixtureShape(fixture), required, venue);
        suggestedFix = `Move unpinned "${table.id}" at least ${fmtM(deficit)} away${example(sep)}.`;
        quickFix = moveFix(table, sep, venue);
      }
      result.push(
        violation('FIXTURE_COLLISION', [table.id, fixture.id], message, suggestedFix, quickFix),
      );
    }
  }
  return result;
}

// 4. OVER_CAPACITY ----------------------------------------------------------------------

function overCapacity(input: SeatingInput): RuleViolation[] {
  const { tables, attendees } = input;
  const occupancy = occupancyMap(tables, attendees);
  const result: RuleViolation[] = [];
  for (const table of tables) {
    const seated = occupancy.get(table.id) ?? 0;
    if (seated <= table.capacity) continue;

    const excess = seated - table.capacity;
    const unpinned = attendees.filter((a) => a.tableId === table.id && !a.pinned);
    const list = openSeatList(input, table.id);
    let suggestedFix: string;
    let quickFix: QuickFix | undefined;
    if (unpinned.length < excess) {
      suggestedFix =
        `Only ${unpinned.length} seated attendees are unpinned; ` +
        'ask the organizer to raise capacity or unpin attendees.';
    } else if (list === '') {
      suggestedFix = 'No table has open seats; add a table with add_floor_table first.';
    } else {
      suggestedFix = `Relocate ${plural(excess, 'unpinned attendee')} to an open table (open seats: ${list}).`;
      const mover = [...unpinned].sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))[0];
      const target = bestTargetTable(mover, input, [table.id]);
      if (target) quickFix = { kind: 'seat_attendee', attendeeId: mover.id, tableId: target.id };
    }
    result.push(
      violation(
        'OVER_CAPACITY',
        [table.id],
        `Table "${table.id}" has ${seated} attendees seated, exceeding capacity of ${table.capacity}.`,
        suggestedFix,
        quickFix,
      ),
    );
  }
  return result;
}

// 5. Pairing rules ----------------------------------------------------------------------

const seatsPhrase = (n: number): string => `${n} open seats`;

function pairingViolations(input: SeatingInput): RuleViolation[] {
  const { attendees, rules } = input;
  const byId = new Map(attendees.map((a) => [a.id, a]));
  const result: RuleViolation[] = [];
  for (const rule of rules) {
    if (evaluatePairingRule(rule, attendees) !== 'conflict') continue;
    const a = byId.get(rule.attendeeIds[0]);
    const b = byId.get(rule.attendeeIds[1]);
    if (!a || !b) continue;
    result.push(
      rule.type === 'keep_apart'
        ? keepApartBroken(input, rule, a, b)
        : seatTogetherBroken(input, rule, a, b),
    );
  }
  return result;
}

function keepApartBroken(
  input: SeatingInput,
  rule: PairingRule,
  a: Attendee,
  b: Attendee,
): RuleViolation {
  const tableId = a.tableId as string;
  const mover = !b.pinned ? b : !a.pinned ? a : null;
  let suggestedFix: string;
  let quickFix: QuickFix | undefined;
  if (mover === null) {
    suggestedFix = 'Both attendees are pinned; ask the organizer to unpin one.';
  } else {
    const target = bestTargetTable(mover, input, [tableId]);
    if (target) {
      const open = openSeats(target, occupancyMap(input.tables, input.attendees));
      suggestedFix =
        'Reassign one unpinned attendee to another table, ' +
        `e.g., seat_attendee ${mover.id} -> ${target.id} (${seatsPhrase(open)}).`;
      quickFix = { kind: 'seat_attendee', attendeeId: mover.id, tableId: target.id };
    } else {
      suggestedFix =
        'Reassign one unpinned attendee to another table; no table has an open seat, so add a table first.';
    }
  }
  return violation(
    'KEEP_APART_BROKEN',
    [tableId, a.id, b.id],
    `Keep-apart conflict at "${tableId}": ${fullName(a)} (${a.id}) and ${fullName(b)} (${b.id}) ` +
      `cannot share a table ("${rule.reason}").`,
    suggestedFix,
    quickFix,
  );
}

function seatTogetherBroken(
  input: SeatingInput,
  rule: PairingRule,
  a: Attendee,
  b: Attendee,
): RuleViolation {
  const tableA = a.tableId as string;
  const tableB = b.tableId as string;
  const occupancy = occupancyMap(input.tables, input.attendees);
  const tableById = new Map(input.tables.map((t) => [t.id, t]));
  const openAt = (id: string): number => {
    const t = tableById.get(id);
    return t && !t.pinned ? openSeats(t, occupancy) : 0;
  };

  // Option 1 moves B to A's table; option 2 moves A to B's table.
  const options: { text: string; fix: QuickFix }[] = [];
  if (!b.pinned && openAt(tableA) > 0) {
    options.push({
      text: `${b.id} to ${tableA} (${seatsPhrase(openAt(tableA))})`,
      fix: { kind: 'seat_attendee', attendeeId: b.id, tableId: tableA },
    });
  }
  if (!a.pinned && openAt(tableB) > 0) {
    options.push({
      text: `${a.id} to ${tableB} (${seatsPhrase(openAt(tableB))})`,
      fix: { kind: 'seat_attendee', attendeeId: a.id, tableId: tableB },
    });
  }

  let suggestedFix: string;
  if (a.pinned && b.pinned) {
    suggestedFix = 'Both attendees are pinned; ask the organizer to unpin one.';
  } else if (options.length > 0) {
    suggestedFix = `Move unpinned ${options.map((o) => o.text).join(' or ')}.`;
  } else {
    const roomy = openUnpinnedTables(input.tables, occupancy, []).find((e) => e.open >= 2);
    suggestedFix =
      'Neither table has an open seat; move both attendees to a table with 2 open seats' +
      (roomy ? ` (e.g., ${roomy.table.id} [${roomy.open}]).` : '.');
  }
  return violation(
    'SEAT_TOGETHER_BROKEN',
    [tableA, tableB, a.id, b.id],
    `Seat-together conflict: ${fullName(a)} (${a.id}) at "${tableA}" and ${fullName(b)} (${b.id}) ` +
      `at "${tableB}" must share a table ("${rule.reason}").`,
    suggestedFix,
    options[0]?.fix,
  );
}

// 6. VIP_OUTSIDE_VIP_ZONE (warning) -----------------------------------------------------

function vipOutsideZone(input: SeatingInput): RuleViolation[] {
  const { tables, attendees } = input;
  const occupancy = occupancyMap(tables, attendees);
  const vipTables = openUnpinnedTables(tables, occupancy, []).filter((e) => e.table.isVipZone);
  const result: RuleViolation[] = [];
  for (const attendee of attendees) {
    if (!attendee.isVip || attendee.tableId === null) continue;
    const table = tables.find((t) => t.id === attendee.tableId);
    if (!table || table.isVipZone) continue;

    let suggestedFix: string;
    let quickFix: QuickFix | undefined;
    if (attendee.pinned) {
      suggestedFix = 'Attendee is pinned; ask the organizer to move them.';
    } else if (vipTables.length > 0) {
      suggestedFix = `Seat ${attendee.id} at a VIP table with open seats: ${formatSeatList(vipTables)}.`;
      quickFix = { kind: 'seat_attendee', attendeeId: attendee.id, tableId: vipTables[0].table.id };
    } else {
      suggestedFix =
        'No VIP-zone table has open seats; free a VIP seat or ask the organizer to mark another table as a VIP zone.';
    }
    result.push(
      violation(
        'VIP_OUTSIDE_VIP_ZONE',
        [table.id, attendee.id],
        `VIP ${fullName(attendee)} (${attendee.id}) is seated at "${table.id}", which is not a VIP zone.`,
        suggestedFix,
        quickFix,
        'warning',
      ),
    );
  }
  return result;
}

// Placement ----------------------------------------------------------------------------

const PLACEMENT_STEP = 0.5;
/**
 * How far chairs reach past a table's edge (the gap plus the seat), so a new table is first tried
 * where its chairs still sit inside the room. Chairs are not part of the rules; this is for looks.
 */
const PLACEMENT_CHAIR_MARGIN = 0.45;

/**
 * The first spot where a new table of this shape and size adds no violation, or `null` when the room
 * has none. Candidates are table centers on a 0.5 m grid, scanned row by row (north to south, then
 * west to east). The first pass keeps the chairs inside the walls; when no such spot exists a second
 * pass accepts any legal center, so a table that fits is never refused. The probe is empty, so only
 * the spatial rules can reject a spot: bounds, walkways, overlaps and fixtures. Each spot is tested
 * with the same conditions those rules use, without building their messages.
 */
export function findOpenPlacement(
  input: SpatialInput,
  shape: TableShape,
  widthMeters: number,
  heightMeters: number,
): Point2D | null {
  const probe: TableNode = {
    id: '__placement_probe__',
    label: 'New Table',
    shape,
    x: 0,
    y: 0,
    widthMeters,
    heightMeters,
    capacity: 2,
    isVipZone: false,
    pinned: false,
  };
  const { venue, tables, fixtures } = input;
  const range = legalCenterRange(probe, venue);
  const tableShapes = tables.map(tableShape);
  const fixtureRules = fixtures.map((f) => ({
    shape: fixtureShape(f),
    clearance: fixtureClearance(f, venue),
  }));
  const isOpen = (candidate: TableNode): boolean => {
    if (wallBreaches(candidate, venue).length > 0) return false;
    const shape = tableShape(candidate);
    if (tableShapes.some((t) => signedGap(t, shape) < venue.minWalkwayMeters - EPS)) return false;
    return !fixtureRules.some((f) => signedGap(shape, f.shape) < f.clearance - EPS);
  };
  const scan = (inset: number): Point2D | null => {
    // Start on the same 0.5 m grid as the plain scan, at the first point at least `inset` inside.
    const offset = Math.ceil(inset / PLACEMENT_STEP - EPS) * PLACEMENT_STEP;
    const minX = range.minX + offset;
    const minY = range.minY + offset;
    const columns = Math.floor((range.maxX - inset - minX) / PLACEMENT_STEP + EPS);
    const rows = Math.floor((range.maxY - inset - minY) / PLACEMENT_STEP + EPS);
    for (let row = 0; row <= rows; row++) {
      for (let column = 0; column <= columns; column++) {
        const x = round2(minX + column * PLACEMENT_STEP);
        const y = round2(minY + row * PLACEMENT_STEP);
        if (isOpen({ ...probe, x, y })) return { x, y };
      }
    }
    return null;
  };
  return scan(PLACEMENT_CHAIR_MARGIN) ?? scan(0);
}
