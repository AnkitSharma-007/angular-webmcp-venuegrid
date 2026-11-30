import type { FixtureNode, TableNode, VenueDimensions } from '../domain/venue';
import {
  evaluateLayoutRules,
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

const fixture = (id: string, kind: FixtureNode['kind'], over: Partial<FixtureNode> = {}): FixtureNode => ({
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
      const t3 = table('table_3', { shape: 'rectangular', x: 19.2, y: 7, widthMeters: 3, heightMeters: 1.6 });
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
          tables: [
            table('w', { x: 0.4 }),
            table('n', { y: 0.5 }),
            table('s', { y: 13.5 }),
          ],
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
      expect(v.suggestedFix).toBe('Move unpinned "b" at least 0.55m farther away (e.g., x >= 8.20m).');
    });

    it('picks the only unpinned table as the mover even when it comes first', () => {
      const [v] = evaluateLayoutRules(input({ tables: [a(), b({ x: 7.65, pinned: true })] }));
      expect(v.entityIds).toEqual(['a', 'b']);
      expect(v.suggestedFix).toMatch(/^Move unpinned "a" at least 0\.55m farther away \(e\.g\., x <= /);
    });

    it('reports overlap instead of walkway, never both', () => {
      const result = evaluateLayoutRules(input({ tables: [a(), b({ x: 6.7 })] }));
      expect(result).toHaveLength(1);
      expect(result[0].code).toBe('TABLE_OVERLAP');
      expect(result[0].message).toBe(
        'Tables overlap: "b" intrudes 0.30m into "a" (minimum clearance is 1.20m).',
      );
      expect(result[0].suggestedFix).toBe('Move unpinned "b" at least 1.50m farther away (e.g., x >= 8.20m).');
    });

    it('does not report a gap of exactly the minimum walkway', () => {
      expect(evaluateLayoutRules(input({ tables: [a(), b({ x: 8.2 })] }))).toEqual([]);
    });

    it('uses the pinned text and keeps given order when both tables are pinned', () => {
      const [v] = evaluateLayoutRules(
        input({ tables: [a({ pinned: true }), b({ x: 7.65, pinned: true })] }),
      );
      expect(v.entityIds).toEqual(['a', 'b']);
      expect(v.message).toBe('Walkway too narrow: "a" is 0.65m from "b" (minimum clearance is 1.20m).');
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
      const stage = fixture('stage_main', 'stage', { label: 'Keynote Stage', x: 10, y: 1.1, widthMeters: 9, heightMeters: 1.8 });
      const [v] = evaluateLayoutRules(input({ fixtures: [stage], tables: [table('t', { x: 10, y: 2.5 })] }));
      expect(v.code).toBe('FIXTURE_COLLISION');
      expect(v.entityIds).toEqual(['t', 'stage_main']);
      expect(v.message).toBe('Table "t" overlaps fixture "stage_main" (Keynote Stage) by 0.50m.');
      expect(v.suggestedFix).toBe('Move unpinned "t" at least 0.50m away (e.g., y >= 3.00m).');
    });

    it('allows a table touching a stage (gap 0) but not overlapping it', () => {
      const stage = fixture('stage', 'stage', { x: 10, y: 1, widthMeters: 8, heightMeters: 2 });
      // stage bottom = 2.0; a radius-1 table at y = 3.0 touches it exactly.
      expect(evaluateLayoutRules(input({ fixtures: [stage], tables: [table('t', { x: 10, y: 3 })] }))).toEqual([]);
      expect(
        evaluateLayoutRules(input({ fixtures: [stage], tables: [table('t', { x: 10, y: 2.9 })] })),
      ).toHaveLength(1);
    });

    it('requires the entrance clearance (0.80 m fails, exactly 1.50 m passes)', () => {
      const entrance = fixture('entrance_south', 'entrance', { x: 10, y: 13.5, widthMeters: 3.6, heightMeters: 0.8 });
      // entrance top = 13.1; a radius-1 table with center y gives gap = 13.1 - (y + 1)
      const close = evaluateLayoutRules(input({ fixtures: [entrance], tables: [table('t', { x: 10, y: 11.3 })] }));
      expect(close).toHaveLength(1);
      expect(close[0].message).toBe(
        'Table "t" is 0.80m from entrance "entrance_south" (minimum entrance clearance is 1.50m).',
      );
      expect(close[0].suggestedFix).toBe('Move unpinned "t" at least 0.70m away (e.g., y <= 10.60m).');
      const exact = evaluateLayoutRules(input({ fixtures: [entrance], tables: [table('t', { x: 10, y: 10.6 })] }));
      expect(exact).toEqual([]);
    });

    it('uses the pinned text for a pinned table', () => {
      const bar = fixture('bar', 'bar', { x: 10, y: 7, widthMeters: 4, heightMeters: 4 });
      const [v] = evaluateLayoutRules(input({ fixtures: [bar], tables: [table('t', { pinned: true })] }));
      expect(v.suggestedFix).toBe('Table is pinned; ask the organizer to unpin it.');
    });

    it('walks tables first, fixtures second', () => {
      const f1 = fixture('f1', 'pillar', { x: 3, y: 3, widthMeters: 1, heightMeters: 1 });
      const f2 = fixture('f2', 'pillar', { x: 15, y: 3, widthMeters: 1, heightMeters: 1 });
      const result = evaluateLayoutRules(
        input({ fixtures: [f1, f2], tables: [table('ta', { x: 3, y: 3 }), table('tb', { x: 15, y: 3 })] }),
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
          tables: [table('t1', { x: 10, y: 10 }), table('t2', { x: 11, y: 10 }), table('t3', { x: 0.5, y: 3 })],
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
      const data = input({ tables: [table('a', { x: 5 }), table('b', { x: 6.5 }), table('c', { x: 19.8 })] });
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
