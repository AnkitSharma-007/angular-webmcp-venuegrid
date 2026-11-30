import { SessionPolicySchema } from '../domain/persisted-state';
import type { RuleViolation } from '../domain/venue';
import { planAutoSeating } from '../engine/auto-seating';
import { fixtureShape, signedGap, tableShape } from '../engine/geometry';
import { evaluateLayoutRules, occupancyMap, summarizeIssues } from '../engine/layout-rules';
import { SEED_SCENARIO_NAME, createSeedScenario, type SeedScenario } from './seed-scenario';

const NOW = 1_800_000_000_000;

const seed = (): SeedScenario => createSeedScenario(NOW);

/** R5.6: the tool projection of the seed's four issues, asserted verbatim. */
const EXPECTED_ISSUES = [
  {
    id: 'INSUFFICIENT_WALKWAY:table_5+table_4',
    code: 'INSUFFICIENT_WALKWAY',
    severity: 'error',
    entityIds: ['table_5', 'table_4'],
    message: 'Walkway too narrow: "table_5" is 0.65m from "table_4" (minimum clearance is 1.20m).',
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
] as const;

/** R5.9: the quick fixes, in R5.6 order. */
const EXPECTED_QUICK_FIXES = [
  { kind: 'move_table', tableId: 'table_5', x: 15.2, y: 7.8 },
  { kind: 'seat_attendee', attendeeId: 'att_08', tableId: 'table_5' },
  { kind: 'seat_attendee', attendeeId: 'att_09', tableId: 'table_5' },
  { kind: 'seat_attendee', attendeeId: 'att_15', tableId: 'table_3' },
] as const;

const withoutQuickFix = ({ quickFix: _quickFix, ...rest }: RuleViolation) => rest;

function applyQuickFix(scenario: SeedScenario, issue: RuleViolation): void {
  const fix = issue.quickFix;
  if (!fix) throw new Error(`Issue ${issue.id} has no quick fix`);
  if (fix.kind === 'move_table') {
    const t = scenario.tables.find((x) => x.id === fix.tableId);
    if (!t) throw new Error(`Unknown table ${fix.tableId}`);
    t.x = fix.x;
    t.y = fix.y;
  } else {
    const a = scenario.attendees.find((x) => x.id === fix.attendeeId);
    if (!a) throw new Error(`Unknown attendee ${fix.attendeeId}`);
    a.tableId = fix.tableId;
  }
}

function seatAt(scenario: SeedScenario, attendeeId: string, tableId: string): void {
  const a = scenario.attendees.find((x) => x.id === attendeeId);
  if (!a) throw new Error(`Unknown attendee ${attendeeId}`);
  a.tableId = tableId;
}

/** R5.8 steps 1-4. */
function resolveByHand(scenario: SeedScenario): void {
  const t5 = scenario.tables.find((t) => t.id === 'table_5');
  if (!t5) throw new Error('table_5 missing');
  t5.x = 15.2;
  seatAt(scenario, 'att_08', 'table_6');
  seatAt(scenario, 'att_09', 'table_5');
  seatAt(scenario, 'att_15', 'table_3');
}

const planPairs = (scenario: SeedScenario, groupByDietary: boolean): string[] =>
  planAutoSeating(scenario, { groupByDietary }).assignments.map(
    (a) => `${a.attendeeId}->${a.tableId}`,
  );

describe('Summit Gala 2026 seed scenario', () => {
  it('has the expected name', () => {
    expect(SEED_SCENARIO_NAME).toBe('Summit Gala 2026');
  });

  it('1. has the exact shape: 4 fixtures, 6 tables, 24 attendees (21 seated), 3 rules, t1 3 pinned + 4 unpinned', () => {
    const s = seed();
    expect(s.fixtures).toHaveLength(4);
    expect(s.tables).toHaveLength(6);
    expect(s.attendees).toHaveLength(24);
    expect(s.attendees.filter((a) => a.tableId !== null)).toHaveLength(21);
    expect(s.attendees.filter((a) => a.tableId === null).map((a) => a.id)).toEqual([
      'att_22',
      'att_23',
      'att_24',
    ]);
    expect(s.rules).toHaveLength(3);

    const atT1 = s.attendees.filter((a) => a.tableId === 'table_1');
    expect(atT1).toHaveLength(7);
    expect(atT1.filter((a) => a.pinned)).toHaveLength(3);
    expect(atT1.filter((a) => !a.pinned)).toHaveLength(4);

    const occupancy = occupancyMap(s.tables, s.attendees);
    expect([...occupancy.values()]).toEqual([7, 4, 3, 3, 2, 2]);
    expect(s.tables.filter((t) => t.pinned).map((t) => t.id)).toEqual(['table_1']);
  });

  it('2. evaluateLayoutRules gives exactly the four R5.6 issues, with the R5.9 quick fixes', () => {
    const issues = evaluateLayoutRules(seed());
    expect(issues).toHaveLength(4);
    expect(issues).toEqual(
      EXPECTED_ISSUES.map((e, i) => ({ ...e, quickFix: EXPECTED_QUICK_FIXES[i] })),
    );
    for (const code of [
      'OUT_OF_BOUNDS',
      'TABLE_OVERLAP',
      'FIXTURE_COLLISION',
      'VIP_OUTSIDE_VIP_ZONE',
    ] as const) {
      expect(issues.filter((i) => i.code === code)).toHaveLength(0);
    }
    expect(issues.filter((i) => i.severity === 'warning')).toHaveLength(0);
  });

  it('3. keeps every pairwise gap except t4/t5 at least 0.25m above the walkway, and fixtures clear', () => {
    const s = seed();
    const shapes = s.tables.map((t) => ({ id: t.id, shape: tableShape(t) }));
    for (let i = 0; i < shapes.length; i++) {
      for (let j = i + 1; j < shapes.length; j++) {
        const gap = signedGap(shapes[i].shape, shapes[j].shape);
        if (shapes[i].id === 'table_4' && shapes[j].id === 'table_5') {
          expect(gap).toBeCloseTo(0.65, 4);
        } else {
          expect(gap, `${shapes[i].id}-${shapes[j].id}`).toBeGreaterThanOrEqual(1.2 + 0.25);
        }
      }
    }
    for (const t of s.tables) {
      for (const f of s.fixtures) {
        const gap = signedGap(tableShape(t), fixtureShape(f));
        const limit = f.kind === 'entrance' ? s.venue.entranceClearanceMeters : 0;
        expect(gap, `${t.id}-${f.id}`).toBeGreaterThanOrEqual(limit);
        if (f.kind !== 'entrance')
          expect(gap, `${t.id}-${f.id}`).toBeGreaterThanOrEqual(1.3 - 1e-6);
      }
    }
  });

  it('4. serializes the check_layout_rules payload within the 1,500 character budget', () => {
    const issues = evaluateLayoutRules(seed());
    const payload = {
      isClear: issues.length === 0,
      issueCount: issues.length,
      summary: summarizeIssues(issues),
      issues: issues.map(({ code, severity, entityIds, message, suggestedFix }) => ({
        code,
        severity,
        entityIds,
        message,
        suggestedFix,
      })),
    };
    expect(payload.summary).toBe(
      '4 issues (4 errors, 0 warnings). Apply each suggestedFix, then call check_layout_rules again.',
    );
    expect(JSON.stringify(payload).length).toBeLessThanOrEqual(1500);
  });

  it('5. produces the R5.7 plans for the unresolved and the resolved state', () => {
    const unresolved = seed();
    const unresolvedExpected = ['att_22->table_2', 'att_23->table_5', 'att_24->table_6'];
    expect(planPairs(unresolved, false)).toEqual(unresolvedExpected);
    expect(planPairs(unresolved, true)).toEqual(unresolvedExpected);

    const resolved = seed();
    resolveByHand(resolved);
    expect(planPairs(resolved, false)).toEqual([
      'att_22->table_2',
      'att_23->table_4',
      'att_24->table_4',
    ]);
    expect(planPairs(resolved, true)).toEqual([
      'att_22->table_2',
      'att_23->table_5',
      'att_24->table_4',
    ]);
  });

  it('6. follows the R5.8 resolution path to zero issues and a fully seated room', () => {
    const s = seed();
    resolveByHand(s);
    expect(s.tables.find((t) => t.id === 'table_5')?.x).toBe(15.2);
    expect(evaluateLayoutRules(s)).toEqual([]);

    const plan = planAutoSeating(s, { groupByDietary: false });
    expect(plan.unplaceable).toEqual([]);
    for (const { attendeeId, tableId } of plan.assignments) seatAt(s, attendeeId, tableId);

    expect(s.attendees.filter((a) => a.tableId !== null)).toHaveLength(24);
    expect(s.attendees.find((a) => a.id === 'att_22')?.tableId).toBe('table_2');
    expect(evaluateLayoutRules(s)).toEqual([]);
  });

  it('7. returns fresh objects on every call', () => {
    const first = seed();
    first.tables[0].x = 99;
    first.attendees[0].tags.push('mutated');
    first.attendees[0].tableId = 'table_9';
    first.rules[0].attendeeIds[0] = 'att_99';
    first.fixtures[0].label = 'mutated';
    first.venue.widthMeters = 1;
    first.policy.revoked = true;

    const second = seed();
    expect(second).toEqual(seed());
    expect(second.tables[0].x).toBe(7);
    expect(second.attendees[0].tags).toEqual(['Speaker', 'Keynote']);
    expect(second.attendees[0].tableId).toBe('table_1');
    expect(second.rules[0].attendeeIds[0]).toBe('att_04');
    expect(second.fixtures[0].label).toBe('Keynote Stage');
    expect(second.venue.widthMeters).toBe(20);
    expect(second.policy.revoked).toBe(false);
  });

  it('8. matches the R5.9 quick fixes and clears in exactly four apply-first-fix steps', () => {
    const s = seed();
    expect(evaluateLayoutRules(s).map((i) => i.quickFix)).toEqual(EXPECTED_QUICK_FIXES);

    const applied: unknown[] = [];
    let issues = evaluateLayoutRules(s);
    while (issues.length > 0 && applied.length < 10) {
      applied.push(issues[0].quickFix);
      applyQuickFix(s, issues[0]);
      issues = evaluateLayoutRules(s);
    }
    expect(applied).toEqual([
      { kind: 'move_table', tableId: 'table_5', x: 15.2, y: 7.8 },
      { kind: 'seat_attendee', attendeeId: 'att_08', tableId: 'table_5' },
      { kind: 'seat_attendee', attendeeId: 'att_09', tableId: 'table_6' },
      { kind: 'seat_attendee', attendeeId: 'att_15', tableId: 'table_3' },
    ]);
    expect(issues).toEqual([]);
  });

  it('9. explains the plan with the R5.9 rationales', () => {
    const unresolved = planAutoSeating(seed(), { groupByDietary: false });
    expect(unresolved.assignments.map((a) => [a.attendeeId, a.rationale])).toEqual([
      ['att_22', 'VIP zone seat'],
      ['att_23', 'Most open seats'],
      ['att_24', 'Most open seats'],
    ]);

    const resolved = seed();
    resolveByHand(resolved);
    const grouped = planAutoSeating(resolved, { groupByDietary: true });
    expect(grouped.assignments.find((a) => a.attendeeId === 'att_23')?.rationale).toBe(
      'Dietary group (gluten-free)',
    );
  });

  it('10. matches R5.6 exactly once quickFix is removed from the engine output', () => {
    expect(evaluateLayoutRules(seed()).map(withoutQuickFix)).toEqual(EXPECTED_ISSUES);
  });

  it('grants the default 15-minute floor_and_attendees policy', () => {
    const { policy } = seed();
    expect(policy).toEqual({
      tier: 'floor_and_attendees',
      grantedAt: NOW,
      expiresAt: NOW + 15 * 60_000,
      revoked: false,
    });
    expect(SessionPolicySchema.safeParse(policy).success).toBe(true);
  });
});
