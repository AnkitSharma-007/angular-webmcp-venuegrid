import type { Attendee, PairingRule } from '../domain/attendee';
import type {
  FixtureNode,
  RuleViolation,
  RuleViolationCode,
  TableNode,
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

export function violationId(code: RuleViolationCode, entityIds: readonly string[]): string {
  return `${code}:${entityIds.join('+')}`;
}

const plural = (n: number, word: string): string => (n === 1 ? word : `${word}s`);

/** One-line summary shared by `check_layout_rules` and the HUD tooltip. */
export function summarizeIssues(violations: readonly RuleViolation[]): string {
  if (violations.length === 0) return 'Layout clear: 0 issues.';
  const errors = violations.filter((v) => v.severity === 'error').length;
  const warnings = violations.length - errors;
  return (
    `${violations.length} ${plural(violations.length, 'issue')} ` +
    `(${errors} ${plural(errors, 'error')}, ${warnings} ${plural(warnings, 'warning')}). ` +
    'Apply each suggestedFix, then call check_layout_rules again.'
  );
}

/** Pure and deterministic. Output order is semantic; see the section comments below. */
export function evaluateLayoutRules(input: LayoutInput): RuleViolation[] {
  return [
    ...outOfBounds(input),
    ...tablePairs(input),
    ...fixtureCollisions(input),
  ];
}

function violation(
  code: RuleViolationCode,
  entityIds: string[],
  message: string,
  suggestedFix: string,
): RuleViolation {
  return {
    id: violationId(code, entityIds),
    code,
    severity: 'error',
    entityIds,
    message,
    suggestedFix,
  };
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
      wall: 'west', over: -b.left, dimension: 'width', venueSize: venue.widthMeters,
      edge: 'left', edgePos: b.left, axis: 'x', limit: range.minX, direction: 'more',
    });
  }
  if (b.right > venue.widthMeters + EPS) {
    breaches.push({
      wall: 'east', over: b.right - venue.widthMeters, dimension: 'width', venueSize: venue.widthMeters,
      edge: 'right', edgePos: b.right, axis: 'x', limit: range.maxX, direction: 'less',
    });
  }
  if (b.top < -EPS) {
    breaches.push({
      wall: 'north', over: -b.top, dimension: 'depth', venueSize: venue.heightMeters,
      edge: 'top', edgePos: b.top, axis: 'y', limit: range.minY, direction: 'more',
    });
  }
  if (b.bottom > venue.heightMeters + EPS) {
    breaches.push({
      wall: 'south', over: b.bottom - venue.heightMeters, dimension: 'depth', venueSize: venue.heightMeters,
      edge: 'bottom', edgePos: b.bottom, axis: 'y', limit: range.maxY, direction: 'less',
    });
  }
  return breaches;
}

function outOfBounds({ tables, venue }: LayoutInput): RuleViolation[] {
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
      suggestedFix =
        `Set x within ${fmtM(r.minX)}..${fmtM(r.maxX)} and y within ${fmtM(r.minY)}..${fmtM(r.maxY)}.`;
    }
    result.push(violation('OUT_OF_BOUNDS', [table.id], message, suggestedFix));
  }
  return result;
}

// 2. TABLE_OVERLAP / INSUFFICIENT_WALKWAY ----------------------------------------------

/** "e.g., x >= 15.20m"; empty when the search found no candidate. */
function example(separation: Separation | null): string {
  return separation ? ` (e.g., ${separation.axis} ${separation.op} ${fmtM(separation.value)})` : '';
}

function tablePairs({ tables, venue }: LayoutInput): RuleViolation[] {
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
      if (mover === null) {
        suggestedFix = 'Both tables are pinned; ask the organizer to unpin one in the table inspector.';
      } else {
        const deficit = ceilTo(min - gap, 0.01);
        const sep = suggestSeparation(tableShape(mover), tableShape(other), min, venue);
        suggestedFix = `Move unpinned "${mover.id}" at least ${fmtM(deficit)} farther away${example(sep)}.`;
      }
      const entityIds = mover === null ? [a.id, b.id] : [mover.id, other.id];
      result.push(violation(overlap ? 'TABLE_OVERLAP' : 'INSUFFICIENT_WALKWAY', entityIds, message, suggestedFix));
    }
  }
  return result;
}

// 3. FIXTURE_COLLISION ------------------------------------------------------------------

function fixtureCollisions({ tables, fixtures, venue }: LayoutInput): RuleViolation[] {
  const result: RuleViolation[] = [];
  for (const table of tables) {
    for (const fixture of fixtures) {
      const gap = signedGap(tableShape(table), fixtureShape(fixture));
      const isEntrance = fixture.kind === 'entrance';
      const required = isEntrance ? venue.entranceClearanceMeters : 0;
      if (!(gap < required - EPS)) continue;

      const message = isEntrance
        ? `Table "${table.id}" is ${fmtM(gap)} from entrance "${fixture.id}" ` +
          `(minimum entrance clearance is ${fmtM(required)}).`
        : `Table "${table.id}" overlaps fixture "${fixture.id}" (${fixture.label}) by ${fmtM(Math.abs(gap))}.`;

      let suggestedFix: string;
      if (table.pinned) {
        suggestedFix = 'Table is pinned; ask the organizer to unpin it.';
      } else {
        const deficit = ceilTo(required - gap, 0.01);
        const sep = suggestSeparation(tableShape(table), fixtureShape(fixture), required, venue);
        suggestedFix = `Move unpinned "${table.id}" at least ${fmtM(deficit)} away${example(sep)}.`;
      }
      result.push(violation('FIXTURE_COLLISION', [table.id, fixture.id], message, suggestedFix));
    }
  }
  return result;
}
