import type { Attendee, DietaryOption, PairingRule } from '../domain/attendee';
import type { FixtureNode, RuleViolation, TableNode, VenueDimensions } from '../domain/venue';
import { legalCenterRange } from './geometry';
import {
  ISSUE_TITLES,
  bestTargetTable,
  evaluateLayoutRules,
  evaluatePairingRule,
  findOpenPlacement,
  occupancyMap,
  openSeatList,
  openSeats,
  summarizeIssues,
  violationId,
  type LayoutInput,
} from './layout-rules';

const VENUE: VenueDimensions = {
  widthMeters: 20,
  heightMeters: 14,
  minWalkwayMeters: 1.2,
  entranceClearanceMeters: 1.5,
};

const table = (id: string, over: Partial<TableNode> = {}): TableNode => ({
  id,
  label: id,
  shape: 'round',
  x: 10,
  y: 7,
  widthMeters: 2,
  heightMeters: 2,
  capacity: 6,
  isVipZone: false,
  pinned: false,
  ...over,
});

const fixture = (
  id: string,
  kind: FixtureNode['kind'],
  over: Partial<FixtureNode> = {},
): FixtureNode => ({
  id,
  kind,
  label: id,
  x: 10,
  y: 7,
  widthMeters: 2,
  heightMeters: 2,
  ...over,
});

const input = (over: Partial<LayoutInput>): LayoutInput => ({
  venue: VENUE,
  fixtures: [],
  tables: [],
  attendees: [],
  rules: [],
  ...over,
});

