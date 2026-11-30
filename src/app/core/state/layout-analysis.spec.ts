import { TestBed } from '@angular/core/testing';
import { provideVgTestingCore } from '../../../testing/testing-providers';
import { AttendeeStore } from './attendee-store';
import { FloorPlanStore } from './floor-plan-store';
import { LayoutAnalysis } from './layout-analysis';

function setup() {
  TestBed.configureTestingModule({ providers: [provideVgTestingCore()] });
  return {
    floorPlan: TestBed.inject(FloorPlanStore),
    roster: TestBed.inject(AttendeeStore),
    analysis: TestBed.inject(LayoutAnalysis),
  };
}

function seat(roster: AttendeeStore, attendeeId: string, tableId: string | null): void {
  roster.setAttendees(roster.attendees().map((a) => (a.id === attendeeId ? { ...a, tableId } : a)));
}

describe('LayoutAnalysis on the seed scenario', () => {
  it('reports the four starting issues in rule order', () => {
    const { analysis } = setup();
    expect(analysis.issueCount()).toBe(4);
    expect(analysis.issues().map((v) => v.code)).toEqual([
      'INSUFFICIENT_WALKWAY',
      'OVER_CAPACITY',
      'KEEP_APART_BROKEN',
      'SEAT_TOGETHER_BROKEN',
    ]);
    expect(analysis.errorCount()).toBe(4);
    expect(analysis.warningCount()).toBe(0);
    expect(analysis.isClear()).toBe(false);
    expect(analysis.summary()).toBe(
      '4 issues (4 errors, 0 warnings). Apply each suggestedFix, then call check_layout_rules again.',
    );
  });

  it('matches the roster counts the issues are based on', () => {
    const { roster } = setup();
    expect(roster.unassigned()).toHaveLength(3);
    expect(roster.occupancy().get('table_1')).toHaveLength(7);
  });

  it('indexes violations by every entity they mention', () => {
    const { analysis } = setup();
    const byEntity = analysis.issuesByEntity();
    expect(byEntity.get('table_5')?.map((v) => v.code)).toEqual(['INSUFFICIENT_WALKWAY']);
    expect(byEntity.get('table_4')?.map((v) => v.code)).toEqual([
      'INSUFFICIENT_WALKWAY',
      'SEAT_TOGETHER_BROKEN',
    ]);
    expect(byEntity.get('att_09')?.map((v) => v.code)).toEqual(['KEEP_APART_BROKEN']);
    expect(byEntity.has('table_6')).toBe(false);
  });

  it('counts open seats per table', () => {
    const { analysis } = setup();
    expect(analysis.openSeats('table_1')).toBe(0);
    expect(analysis.openSeats('table_2')).toBe(2);
    expect(analysis.openSeats('table_3')).toBe(3);
    expect(analysis.openSeats('table_6')).toBe(4);
    expect(analysis.openSeats('table_99')).toBe(0);
  });

  it('re-evaluates when seating changes through the attendee store', () => {
    const { analysis, roster } = setup();
    seat(roster, 'att_08', 'table_6');
    expect(analysis.issues().map((v) => v.code)).not.toContain('OVER_CAPACITY');
    expect(analysis.issueCount()).toBe(3);
    expect(analysis.openSeats('table_1')).toBe(0);
    expect(analysis.openSeats('table_6')).toBe(3);
  });

  it('re-evaluates when tables move through the floor plan store', () => {
    const { analysis, floorPlan } = setup();
    floorPlan.setTables(
      floorPlan.tables().map((t) => (t.id === 'table_5' ? { ...t, x: 15.2 } : t)),
    );
    expect(analysis.issues().map((v) => v.code)).not.toContain('INSUFFICIENT_WALKWAY');
    expect(analysis.issueCount()).toBe(3);
  });

  it('becomes clear after the four canonical fixes', () => {
    const { analysis, floorPlan, roster } = setup();
    floorPlan.setTables(
      floorPlan.tables().map((t) => (t.id === 'table_5' ? { ...t, x: 15.2 } : t)),
    );
    seat(roster, 'att_08', 'table_6');
    seat(roster, 'att_09', 'table_5');
    seat(roster, 'att_15', 'table_3');
    expect(analysis.issues()).toEqual([]);
    expect(analysis.isClear()).toBe(true);
    expect(analysis.summary()).toBe('Layout clear: 0 issues.');
    expect(analysis.issuesByEntity().size).toBe(0);
  });
});
