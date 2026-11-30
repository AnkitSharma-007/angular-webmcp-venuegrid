import type { Attendee, DietaryOption, PairingRule } from '../domain/attendee';
import type { TableNode } from '../domain/venue';
import { UNPLACEABLE_REASON, planAutoSeating } from './auto-seating';

const table = (id: string, over: Partial<TableNode> = {}): TableNode => ({
  id,
  label: id,
  shape: 'round',
  x: 5,
  y: 5,
  widthMeters: 2,
  heightMeters: 2,
  capacity: 4,
  isVipZone: false,
  pinned: false,
  ...over,
});

const person = (id: string, over: Partial<Attendee> = {}): Attendee => ({
  id,
  firstName: id,
  lastName: 'Test',
  company: 'Co',
  role: 'Role',
  isVip: false,
  dietaryOption: 'none' as DietaryOption,
  tags: [],
  tableId: null,
  pinned: false,
  ...over,
});

const rule = (id: string, type: PairingRule['type'], a: string, b: string): PairingRule => ({
  id,
  type,
  attendeeIds: [a, b],
  reason: id,
});

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

const NO_GROUPING = { groupByDietary: false };
const GROUPING = { groupByDietary: true };

describe('planAutoSeating', () => {
  it('is pure: a deep-frozen input does not throw', () => {
    const input = deepFreeze({
      tables: [table('t1'), table('t2')],
      attendees: [person('a1'), person('a2', { tableId: 't1' })],
      rules: [rule('r1', 'seat_together', 'a1', 'a2')],
    });
    expect(() => planAutoSeating(input, GROUPING)).not.toThrow();
  });

  it('is deterministic: two calls give deep-equal plans', () => {
    const input = {
      tables: [table('t1'), table('t2'), table('t3', { isVipZone: true })],
      attendees: [
        person('a1'),
        person('a2', { isVip: true }),
        person('a3'),
        person('a4', { tableId: 't2' }),
      ],
      rules: [],
    };
    expect(planAutoSeating(input, GROUPING)).toEqual(planAutoSeating(input, GROUPING));
  });

  it('returns an empty plan for an empty queue', () => {
    const input = {
      tables: [table('t1')],
      attendees: [person('a1', { tableId: 't1' })],
      rules: [],
    };
    expect(planAutoSeating(input, NO_GROUPING)).toEqual({ assignments: [], unplaceable: [] });
  });

  it('never moves seated attendees', () => {
    const input = {
      tables: [table('t1'), table('t2')],
      attendees: [person('a1', { tableId: 't1' })],
      rules: [],
    };
    const plan = planAutoSeating(input, NO_GROUPING);
    expect(plan.assignments.map((a) => a.attendeeId)).not.toContain('a1');
  });

  it('plans VIPs first, then by ascending id', () => {
    const input = {
      tables: [table('t1', { capacity: 6 })],
      attendees: [
        person('a1'),
        person('a2', { isVip: true }),
        person('a0'),
        person('a3', { isVip: true }),
      ],
      rules: [],
    };
    const plan = planAutoSeating(input, NO_GROUPING);
    expect(plan.assignments.map((a) => a.attendeeId)).toEqual(['a2', 'a3', 'a0', 'a1']);
  });

  describe('scoring', () => {
    it('sends a VIP to a VIP zone even when another table has more room', () => {
      const input = {
        tables: [table('t1', { capacity: 8 }), table('t2', { isVipZone: true, capacity: 2 })],
        attendees: [person('v1', { isVip: true })],
        rules: [],
      };
      expect(planAutoSeating(input, NO_GROUPING).assignments).toEqual([
        { attendeeId: 'v1', tableId: 't2', rationale: 'VIP zone seat' },
      ]);
    });

    it('falls back to any table when no VIP zone has a seat', () => {
      const input = {
        tables: [table('t1'), table('t2', { isVipZone: true, capacity: 1 })],
        attendees: [person('x', { tableId: 't2' }), person('v1', { isVip: true })],
        rules: [],
      };
      expect(planAutoSeating(input, NO_GROUPING).assignments).toEqual([
        { attendeeId: 'v1', tableId: 't1', rationale: 'Most open seats' },
      ]);
    });

    it('prefers regular tables for non-VIPs', () => {
      const input = {
        tables: [table('t1', { isVipZone: true, capacity: 8 }), table('t2', { capacity: 2 })],
        attendees: [person('a1')],
        rules: [],
      };
      expect(planAutoSeating(input, NO_GROUPING).assignments[0].tableId).toBe('t2');
    });

    it('applies the dietary bonus only when groupByDietary is on', () => {
      const input = {
        tables: [table('t1', { capacity: 6 }), table('t2', { capacity: 4 })],
        attendees: [
          person('s1', { tableId: 't2', dietaryOption: 'vegan' }),
          person('a1', { dietaryOption: 'vegan' }),
        ],
        rules: [],
      };
      expect(planAutoSeating(input, GROUPING).assignments).toEqual([
        { attendeeId: 'a1', tableId: 't2', rationale: 'Dietary group (vegan)' },
      ]);
      expect(planAutoSeating(input, NO_GROUPING).assignments).toEqual([
        { attendeeId: 'a1', tableId: 't1', rationale: 'Most open seats' },
      ]);
    });

    it('never groups the "none" dietary option', () => {
      const input = {
        tables: [table('t1', { capacity: 6 }), table('t2', { capacity: 4 })],
        attendees: [person('s1', { tableId: 't2' }), person('a1')],
        rules: [],
      };
      expect(planAutoSeating(input, GROUPING).assignments[0].tableId).toBe('t1');
    });

    it('counts planned seats when grouping by dietary', () => {
      const input = {
        tables: [table('t1', { capacity: 6 }), table('t2', { capacity: 5 })],
        attendees: [
          person('a1', { dietaryOption: 'halal' }),
          person('a2', { dietaryOption: 'halal' }),
          person('b0', { tableId: 't1' }),
        ],
        rules: [],
      };
      const plan = planAutoSeating(input, GROUPING);
      // a1 goes to t1 (open 5 vs 5 -> array order); a2 then joins a1 there.
      expect(plan.assignments.map((a) => a.tableId)).toEqual(['t1', 't1']);
      expect(plan.assignments[1].rationale).toBe('Dietary group (halal)');
    });

    it('adds +100 for a seat_together partner and beats every other bonus', () => {
      const input = {
        tables: [table('t1', { capacity: 8 }), table('t2', { capacity: 3, isVipZone: true })],
        attendees: [person('p', { tableId: 't2', isVip: true }), person('a1')],
        rules: [rule('r1', 'seat_together', 'a1', 'p')],
      };
      expect(planAutoSeating(input, NO_GROUPING).assignments).toEqual([
        { attendeeId: 'a1', tableId: 't2', rationale: 'Sits with pairing partner' },
      ]);
    });

    it('follows a seat_together partner planned earlier in the same run', () => {
      const input = {
        tables: [table('t1', { capacity: 3 }), table('t2', { capacity: 5 })],
        attendees: [person('a1', { isVip: true }), person('a2')],
        rules: [rule('r1', 'seat_together', 'a1', 'a2')],
      };
      const plan = planAutoSeating(input, NO_GROUPING);
      expect(plan.assignments.map((a) => a.tableId)).toEqual(['t2', 't2']);
      expect(plan.assignments[1].rationale).toBe('Sits with pairing partner');
    });

    it('breaks score ties by open seats, then by table order', () => {
      const input = {
        tables: [
          table('t1', { capacity: 3 }),
          table('t2', { capacity: 5 }),
          table('t3', { capacity: 5 }),
        ],
        attendees: [person('a1')],
        rules: [],
      };
      expect(planAutoSeating(input, NO_GROUPING).assignments[0].tableId).toBe('t2');
    });
  });

  describe('hard filters', () => {
    it('never seats an attendee with a keep_apart partner (current)', () => {
      const input = {
        tables: [table('t1', { capacity: 8 }), table('t2', { capacity: 2 })],
        attendees: [person('p', { tableId: 't1' }), person('a1')],
        rules: [rule('r1', 'keep_apart', 'p', 'a1')],
      };
      expect(planAutoSeating(input, NO_GROUPING).assignments[0].tableId).toBe('t2');
    });

    it('never seats an attendee with a keep_apart partner (planned)', () => {
      const input = {
        tables: [table('t1', { capacity: 6 }), table('t2', { capacity: 5 })],
        attendees: [person('a1', { isVip: true }), person('a2')],
        rules: [rule('r1', 'keep_apart', 'a1', 'a2')],
      };
      const plan = planAutoSeating(input, NO_GROUPING);
      expect(plan.assignments.map((a) => a.tableId)).toEqual(['t1', 't2']);
    });

    it('skips pinned tables', () => {
      const input = {
        tables: [table('t1', { pinned: true, capacity: 10 }), table('t2', { capacity: 2 })],
        attendees: [person('a1')],
        rules: [],
      };
      expect(planAutoSeating(input, NO_GROUPING).assignments[0].tableId).toBe('t2');
    });

    it('reports unplaceable when everything is full', () => {
      const input = {
        tables: [table('t1', { capacity: 1 }), table('t2', { pinned: true })],
        attendees: [person('x', { tableId: 't1' }), person('a1'), person('a2')],
        rules: [],
      };
      expect(planAutoSeating(input, NO_GROUPING)).toEqual({
        assignments: [],
        unplaceable: [
          { attendeeId: 'a1', reason: UNPLACEABLE_REASON },
          { attendeeId: 'a2', reason: UNPLACEABLE_REASON },
        ],
      });
    });

    it('reports unplaceable when only the keep_apart table has room', () => {
      const input = {
        tables: [table('t1', { capacity: 4 })],
        attendees: [person('p', { tableId: 't1' }), person('a1')],
        rules: [rule('r1', 'keep_apart', 'p', 'a1')],
      };
      expect(planAutoSeating(input, NO_GROUPING).unplaceable).toHaveLength(1);
    });

    it('stops placing once capacity is used up, including planned seats', () => {
      const input = {
        tables: [table('t1', { capacity: 2 })],
        attendees: [person('a1'), person('a2'), person('a3')],
        rules: [],
      };
      const plan = planAutoSeating(input, NO_GROUPING);
      expect(plan.assignments.map((a) => a.attendeeId)).toEqual(['a1', 'a2']);
      expect(plan.unplaceable.map((u) => u.attendeeId)).toEqual(['a3']);
    });
  });

  describe('rationale', () => {
    it('uses "Most open seats" when no rule applies', () => {
      const input = { tables: [table('t1')], attendees: [person('a1')], rules: [] };
      expect(planAutoSeating(input, NO_GROUPING).assignments[0].rationale).toBe('Most open seats');
    });

    it('prefers the pairing partner over the VIP zone and dietary reasons', () => {
      const input = {
        tables: [table('t1', { isVipZone: true })],
        attendees: [
          person('p', { tableId: 't1', dietaryOption: 'kosher' }),
          person('a1', { isVip: true, dietaryOption: 'kosher' }),
        ],
        rules: [rule('r1', 'seat_together', 'a1', 'p')],
      };
      expect(planAutoSeating(input, GROUPING).assignments[0].rationale).toBe(
        'Sits with pairing partner',
      );
    });

    it('prefers the VIP zone reason over the dietary reason', () => {
      const input = {
        tables: [table('t1', { isVipZone: true }), table('t2')],
        attendees: [
          person('p', { tableId: 't1', dietaryOption: 'vegan' }),
          person('a1', { isVip: true, dietaryOption: 'vegan' }),
        ],
        rules: [],
      };
      expect(planAutoSeating(input, GROUPING).assignments[0]).toEqual({
        attendeeId: 'a1',
        tableId: 't1',
        rationale: 'VIP zone seat',
      });
    });
  });
});