describe('layout rules: spatial', () => {
  describe('OUT_OF_BOUNDS', () => {
    it('reports one wall with the exact message and fix', () => {
      const t3 = table('table_3', {
        shape: 'rectangular',
        x: 19.2,
        y: 7,
        widthMeters: 3,
        heightMeters: 1.6,
      });
      const [v] = evaluateLayoutRules(input({ tables: [t3] }));
      expect(v.code).toBe('OUT_OF_BOUNDS');
      expect(v.severity).toBe('error');
      expect(v.id).toBe('OUT_OF_BOUNDS:table_3');
      expect(v.entityIds).toEqual(['table_3']);
      expect(v.message).toBe(
        'Table "table_3" extends 0.70m past the east wall (venue width 20.0m, right edge at 20.70m).',
      );
      expect(v.suggestedFix).toBe('Set x to 18.50m or less.');
    });

    it('reports the west, north and south walls', () => {
      const [west, north, south] = evaluateLayoutRules(
        input({
          tables: [table('w', { x: 0.4 }), table('n', { y: 0.5 }), table('s', { y: 13.5 })],
        }),
      );
      expect(west.message).toBe(
        'Table "w" extends 0.60m past the west wall (venue width 20.0m, left edge at -0.60m).',
      );
      expect(west.suggestedFix).toBe('Set x to 1.00m or more.');
      expect(north.message).toBe(
        'Table "n" extends 0.50m past the north wall (venue depth 14.0m, top edge at -0.50m).',
      );
      expect(north.suggestedFix).toBe('Set y to 1.00m or more.');
      expect(south.message).toBe(
        'Table "s" extends 0.50m past the south wall (venue depth 14.0m, bottom edge at 14.50m).',
      );
      expect(south.suggestedFix).toBe('Set y to 13.00m or less.');
    });

    it('produces one violation per table for a two-wall breach, with a range fix', () => {
      const t = table('corner', { x: 19.5, y: 13.5 });
      const result = evaluateLayoutRules(input({ tables: [t] }));
      expect(result).toHaveLength(1);
      expect(result[0].message).toBe(
        'Table "corner" extends 0.50m past the east wall (venue width 20.0m, right edge at 20.50m). ' +
          'It also extends past the south wall by 0.50m.',
      );
      expect(result[0].suggestedFix).toBe('Set x within 1.00m..19.00m and y within 1.00m..13.00m.');
    });

    it('treats an edge exactly on the wall as inside', () => {
      expect(evaluateLayoutRules(input({ tables: [table('flush', { x: 19 })] }))).toEqual([]);
    });
  });

  describe('TABLE_OVERLAP / INSUFFICIENT_WALKWAY', () => {
    const a = (over: Partial<TableNode> = {}) => table('a', { x: 5, y: 7, ...over });
    const b = (over: Partial<TableNode> = {}) => table('b', { x: 8.5, y: 7, ...over });

    it('reports a narrow walkway and moves the later unpinned table', () => {
      // gap = 3.5 - 2 = 1.5 -> fine; shift b closer for gap 0.65
      const [v] = evaluateLayoutRules(input({ tables: [a(), b({ x: 7.65 })] }));
      expect(v.code).toBe('INSUFFICIENT_WALKWAY');
      expect(v.id).toBe('INSUFFICIENT_WALKWAY:b+a');
      expect(v.entityIds).toEqual(['b', 'a']);
      expect(v.message).toBe(
        'Walkway too narrow: "b" is 0.65m from "a" (minimum clearance is 1.20m).',
      );
      expect(v.suggestedFix).toBe(
        'Move unpinned "b" at least 0.55m farther away (e.g., x >= 8.20m).',
      );
    });

    it('picks the only unpinned table as the mover even when it comes first', () => {
      const [v] = evaluateLayoutRules(input({ tables: [a(), b({ x: 7.65, pinned: true })] }));
      expect(v.entityIds).toEqual(['a', 'b']);
      expect(v.id).toBe('INSUFFICIENT_WALKWAY:b+a');
      expect(v.suggestedFix).toMatch(
        /^Move unpinned "a" at least 0\.55m farther away \(e\.g\., x <= /,
      );
    });

    it('reports overlap instead of walkway, never both', () => {
      const result = evaluateLayoutRules(input({ tables: [a(), b({ x: 6.7 })] }));
      expect(result).toHaveLength(1);
      expect(result[0].code).toBe('TABLE_OVERLAP');
      expect(result[0].message).toBe(
        'Tables overlap: "b" intrudes 0.30m into "a" (minimum clearance is 1.20m).',
      );
      expect(result[0].suggestedFix).toBe(
        'Move unpinned "b" at least 1.50m farther away (e.g., x >= 8.20m).',
      );
    });

    it('keeps the same id whichever table is pinned', () => {
      const ids = [
        [a(), b({ x: 7.65 })],
        [a({ pinned: true }), b({ x: 7.65 })],
        [a(), b({ x: 7.65, pinned: true })],
        [a({ pinned: true }), b({ x: 7.65, pinned: true })],
      ].map((tables) => evaluateLayoutRules(input({ tables }))[0].id);
      expect(new Set(ids)).toEqual(new Set(['INSUFFICIENT_WALKWAY:b+a']));
    });

    it('does not report a gap of exactly the minimum walkway', () => {
      expect(evaluateLayoutRules(input({ tables: [a(), b({ x: 8.2 })] }))).toEqual([]);
    });

    it('uses the pinned text and keeps given order when both tables are pinned', () => {
      const [v] = evaluateLayoutRules(
        input({ tables: [a({ pinned: true }), b({ x: 7.65, pinned: true })] }),
      );
      expect(v.entityIds).toEqual(['a', 'b']);
      expect(v.id).toBe('INSUFFICIENT_WALKWAY:b+a');
      expect(v.message).toBe(
        'Walkway too narrow: "a" is 0.65m from "b" (minimum clearance is 1.20m).',
      );
      expect(v.suggestedFix).toBe(
        'Both tables are pinned; ask the organizer to unpin one in the table inspector.',
      );
    });

    it('checks every pair in array order', () => {
      const result = evaluateLayoutRules(
        input({
          tables: [
            table('t1', { x: 3, y: 3 }),
            table('t2', { x: 4.5, y: 3 }),
            table('t3', { x: 6, y: 3 }),
          ],
        }),
      );
      expect(result.map((v) => v.id)).toEqual([
        'TABLE_OVERLAP:t2+t1',
        'INSUFFICIENT_WALKWAY:t3+t1',
        'TABLE_OVERLAP:t3+t2',
      ]);
    });
  });

  describe('FIXTURE_COLLISION', () => {
    it('reports an overlap with a solid fixture', () => {
      const stage = fixture('stage_main', 'stage', {
        label: 'Keynote Stage',
        x: 10,
        y: 1.1,
        widthMeters: 9,
        heightMeters: 1.8,
      });
      const [v] = evaluateLayoutRules(
        input({ fixtures: [stage], tables: [table('t', { x: 10, y: 2.5 })] }),
      );
      expect(v.code).toBe('FIXTURE_COLLISION');
      expect(v.entityIds).toEqual(['t', 'stage_main']);
      expect(v.message).toBe('Table "t" overlaps fixture "stage_main" (Keynote Stage) by 0.50m.');
      expect(v.suggestedFix).toBe('Move unpinned "t" at least 0.50m away (e.g., y >= 3.00m).');
    });

    it('allows a table touching a stage (gap 0) but not overlapping it', () => {
      const stage = fixture('stage', 'stage', { x: 10, y: 1, widthMeters: 8, heightMeters: 2 });
      // stage bottom = 2.0; a radius-1 table at y = 3.0 touches it exactly.
      expect(
        evaluateLayoutRules(input({ fixtures: [stage], tables: [table('t', { x: 10, y: 3 })] })),
      ).toEqual([]);
      expect(
        evaluateLayoutRules(input({ fixtures: [stage], tables: [table('t', { x: 10, y: 2.9 })] })),
      ).toHaveLength(1);
    });

    it('requires the entrance clearance (0.80 m fails, exactly 1.50 m passes)', () => {
      const entrance = fixture('entrance_south', 'entrance', {
        x: 10,
        y: 13.5,
        widthMeters: 3.6,
        heightMeters: 0.8,
      });
      // entrance top = 13.1; a radius-1 table with center y gives gap = 13.1 - (y + 1)
      const close = evaluateLayoutRules(
        input({ fixtures: [entrance], tables: [table('t', { x: 10, y: 11.3 })] }),
      );
      expect(close).toHaveLength(1);
      expect(close[0].message).toBe(
        'Table "t" is 0.80m from entrance "entrance_south" (minimum entrance clearance is 1.50m).',
      );
      expect(close[0].suggestedFix).toBe(
        'Move unpinned "t" at least 0.70m away (e.g., y <= 10.60m).',
      );
      const exact = evaluateLayoutRules(
        input({ fixtures: [entrance], tables: [table('t', { x: 10, y: 10.6 })] }),
      );
      expect(exact).toEqual([]);
    });

    it('uses the pinned text for a pinned table', () => {
      const bar = fixture('bar', 'bar', { x: 10, y: 7, widthMeters: 4, heightMeters: 4 });
      const [v] = evaluateLayoutRules(
        input({ fixtures: [bar], tables: [table('t', { pinned: true })] }),
      );
      expect(v.suggestedFix).toBe('Table is pinned; ask the organizer to unpin it.');
    });

    it('walks tables first, fixtures second', () => {
      const f1 = fixture('f1', 'pillar', { x: 3, y: 3, widthMeters: 1, heightMeters: 1 });
      const f2 = fixture('f2', 'pillar', { x: 15, y: 3, widthMeters: 1, heightMeters: 1 });
      const result = evaluateLayoutRules(
        input({
          fixtures: [f1, f2],
          tables: [table('ta', { x: 3, y: 3 }), table('tb', { x: 15, y: 3 })],
        }),
      );
      expect(result.map((v) => v.id)).toEqual([
        'FIXTURE_COLLISION:ta+f1',
        'FIXTURE_COLLISION:tb+f2',
      ]);
    });
  });

  describe('ordering and helpers', () => {
    it('emits out-of-bounds, then table pairs, then fixtures', () => {
      const pillar = fixture('pillar', 'pillar', { x: 10, y: 10, widthMeters: 1, heightMeters: 1 });
      const result = evaluateLayoutRules(
        input({
          fixtures: [pillar],
          tables: [
            table('t1', { x: 10, y: 10 }),
            table('t2', { x: 11, y: 10 }),
            table('t3', { x: 0.5, y: 3 }),
          ],
        }),
      );
      expect(result.map((v) => v.code)).toEqual([
        'OUT_OF_BOUNDS',
        'TABLE_OVERLAP',
        'FIXTURE_COLLISION',
        'FIXTURE_COLLISION',
      ]);
    });

    it('is stable for the same input', () => {
      const data = input({
        tables: [table('a', { x: 5 }), table('b', { x: 6.5 }), table('c', { x: 19.8 })],
      });
      expect(evaluateLayoutRules(data)).toEqual(evaluateLayoutRules(data));
    });

    it('builds ids as CODE:entity+entity', () => {
      expect(violationId('KEEP_APART_BROKEN', ['t', 'a', 'b'])).toBe('KEEP_APART_BROKEN:t+a+b');
    });

    it('summarizes counts with correct plurals', () => {
      expect(summarizeIssues([])).toBe('Layout clear: 0 issues.');
      const one = evaluateLayoutRules(input({ tables: [table('w', { x: 0.4 })] }));
      expect(summarizeIssues(one)).toBe(
        '1 issue (1 error, 0 warnings). Apply each suggestedFix, then call check_layout_rules again.',
      );
      const four = [...one, ...one, ...one, ...one];
      expect(summarizeIssues(four)).toBe(
        '4 issues (4 errors, 0 warnings). Apply each suggestedFix, then call check_layout_rules again.',
      );
    });
  });
});

// ---------------------------------------------------------------------------------------
// Seating rules
// ---------------------------------------------------------------------------------------

const attendee = (id: string, tableId: string | null, over: Partial<Attendee> = {}): Attendee => ({
  id,
  firstName: id.toUpperCase(),
  lastName: 'Guest',
  company: 'Co',
  role: 'Role',
  isVip: false,
  dietaryOption: 'none' as DietaryOption,
  tags: ['General'],
  tableId,
  pinned: false,
  ...over,
});

const rule = (
  id: string,
  type: PairingRule['type'],
  a: string,
  b: string,
  reason = 'Because',
): PairingRule => ({ id, type, attendeeIds: [a, b], reason });

/** Row `n` seats of `prefix` at `tableId`, e.g. seats('a', 'table_1', 3) -> a1..a3. */
const seats = (prefix: string, tableId: string, count: number, over: Partial<Attendee> = {}) =>
  Array.from({ length: count }, (_, i) => attendee(`${prefix}${i + 1}`, tableId, over));

/** Well-separated tables in a 20 x 14 room (no spatial issues). */
const grid = (): TableNode[] => [
  table('table_1', { x: 4, y: 4, capacity: 6 }),
  table('table_2', { x: 10, y: 4, capacity: 6 }),
  table('table_3', { x: 16, y: 4, capacity: 6 }),
  table('table_4', { x: 4, y: 10, capacity: 6 }),
  table('table_5', { x: 10, y: 10, capacity: 6 }),
];

const only = (v: RuleViolation[], code: RuleViolation['code']) => v.filter((x) => x.code === code);

describe('layout rules: seating', () => {
  describe('OVER_CAPACITY', () => {
    it('suggests relocating to open tables, formatted in table order', () => {
      const tables = grid();
      const attendees = [
        ...seats('a', 'table_1', 7),
        ...seats('b', 'table_2', 4),
        ...seats('c', 'table_3', 6),
      ];
      const [v] = only(evaluateLayoutRules(input({ tables, attendees })), 'OVER_CAPACITY');
      expect(v.message).toBe('Table "table_1" has 7 attendees seated, exceeding capacity of 6.');
      expect(v.suggestedFix).toBe(
        'Relocate 1 unpinned attendee to an open table (open seats: table_2 [2], table_4 [6], table_5 [6]).',
      );
      expect(v.entityIds).toEqual(['table_1']);
    });

    it('pluralizes the attendee count', () => {
      const tables = grid();
      const attendees = seats('a', 'table_1', 8);
      const [v] = only(evaluateLayoutRules(input({ tables, attendees })), 'OVER_CAPACITY');
      expect(v.suggestedFix).toMatch(/^Relocate 2 unpinned attendees to an open table/);
    });

    it('says so when no table has an open seat', () => {
      const tables = [
        table('table_1', { x: 4, y: 4 }),
        table('table_2', { x: 10, y: 4, capacity: 2 }),
      ];
      const attendees = [...seats('a', 'table_1', 7), ...seats('b', 'table_2', 2)];
      const [v] = only(evaluateLayoutRules(input({ tables, attendees })), 'OVER_CAPACITY');
      expect(v.suggestedFix).toBe(
        'No table has open seats; add a table with add_floor_table first.',
      );
      expect(v.quickFix).toBeUndefined();
    });

    it('asks the organizer when too few seated attendees are unpinned', () => {
      const tables = grid();
      const attendees = [
        ...seats('p', 'table_1', 6, { pinned: true }),
        attendee('x1', 'table_1'),
        attendee('x2', 'table_1', { pinned: true }),
      ];
      const [v] = only(evaluateLayoutRules(input({ tables, attendees })), 'OVER_CAPACITY');
      expect(v.suggestedFix).toBe(
        'Only 1 seated attendees are unpinned; ask the organizer to raise capacity or unpin attendees.',
      );
      expect(v.quickFix).toBeUndefined();
    });
  });

  describe('VIP_OUTSIDE_VIP_ZONE', () => {
    const vipTables = (): TableNode[] => [
      table('table_1', { x: 4, y: 4 }),
      table('table_2', { x: 10, y: 4, isVipZone: true }),
      table('table_3', { x: 16, y: 4, isVipZone: true, capacity: 2 }),
    ];

    it('warns and lists open VIP tables', () => {
      const attendees = [
        attendee('vip1', 'table_1', { isVip: true, firstName: 'Vera', lastName: 'Ng' }),
      ];
      const [v] = evaluateLayoutRules(input({ tables: vipTables(), attendees }));
      expect(v.code).toBe('VIP_OUTSIDE_VIP_ZONE');
      expect(v.severity).toBe('warning');
      expect(v.entityIds).toEqual(['table_1', 'vip1']);
      expect(v.message).toBe('VIP Vera Ng (vip1) is seated at "table_1", which is not a VIP zone.');
      expect(v.suggestedFix).toBe(
        'Seat vip1 at a VIP table with open seats: table_2 [6], table_3 [2].',
      );
      expect(v.quickFix).toEqual({ kind: 'seat_attendee', attendeeId: 'vip1', tableId: 'table_2' });
    });

    it('uses the none variant when every VIP table is full', () => {
      const attendees = [
        attendee('vip1', 'table_1', { isVip: true }),
        ...seats('f', 'table_2', 6),
        ...seats('g', 'table_3', 2),
      ];
      const [v] = evaluateLayoutRules(input({ tables: vipTables(), attendees }));
      expect(v.suggestedFix).toBe(
        'No VIP-zone table has open seats; free a VIP seat or ask the organizer to mark another table as a VIP zone.',
      );
      expect(v.quickFix).toBeUndefined();
    });

    it('uses the pinned variant for a pinned attendee', () => {
      const attendees = [attendee('vip1', 'table_1', { isVip: true, pinned: true })];
      const [v] = evaluateLayoutRules(input({ tables: vipTables(), attendees }));
      expect(v.suggestedFix).toBe('Attendee is pinned; ask the organizer to move them.');
      expect(v.quickFix).toBeUndefined();
    });

    it('ignores VIPs at VIP tables, unassigned VIPs and non-VIPs elsewhere', () => {
      const attendees = [
        attendee('v1', 'table_2', { isVip: true }),
        attendee('v2', null, { isVip: true }),
        attendee('n1', 'table_1'),
      ];
      expect(evaluateLayoutRules(input({ tables: vipTables(), attendees }))).toEqual([]);
    });

    it('never suggests a pinned VIP table', () => {
      const tables = [
        table('table_1', { x: 4, y: 4 }),
        table('table_2', { x: 10, y: 4, isVipZone: true, pinned: true }),
      ];
      const attendees = [attendee('vip1', 'table_1', { isVip: true })];
      const [v] = evaluateLayoutRules(input({ tables, attendees }));
      expect(v.suggestedFix).toMatch(/^No VIP-zone table has open seats/);
    });
  });

  describe('keep_apart', () => {
    const base = () => ({
      tables: grid(),
      rules: [rule('r1', 'keep_apart', 'a', 'b', 'Competing founders')],
    });

    it('is broken when both sit at the same table', () => {
      const attendees = [
        attendee('a', 'table_2', { firstName: 'Priya', lastName: 'Nair' }),
        attendee('b', 'table_2', { firstName: 'Rohan', lastName: 'Mehta' }),
      ];
      const [v] = evaluateLayoutRules(input({ ...base(), attendees }));
      expect(v.code).toBe('KEEP_APART_BROKEN');
      expect(v.id).toBe('KEEP_APART_BROKEN:table_2+a+b');
      expect(v.message).toBe(
        'Keep-apart conflict at "table_2": Priya Nair (a) and Rohan Mehta (b) cannot share a table ("Competing founders").',
      );
      expect(v.suggestedFix).toBe(
        'Reassign one unpinned attendee to another table, e.g., seat_attendee b -> table_1 (6 open seats).',
      );
      expect(v.quickFix).toEqual({ kind: 'seat_attendee', attendeeId: 'b', tableId: 'table_1' });
    });

    it('moves A when B is pinned', () => {
      const attendees = [attendee('a', 'table_2'), attendee('b', 'table_2', { pinned: true })];
      const [v] = evaluateLayoutRules(input({ ...base(), attendees }));
      expect(v.suggestedFix).toContain('seat_attendee a -> ');
      expect(v.quickFix?.kind).toBe('seat_attendee');
    });

    it('uses the pinned text when both are pinned', () => {
      const attendees = [
        attendee('a', 'table_2', { pinned: true }),
        attendee('b', 'table_2', { pinned: true }),
      ];
      const [v] = evaluateLayoutRules(input({ ...base(), attendees }));
      expect(v.suggestedFix).toBe('Both attendees are pinned; ask the organizer to unpin one.');
      expect(v.quickFix).toBeUndefined();
    });

    it('says to add a table when nothing has an open seat', () => {
      const tables = [table('table_1', { x: 4, y: 4, capacity: 2 })];
      const attendees = [attendee('a', 'table_1'), attendee('b', 'table_1')];
      const [v] = evaluateLayoutRules(input({ tables, attendees, rules: base().rules }));
      expect(v.suggestedFix).toBe(
        'Reassign one unpinned attendee to another table; no table has an open seat, so add a table first.',
      );
      expect(v.quickFix).toBeUndefined();
    });

    it('is not broken when one attendee is unassigned or they sit apart', () => {
      expect(
        evaluateLayoutRules(
          input({ ...base(), attendees: [attendee('a', 'table_2'), attendee('b', null)] }),
        ),
      ).toEqual([]);
      expect(
        evaluateLayoutRules(
          input({ ...base(), attendees: [attendee('a', 'table_2'), attendee('b', 'table_3')] }),
        ),
      ).toEqual([]);
    });
  });

  describe('seat_together', () => {
    const rules = [rule('r1', 'seat_together', 'a', 'b', 'Co-authors')];
    const people = () => [
      attendee('a', 'table_1', { firstName: 'Elena', lastName: 'Vance' }),
      attendee('b', 'table_2', { firstName: 'Marcus', lastName: 'Chen' }),
    ];

    it('offers both options when both tables have room', () => {
      const [v] = evaluateLayoutRules(input({ tables: grid(), attendees: people(), rules }));
      expect(v.code).toBe('SEAT_TOGETHER_BROKEN');
      expect(v.entityIds).toEqual(['table_1', 'table_2', 'a', 'b']);
      expect(v.message).toBe(
        'Seat-together conflict: Elena Vance (a) at "table_1" and Marcus Chen (b) at "table_2" must share a table ("Co-authors").',
      );
      expect(v.suggestedFix).toBe(
        'Move unpinned b to table_1 (5 open seats) or a to table_2 (5 open seats).',
      );
      expect(v.quickFix).toEqual({ kind: 'seat_attendee', attendeeId: 'b', tableId: 'table_1' });
    });

    it('offers a single option when the other table is full', () => {
      const attendees = [...people(), ...seats('f', 'table_1', 5)];
      const [v] = evaluateLayoutRules(input({ tables: grid(), attendees, rules }));
      expect(v.suggestedFix).toBe('Move unpinned a to table_2 (5 open seats).');
      expect(v.quickFix).toEqual({ kind: 'seat_attendee', attendeeId: 'a', tableId: 'table_2' });
    });

    it('never moves into a pinned table or a pinned attendee', () => {
      const tables = grid();
      tables[0] = { ...tables[0], pinned: true };
      const [v] = evaluateLayoutRules(input({ tables, attendees: people(), rules }));
      expect(v.suggestedFix).toBe('Move unpinned a to table_2 (5 open seats).');
      const attendees = [attendee('a', 'table_1', { pinned: true }), attendee('b', 'table_2')];
      const [w] = evaluateLayoutRules(input({ tables: grid(), attendees, rules }));
      expect(w.suggestedFix).toBe('Move unpinned b to table_1 (5 open seats).');
    });

    it('uses the no-option text, with an example table when one has two open seats', () => {
      const tables = [
        table('table_1', { x: 4, y: 4, capacity: 2 }),
        table('table_2', { x: 10, y: 4, capacity: 2 }),
        table('table_3', { x: 16, y: 4, capacity: 6 }),
      ];
      const attendees = [
        attendee('a', 'table_1'),
        attendee('x', 'table_1'),
        attendee('b', 'table_2'),
        attendee('y', 'table_2'),
      ];
      const [v] = evaluateLayoutRules(input({ tables, attendees, rules }));
      expect(v.suggestedFix).toBe(
        'Neither table has an open seat; move both attendees to a table with 2 open seats (e.g., table_3 [6]).',
      );
      expect(v.quickFix).toBeUndefined();

      const full = tables.slice(0, 2);
      const [w] = evaluateLayoutRules(input({ tables: full, attendees, rules }));
      expect(w.suggestedFix).toBe(
        'Neither table has an open seat; move both attendees to a table with 2 open seats.',
      );
    });

    it('uses the pinned text when both attendees are pinned', () => {
      const attendees = [
        attendee('a', 'table_1', { pinned: true }),
        attendee('b', 'table_2', { pinned: true }),
      ];
      const [v] = evaluateLayoutRules(input({ tables: grid(), attendees, rules }));
      expect(v.suggestedFix).toBe('Both attendees are pinned; ask the organizer to unpin one.');
      expect(v.quickFix).toBeUndefined();
    });

    it('is satisfied together and pending while one is unassigned', () => {
      const together = [attendee('a', 'table_1'), attendee('b', 'table_1')];
      expect(evaluateLayoutRules(input({ tables: grid(), attendees: together, rules }))).toEqual(
        [],
      );
      const pending = [attendee('a', 'table_1'), attendee('b', null)];
      expect(evaluateLayoutRules(input({ tables: grid(), attendees: pending, rules }))).toEqual([]);
    });
  });

  describe('evaluatePairingRule', () => {
    const keep = rule('k', 'keep_apart', 'a', 'b');
    const join = rule('j', 'seat_together', 'a', 'b');
    it.each([
      ['keep_apart same table', keep, 't1', 't1', 'conflict'],
      ['keep_apart different tables', keep, 't1', 't2', 'satisfied'],
      ['keep_apart unassigned', keep, 't1', null, 'pending'],
      ['seat_together same table', join, 't1', 't1', 'satisfied'],
      ['seat_together different tables', join, 't1', 't2', 'conflict'],
      ['seat_together unassigned', join, null, null, 'pending'],
    ] as const)('%s -> %s', (_name, r, ta, tb, expected) => {
      expect(evaluatePairingRule(r, [attendee('a', ta), attendee('b', tb)])).toBe(expected);
    });

    it('is pending when a member no longer exists', () => {
      expect(evaluatePairingRule(keep, [attendee('a', 't1')])).toBe('pending');
    });
  });

  describe('helpers', () => {
    it('counts occupancy and open seats', () => {
      const tables = grid();
      const attendees = [...seats('a', 'table_1', 7), attendee('z', null), attendee('q', 'ghost')];
      const occupancy = occupancyMap(tables, attendees);
      expect(occupancy.get('table_1')).toBe(7);
      expect(occupancy.get('table_2')).toBe(0);
      expect(openSeats(tables[0], occupancy)).toBe(0);
      expect(openSeats(tables[1], occupancy)).toBe(6);
    });

    it('lists open unpinned tables, excluding one', () => {
      const tables = grid();
      tables[2] = { ...tables[2], pinned: true };
      const attendees = seats('a', 'table_2', 4);
      expect(openSeatList({ tables, attendees, rules: [] }, 'table_1')).toBe(
        'table_2 [2], table_4 [6], table_5 [6]',
      );
      expect(openSeatList({ tables: [tables[0]], attendees: [], rules: [] }, 'table_1')).toBe('');
    });

    describe('bestTargetTable', () => {
      const run = (a: Attendee, data: Partial<LayoutInput>, exclude: string[] = []) =>
        bestTargetTable(a, { tables: grid(), attendees: [], rules: [], ...data }, exclude);

      it('prefers the table with most open seats, then array order', () => {
        const attendees = [...seats('a', 'table_1', 3), ...seats('b', 'table_2', 1)];
        expect(run(attendee('x', null), { attendees })?.id).toBe('table_3');
      });

      it('skips excluded and pinned tables', () => {
        const tables = grid().map((t) =>
          t.id === 'table_1' || t.id === 'table_2' ? { ...t, pinned: true } : t,
        );
        expect(run(attendee('x', null), { tables }, ['table_3'])?.id).toBe('table_4');
      });

      it('skips tables that already seat a keep-apart partner', () => {
        const partner = attendee('p', 'table_1');
        const rules = [rule('r', 'keep_apart', 'x', 'p')];
        expect(run(attendee('x', null), { attendees: [partner], rules })?.id).toBe('table_2');
      });

      it('sends VIPs to a VIP zone and others to regular tables when possible', () => {
        const tables = grid().map((t) => (t.id === 'table_5' ? { ...t, isVipZone: true } : t));
        const attendees = seats('a', 'table_5', 3);
        expect(run(attendee('v', null, { isVip: true }), { tables, attendees })?.id).toBe(
          'table_5',
        );
        expect(run(attendee('n', null), { tables, attendees })?.id).toBe('table_1');
      });

      it('falls back to any table when no VIP zone qualifies, and to a VIP zone for a non-VIP when nothing else is open', () => {
        expect(run(attendee('v', null, { isVip: true }), {})?.id).toBe('table_1');
        const tables = [table('t1', { isVipZone: true }), table('t2', { x: 14, capacity: 2 })];
        const attendees = seats('a', 't2', 2);
        expect(run(attendee('n', null), { tables, attendees })?.id).toBe('t1');
      });

      it('returns null when nothing qualifies', () => {
        const tables = [table('only', { pinned: true })];
        expect(run(attendee('x', null), { tables })).toBeNull();
      });
    });

    it('exposes plain-language titles for every code', () => {
      expect(ISSUE_TITLES).toEqual({
        OUT_OF_BOUNDS: 'Outside the room',
        TABLE_OVERLAP: 'Tables overlap',
        INSUFFICIENT_WALKWAY: 'Walkway too narrow',
        FIXTURE_COLLISION: 'Blocks a fixture',
        OVER_CAPACITY: 'Too many guests',
        VIP_OUTSIDE_VIP_ZONE: 'VIP outside VIP zone',
        SEAT_TOGETHER_BROKEN: 'Pair split up',
        KEEP_APART_BROKEN: 'Pair seated together',
      });
    });
  });

  describe('ordering', () => {
    it('emits capacity, pairing rules in rule order, then VIP warnings', () => {
      const tables = grid();
      const attendees = [
        ...seats('a', 'table_1', 7),
        attendee('k1', 'table_2'),
        attendee('k2', 'table_2'),
        attendee('s1', 'table_3'),
        attendee('s2', 'table_4'),
        attendee('v1', 'table_5', { isVip: true }),
      ];
      const rules = [rule('r1', 'seat_together', 's1', 's2'), rule('r2', 'keep_apart', 'k1', 'k2')];
      const codes = evaluateLayoutRules(input({ tables, attendees, rules })).map((v) => v.code);
      expect(codes).toEqual([
        'OVER_CAPACITY',
        'SEAT_TOGETHER_BROKEN',
        'KEEP_APART_BROKEN',
        'VIP_OUTSIDE_VIP_ZONE',
      ]);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Quick fixes
// ---------------------------------------------------------------------------------------

describe('layout rules: quick fixes', () => {
  it('moves an unpinned out-of-bounds table to the clamped center', () => {
    const t = table('t', {
      shape: 'rectangular',
      x: 19.2,
      y: 0.3,
      widthMeters: 3,
      heightMeters: 1.6,
    });
    const [v] = evaluateLayoutRules(input({ tables: [t] }));
    expect(v.quickFix).toEqual({ kind: 'move_table', tableId: 't', x: 18.5, y: 0.8 });
  });

  it('offers no fix for a pinned out-of-bounds table', () => {
    const [v] = evaluateLayoutRules(input({ tables: [table('t', { x: 0.4, pinned: true })] }));
    expect(v.quickFix).toBeUndefined();
  });

  it('moves the mover along the suggested axis and keeps the other coordinate', () => {
    const [v] = evaluateLayoutRules(
      input({ tables: [table('a', { x: 5, y: 7 }), table('b', { x: 7.65, y: 7 })] }),
    );
    expect(v.quickFix).toEqual({ kind: 'move_table', tableId: 'b', x: 8.2, y: 7 });
  });

  it('offers no fix when both tables are pinned, or a fixture collision involves a pinned table', () => {
    const pair = evaluateLayoutRules(
      input({ tables: [table('a', { pinned: true }), table('b', { x: 11, pinned: true })] }),
    );
    expect(pair[0].quickFix).toBeUndefined();
    const bar = fixture('bar', 'bar', { widthMeters: 4, heightMeters: 4 });
    const collision = evaluateLayoutRules(
      input({ fixtures: [bar], tables: [table('t', { pinned: true })] }),
    );
    expect(collision[0].quickFix).toBeUndefined();
  });

  it('moves a table clear of a fixture', () => {
    const stage = fixture('stage', 'stage', { x: 10, y: 1.1, widthMeters: 9, heightMeters: 1.8 });
    const [v] = evaluateLayoutRules(
      input({ fixtures: [stage], tables: [table('t', { x: 10, y: 2.5 })] }),
    );
    expect(v.quickFix).toEqual({ kind: 'move_table', tableId: 't', x: 10, y: 3 });
  });

  it('always lands move_table fixes inside the legal center range', () => {
    const venue = VENUE;
    const stage = fixture('stage', 'stage', { x: 10, y: 1.1, widthMeters: 9, heightMeters: 1.8 });
    const entrance = fixture('door', 'entrance', {
      x: 10,
      y: 13.5,
      widthMeters: 3.6,
      heightMeters: 0.8,
    });
    const tables = [
      table('a', { x: 3, y: 3 }),
      table('b', { x: 4.5, y: 3 }),
      table('c', { x: 19.4, y: 3, shape: 'rectangular', widthMeters: 3, heightMeters: 1.6 }),
      table('d', { x: 10, y: 2.5 }),
      table('e', { x: 10, y: 12.6 }),
      table('f', { x: 0.2, y: 13.9 }),
    ];
    const fixes = evaluateLayoutRules(input({ tables, fixtures: [stage, entrance] }))
      .map((v) => v.quickFix)
      .filter((q) => q?.kind === 'move_table');
    expect(fixes.length).toBeGreaterThan(3);
    for (const fix of fixes) {
      if (fix?.kind !== 'move_table') continue;
      const t = tables.find((x) => x.id === fix.tableId) as TableNode;
      const range = legalCenterRange(t, venue);
      expect(fix.x).toBeGreaterThanOrEqual(range.minX - 1e-9);
      expect(fix.x).toBeLessThanOrEqual(range.maxX + 1e-9);
      expect(fix.y).toBeGreaterThanOrEqual(range.minY - 1e-9);
      expect(fix.y).toBeLessThanOrEqual(range.maxY + 1e-9);
    }
  });

  it('relocates the highest-id unpinned attendee for an over-capacity table', () => {
    const tables = grid();
    const attendees = [
      ...seats('a', 'table_1', 5, { pinned: true }),
      attendee('b1', 'table_1'),
      attendee('b2', 'table_1'),
    ];
    const [v] = only(evaluateLayoutRules(input({ tables, attendees })), 'OVER_CAPACITY');
    expect(v.quickFix).toEqual({ kind: 'seat_attendee', attendeeId: 'b2', tableId: 'table_2' });
  });
});

// ---------------------------------------------------------------------------------------
// Seed-shaped scenario (fixtures only; the seed guarantee itself lives in the seed spec)
// ---------------------------------------------------------------------------------------

describe('layout rules: summit gala shaped input', () => {
  const T = (
    id: string,
    shape: TableNode['shape'],
    x: number,
    y: number,
    w: number,
    h: number,
    over: Partial<TableNode> = {},
  ): TableNode => ({
    id,
    label: id,
    shape,
    x,
    y,
    widthMeters: w,
    heightMeters: h,
    capacity: 6,
    isVipZone: false,
    pinned: false,
    ...over,
  });

  const tables = [
    T('table_1', 'round', 7, 4.4, 2.2, 2.2, { isVipZone: true, pinned: true }),
    T('table_2', 'round', 13, 4.4, 2.2, 2.2, { isVipZone: true }),
    T('table_3', 'rectangular', 6.5, 7.8, 3, 1.6),
    T('table_4', 'rectangular', 11.5, 7.8, 3, 1.6),
    T('table_5', 'round', 14.65, 7.8, 2, 2),
    T('table_6', 'round', 4.5, 11, 2, 2),
  ];
  const F = (
    id: string,
    kind: FixtureNode['kind'],
    label: string,
    x: number,
    y: number,
    w: number,
    h: number,
  ): FixtureNode => ({
    id,
    kind,
    label,
    x,
    y,
    widthMeters: w,
    heightMeters: h,
  });
  const fixtures = [
    F('stage_main', 'stage', 'Keynote Stage', 10, 1.1, 9, 1.8),
    F('bar_west', 'bar', 'Lounge Bar', 1, 7, 1.6, 5),
    F('entrance_south', 'entrance', 'Grand Entrance', 10, 13.5, 3.6, 0.8),
    F('pillar_east', 'pillar', 'Structural Column', 18.6, 7, 0.8, 0.8),
  ];
  const A = (
    id: string,
    first: string,
    last: string,
    tableId: string | null,
    over: Partial<Attendee> = {},
  ) => attendee(id, tableId, { firstName: first, lastName: last, ...over });
  const attendees = [
    A('att_01', 'Amara', 'Okafor', 'table_1', { isVip: true, pinned: true }),
    A('att_02', 'Kenji', 'Watanabe', 'table_1', { isVip: true, pinned: true }),
    A('att_03', 'Sofia', 'Marquez', 'table_1', { isVip: true, pinned: true }),
    A('att_04', 'Priya', 'Nair', 'table_2', { isVip: true }),
    A('att_05', 'Daniel', 'Brooks', 'table_1'),
    A('att_06', 'Lena', 'Fischer', 'table_1'),
    A('att_07', 'Omar', 'Haddad', 'table_1'),
    A('att_08', 'Grace', 'Liu', 'table_1'),
    A('att_09', 'Rohan', 'Mehta', 'table_2'),
    A('att_10', 'Isabelle', 'Laurent', 'table_2', { isVip: true }),
    A('att_11', 'Tomás', 'Rivera', 'table_2'),
    A('att_12', 'Hannah', 'Kim', 'table_3'),
    A('att_13', 'Arjun', 'Patel', 'table_3'),
    A('att_14', 'Elena', 'Vance', 'table_3'),
    A('att_15', 'Marcus', 'Chen', 'table_4'),
    A('att_16', 'Chloe', 'Martin', 'table_4'),
    A('att_17', 'Samuel', 'Osei', 'table_4'),
    A('att_18', 'Yuki', 'Tanaka', 'table_5'),
    A('att_19', 'Fatima', 'Zahra', 'table_5'),
    A('att_20', 'Noah', 'Williams', 'table_6'),
    A('att_21', 'Ava', 'Thompson', 'table_6'),
    A('att_22', 'Maya', 'Lin', null, { isVip: true }),
    A('att_23', 'Lucas', 'Silva', null),
    A('att_24', 'Zara', 'Ahmed', null),
  ];
  const rules = [
    rule('rule_01', 'keep_apart', 'att_04', 'att_09', 'Competing founders'),
    rule('rule_02', 'seat_together', 'att_14', 'att_15', 'Co-authors'),
    rule('rule_03', 'seat_together', 'att_20', 'att_21', 'Podcast co-hosts'),
  ];
  const seed = (): LayoutInput => ({ venue: VENUE, fixtures, tables, attendees, rules });

  it('produces exactly the four expected issues with their quick fixes', () => {
    const issues = evaluateLayoutRules(seed());
    expect(issues.map((v) => ({ ...v, quickFix: undefined }))).toEqual([
      {
        id: 'INSUFFICIENT_WALKWAY:table_5+table_4',
        code: 'INSUFFICIENT_WALKWAY',
        severity: 'error',
        entityIds: ['table_5', 'table_4'],
        message:
          'Walkway too narrow: "table_5" is 0.65m from "table_4" (minimum clearance is 1.20m).',
        suggestedFix: 'Move unpinned "table_5" at least 0.55m farther away (e.g., x >= 15.20m).',
      },
      {
        id: 'OVER_CAPACITY:table_1',
        code: 'OVER_CAPACITY',
        severity: 'error',
        entityIds: ['table_1'],
        message: 'Table "table_1" has 7 attendees seated, exceeding capacity of 6.',
        suggestedFix:
          'Relocate 1 unpinned attendee to an open table (open seats: table_2 [2], table_3 [3], table_4 [3], table_5 [4], table_6 [4]).',
      },
      {
        id: 'KEEP_APART_BROKEN:table_2+att_04+att_09',
        code: 'KEEP_APART_BROKEN',
        severity: 'error',
        entityIds: ['table_2', 'att_04', 'att_09'],
        message:
          'Keep-apart conflict at "table_2": Priya Nair (att_04) and Rohan Mehta (att_09) cannot share a table ("Competing founders").',
        suggestedFix:
          'Reassign one unpinned attendee to another table, e.g., seat_attendee att_09 -> table_5 (4 open seats).',
      },
      {
        id: 'SEAT_TOGETHER_BROKEN:table_3+table_4+att_14+att_15',
        code: 'SEAT_TOGETHER_BROKEN',
        severity: 'error',
        entityIds: ['table_3', 'table_4', 'att_14', 'att_15'],
        message:
          'Seat-together conflict: Elena Vance (att_14) at "table_3" and Marcus Chen (att_15) at "table_4" must share a table ("Co-authors").',
        suggestedFix:
          'Move unpinned att_15 to table_3 (3 open seats) or att_14 to table_4 (3 open seats).',
      },
    ]);
    expect(issues.map((v) => v.quickFix)).toEqual([
      { kind: 'move_table', tableId: 'table_5', x: 15.2, y: 7.8 },
      { kind: 'seat_attendee', attendeeId: 'att_08', tableId: 'table_5' },
      { kind: 'seat_attendee', attendeeId: 'att_09', tableId: 'table_5' },
      { kind: 'seat_attendee', attendeeId: 'att_15', tableId: 'table_3' },
    ]);
  });

  it('clears after applying the first quick fix repeatedly (four applications)', () => {
    let state = seed();
    for (let applied = 0; applied < 4; applied++) {
      const [first] = evaluateLayoutRules(state);
      expect(first).toBeDefined();
      const fix = first.quickFix;
      if (fix?.kind === 'move_table') {
        state = {
          ...state,
          tables: state.tables.map((t) =>
            t.id === fix.tableId ? { ...t, x: fix.x, y: fix.y } : t,
          ),
        };
      } else if (fix?.kind === 'seat_attendee') {
        state = {
          ...state,
          attendees: state.attendees.map((a) =>
            a.id === fix.attendeeId ? { ...a, tableId: fix.tableId } : a,
          ),
        };
      } else {
        throw new Error('expected a quick fix');
      }
    }
    expect(evaluateLayoutRules(state)).toEqual([]);
  });
});

describe('findOpenPlacement', () => {
  it('starts at the first grid point that keeps the chairs inside an empty room', () => {
    // The smallest legal center is (1, 1), but chairs reach 0.45 m past the table, so the scan starts
    // one grid step further in.
    expect(findOpenPlacement(input({}), 'round', 2, 2)).toEqual({ x: 1.5, y: 1.5 });
    expect(findOpenPlacement(input({}), 'rectangular', 3, 1.6)).toEqual({ x: 2, y: 1.3 });
  });

  it('falls back to the smallest legal center when no spot keeps the chairs inside', () => {
    const snug: LayoutInput = input({ venue: { ...VENUE, widthMeters: 2.5, heightMeters: 2.5 } });
    expect(findOpenPlacement(snug, 'round', 2, 2)).toEqual({ x: 1, y: 1 });
  });

  it('scans west to east along a row, then moves down a row', () => {
    const corner = input({ tables: [table('table_1', { x: 1, y: 1 })] });
    // Centers closer than 3.2 m would leave less than the 1.20 m walkway; 4.0 m is still too close.
    expect(findOpenPlacement(corner, 'round', 2, 2)).toEqual({ x: 4.5, y: 1.5 });

    const fullRow = input({
      tables: [1.5, 5, 8.5, 12, 15.5, 19].map((x, i) => table(`row_${i}`, { x, y: 1.5 })),
    });
    // Row 4.5 is the first one far enough away (3.0 m from the tables above), and the points of that
    // row up to x = 2.5 are still within 3.16 m of the table at (1.5, 1.5).
    expect(findOpenPlacement(fullRow, 'round', 2, 2)).toEqual({ x: 3, y: 4.5 });
  });

  it('keeps clear of fixtures and their entrance buffer', () => {
    const withEntrance = input({
      fixtures: [fixture('door', 'entrance', { x: 1.8, y: 1, widthMeters: 3.2, heightMeters: 1 })],
    });
    const spot = findOpenPlacement(withEntrance, 'round', 2, 2);
    expect(spot).not.toBeNull();
    const placed = evaluateLayoutRules({
      ...withEntrance,
      tables: [table('probe', { x: spot?.x, y: spot?.y })],
    });
    expect(placed).toEqual([]);
    expect(spot).not.toEqual({ x: 1.5, y: 1.5 });
  });

  it('is not put off by issues that already exist elsewhere', () => {
    const crowded = input({
      tables: [table('table_1', { x: 10, y: 7 }), table('table_2', { x: 10.5, y: 7 })],
    });
    expect(evaluateLayoutRules(crowded).length).toBeGreaterThan(0);
    expect(findOpenPlacement(crowded, 'round', 2, 2)).toEqual({ x: 1.5, y: 1.5 });
  });

  it('returns null when every spot would add a violation', () => {
    const mini: LayoutInput = input({
      venue: { ...VENUE, widthMeters: 3, heightMeters: 3 },
      tables: [table('table_1', { x: 1.5, y: 1.5 })],
    });
    expect(findOpenPlacement(mini, 'round', 2, 2)).toBeNull();
  });

  it('returns null when the table is bigger than the room', () => {
    const mini: LayoutInput = input({ venue: { ...VENUE, widthMeters: 3, heightMeters: 3 } });
    expect(findOpenPlacement(mini, 'round', 4, 4)).toBeNull();
  });
});
