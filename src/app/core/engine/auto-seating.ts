import type { Attendee, PairingRule } from '../domain/attendee';
import type { TableNode } from '../domain/venue';
import { occupancyMap, openSeats, type LayoutInput } from './layout-rules';

export interface SeatingAssignment {
  attendeeId: string;
  tableId: string;
  rationale: string;
}

export interface SeatingPlan {
  assignments: SeatingAssignment[];
  unplaceable: Array<{ attendeeId: string; reason: string }>;
}

export interface AutoSeatingOptions {
  /** Prefer tables where someone already shares the attendee's dietary option. */
  groupByDietary: boolean;
}

export const UNPLACEABLE_REASON =
  'No unpinned table has an open seat that satisfies pairing rules.';

const SEAT_TOGETHER_BONUS = 100;
const DIETARY_BONUS = 10;
const REGULAR_TABLE_BONUS = 5;

type PlanningInput = Pick<LayoutInput, 'tables' | 'attendees' | 'rules'>;

interface Candidate {
  table: TableNode;
  index: number;
  open: number;
  seatTogether: boolean;
  dietary: boolean;
  score: number;
}

/** Other members of every rule of `type` that names `attendeeId`. */
function partnersOf(
  rules: readonly PairingRule[],
  type: PairingRule['type'],
  attendeeId: string,
): string[] {
  return rules
    .filter((r) => r.type === type && r.attendeeIds.includes(attendeeId))
    .flatMap((r) => r.attendeeIds)
    .filter((id) => id !== attendeeId);
}

/**
 * Deterministic, pure auto-seating. Seated attendees never move; the working copy of the seating
 * (`seatOf`) is updated as attendees are planned so later choices see earlier ones.
 */
export function planAutoSeating(input: PlanningInput, options: AutoSeatingOptions): SeatingPlan {
  const { tables, attendees, rules } = input;
  const occupancy = occupancyMap(tables, attendees);
  const seatOf = new Map<string, string>();
  for (const a of attendees) {
    if (a.tableId !== null) seatOf.set(a.id, a.tableId);
  }
  const byId = new Map<string, Attendee>(attendees.map((a) => [a.id, a]));

  const queue = attendees
    .filter((a) => a.tableId === null)
    .sort((a, b) => Number(b.isVip) - Number(a.isVip) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const plan: SeatingPlan = { assignments: [], unplaceable: [] };

  for (const attendee of queue) {
    const apart = new Set(partnersOf(rules, 'keep_apart', attendee.id));
    const together = new Set(partnersOf(rules, 'seat_together', attendee.id));
    const seatedAt = (tableId: string, predicate: (id: string) => boolean): boolean => {
      for (const [id, at] of seatOf) {
        if (at === tableId && predicate(id)) return true;
      }
      return false;
    };

    let candidates: Candidate[] = [];
    tables.forEach((table, index) => {
      const open = openSeats(table, occupancy);
      if (table.pinned || open <= 0) return;
      if (seatedAt(table.id, (id) => apart.has(id))) return;
      candidates.push({ table, index, open, seatTogether: false, dietary: false, score: 0 });
    });

    const vipZones = attendee.isVip ? candidates.filter((c) => c.table.isVipZone) : [];
    const vipRestricted = vipZones.length > 0;
    if (vipRestricted) candidates = vipZones;

    for (const c of candidates) {
      c.seatTogether = seatedAt(c.table.id, (id) => together.has(id));
      c.dietary =
        options.groupByDietary &&
        attendee.dietaryOption !== 'none' &&
        seatedAt(c.table.id, (id) => byId.get(id)?.dietaryOption === attendee.dietaryOption);
      c.score =
        (c.seatTogether ? SEAT_TOGETHER_BONUS : 0) +
        (c.dietary ? DIETARY_BONUS : 0) +
        (!attendee.isVip && !c.table.isVipZone ? REGULAR_TABLE_BONUS : 0);
    }

    const best = [...candidates].sort(
      (a, b) => b.score - a.score || b.open - a.open || a.index - b.index,
    )[0];
    if (!best) {
      plan.unplaceable.push({ attendeeId: attendee.id, reason: UNPLACEABLE_REASON });
      continue;
    }

    const rationale = best.seatTogether
      ? 'Sits with pairing partner'
      : vipRestricted
        ? 'VIP zone seat'
        : best.dietary
          ? `Dietary group (${attendee.dietaryOption})`
          : 'Most open seats';
    plan.assignments.push({ attendeeId: attendee.id, tableId: best.table.id, rationale });
    seatOf.set(attendee.id, best.table.id);
    occupancy.set(best.table.id, (occupancy.get(best.table.id) ?? 0) + 1);
  }
  return plan;
}
