import { TestBed } from '@angular/core/testing';
import { provideVgTestingCore } from '../../../testing/testing-providers';
import { planAutoSeating } from '../engine/auto-seating';
import { ActivityLog } from './activity-log';
import { AttendeeStore } from './attendee-store';
import { FloorPlanStore } from './floor-plan-store';
import { LayoutAnalysis } from './layout-analysis';
import { StudioCommands } from './studio-commands';

function setup() {
  TestBed.configureTestingModule({ providers: [provideVgTestingCore()] });
  return {
    commands: TestBed.inject(StudioCommands),
    floorPlan: TestBed.inject(FloorPlanStore),
    roster: TestBed.inject(AttendeeStore),
    analysis: TestBed.inject(LayoutAnalysis),
    log: TestBed.inject(ActivityLog),
  };
}

type Ctx = ReturnType<typeof setup>;
const table = ({ floorPlan }: Ctx, id: string) => floorPlan.tableById().get(id)!;
const seatOf = ({ roster }: Ctx, id: string) => roster.byId().get(id)?.tableId;
const labels = ({ log }: Ctx) => log.entries().map((e) => e.label);

describe('StudioCommands', () => {
  describe('moving tables with shared undo', () => {
    it('moves a table, rounds the coordinates and logs a plain-language label', () => {
      const ctx = setup();
      const result = ctx.commands.moveTable('table_5', 15.204, 7.8, 'human');
      expect(result).toMatchObject({ ok: true, changed: true });
      expect(table(ctx, 'table_5')).toMatchObject({ x: 15.2, y: 7.8 });
      expect(ctx.log.entries()[0]).toMatchObject({
        label: 'Moved T5 to 15.20m, 7.80m',
        detail: 'Was at 14.65m, 7.80m',
        actor: 'human',
        undoable: true,
      });
      expect(ctx.floorPlan.undoStack()).toHaveLength(1);
    });

    it('undoes and redoes the move', () => {
      const ctx = setup();
      ctx.commands.moveTable('table_5', 15.2, 7.8);
      expect(ctx.commands.undo()).toMatchObject({ ok: true, label: 'Moved T5 to 15.20m, 7.80m' });
      expect(table(ctx, 'table_5').x).toBe(14.65);
      expect(ctx.floorPlan.canRedo()).toBe(true);
      expect(ctx.commands.redo()).toMatchObject({ ok: true, label: 'Moved T5 to 15.20m, 7.80m' });
      expect(table(ctx, 'table_5').x).toBe(15.2);
      expect(ctx.floorPlan.canRedo()).toBe(false);
    });

    it('records who acted: human and agent changes share one history', () => {
      const ctx = setup();
      ctx.commands.moveTable('table_5', 15.2, 7.8, 'agent');
      ctx.commands.seatAttendee('att_08', 'table_6', 'human');
      expect(ctx.log.entries().map((e) => e.actor)).toEqual(['human', 'agent']);
      expect(ctx.floorPlan.undoStack().map((e) => e.actor)).toEqual(['agent', 'human']);

      // A human can undo the agent's earlier move once their own step is undone.
      ctx.commands.undo('human');
      ctx.commands.undo('human');
      expect(table(ctx, 'table_5').x).toBe(14.65);
      expect(seatOf(ctx, 'att_08')).toBe('table_1');
    });

    it('logs Undid and Redid entries that name the original change and who made it', () => {
      const ctx = setup();
      ctx.commands.moveTable('table_5', 15.2, 7.8, 'agent');
      const undone = ctx.commands.undo('human');
      expect(undone).toMatchObject({ ok: true, changedBy: 'agent' });
      expect(ctx.log.entries()[0]).toMatchObject({
        label: 'Undid: Moved T5 to 15.20m, 7.80m',
        actor: 'human',
        detail: 'Original change by agent',
        undoable: false,
      });
      ctx.commands.redo('simulator');
      expect(ctx.log.entries()[0]).toMatchObject({
        label: 'Redid: Moved T5 to 15.20m, 7.80m',
        actor: 'simulator',
      });
    });

    it('fails cleanly when there is nothing to undo or redo', () => {
      const { commands, log } = setup();
      expect(commands.undo()).toMatchObject({ ok: false, code: 'NOTHING_TO_UNDO' });
      expect(commands.redo()).toMatchObject({ ok: false, code: 'NOTHING_TO_REDO' });
      expect(log.entries()).toEqual([]);
    });

    it('a new change after an undo discards the redo step', () => {
      const ctx = setup();
      ctx.commands.moveTable('table_5', 15.2, 7.8);
      ctx.commands.undo();
      ctx.commands.moveTable('table_5', 16, 7.8);
      expect(ctx.commands.redo()).toMatchObject({ ok: false, code: 'NOTHING_TO_REDO' });
    });

    it('treats a move to the same spot as a no-op with no history or log entry', () => {
      const ctx = setup();
      expect(ctx.commands.moveTable('table_5', 14.65, 7.8)).toMatchObject({
        ok: true,
        changed: false,
      });
      expect(ctx.floorPlan.canUndo()).toBe(false);
      expect(ctx.log.entries()).toEqual([]);
    });

    it('does not check pins (the canvas and tools do)', () => {
      const ctx = setup();
      expect(table(ctx, 'table_1').pinned).toBe(true);
      expect(ctx.commands.moveTable('table_1', 8, 4.4)).toMatchObject({ ok: true, changed: true });
    });

    it('reports unknown ids without touching history', () => {
      const ctx = setup();
      expect(ctx.commands.moveTable('table_99', 1, 1)).toMatchObject({
        ok: false,
        code: 'UNKNOWN_TABLE',
      });
      expect(ctx.commands.seatAttendee('att_99', 'table_1')).toMatchObject({
        ok: false,
        code: 'UNKNOWN_ATTENDEE',
      });
      expect(ctx.commands.seatAttendee('att_22', 'table_99')).toMatchObject({
        ok: false,
        code: 'UNKNOWN_TABLE',
      });
      expect(ctx.floorPlan.canUndo()).toBe(false);
      expect(ctx.log.entries()).toEqual([]);
    });
  });

  describe('adding and editing tables', () => {
    it('adds a table with the next id and a default label, and undoes it', () => {
      const ctx = setup();
      const result = ctx.commands.addTable(
        { shape: 'round', x: 10.004, y: 9, widthMeters: 2, heightMeters: 2, capacity: 8 },
        'agent',
      );
      expect(result).toMatchObject({
        ok: true,
        table: { id: 'table_7', label: 'T7', x: 10, pinned: false, isVipZone: false },
      });
      expect(ctx.floorPlan.tables()).toHaveLength(7);
      expect(labels(ctx)[0]).toBe('Added T7 at 10.00m, 9.00m');
      ctx.commands.undo();
      expect(ctx.floorPlan.tables()).toHaveLength(6);
    });

    it('refuses a 13th table', () => {
      const ctx = setup();
      const input = {
        shape: 'round',
        x: 10,
        y: 9,
        widthMeters: 2,
        heightMeters: 2,
        capacity: 6,
      } as const;
      for (let i = 0; i < 6; i++) expect(ctx.commands.addTable(input).ok).toBe(true);
      const refused = ctx.commands.addTable(input);
      expect(refused).toMatchObject({ ok: false, code: 'TABLE_LIMIT' });
      expect(ctx.floorPlan.tables()).toHaveLength(12);
    });

    it('updates fields, rounds sizes and names what changed', () => {
      const ctx = setup();
      const result = ctx.commands.updateTable(
        'table_3',
        { capacity: 8, widthMeters: 3.456 },
        'human',
      );
      expect(result).toMatchObject({
        ok: true,
        changed: true,
        table: { capacity: 8, widthMeters: 3.46 },
      });
      expect(labels(ctx)[0]).toBe('Edited T3: capacity, widthMeters');
      expect(ctx.commands.updateTable('table_3', { capacity: 8 })).toMatchObject({
        ok: true,
        changed: false,
      });
      expect(ctx.floorPlan.undoStack()).toHaveLength(1);
    });

    it('pins and unpins as an undoable step, and ignores a repeat', () => {
      const ctx = setup();
      expect(ctx.commands.setTablePinned('table_2', true)).toMatchObject({
        ok: true,
        changed: true,
      });
      expect(table(ctx, 'table_2').pinned).toBe(true);
      expect(labels(ctx)[0]).toBe('Pinned T2');
      expect(ctx.commands.setTablePinned('table_2', true)).toMatchObject({
        ok: true,
        changed: false,
      });
      ctx.commands.undo();
      expect(table(ctx, 'table_2').pinned).toBe(false);
    });
  });

  describe('removing tables', () => {
    it('unseats the guests in the same step and undo restores table and seats', () => {
      const ctx = setup();
      const result = ctx.commands.removeTable('table_6', 'human');
      expect(result).toMatchObject({ ok: true, unseatedCount: 2 });
      expect(ctx.floorPlan.tableById().has('table_6')).toBe(false);
      expect(seatOf(ctx, 'att_20')).toBeNull();
      expect(seatOf(ctx, 'att_21')).toBeNull();
      expect(ctx.floorPlan.undoStack()).toHaveLength(1);
      expect(labels(ctx)[0]).toBe('Removed T6 · Press & Community (2 guests unseated)');

      ctx.commands.undo();
      expect(ctx.floorPlan.tableById().has('table_6')).toBe(true);
      expect(seatOf(ctx, 'att_20')).toBe('table_6');
      expect(seatOf(ctx, 'att_21')).toBe('table_6');
    });

    it('clears the focus when the focused table is removed', () => {
      const ctx = setup();
      ctx.floorPlan.focus('table_6');
      ctx.commands.removeTable('table_6');
      expect(ctx.floorPlan.focusedTableId()).toBeNull();
    });

    it('removes unpinned tables but keeps pinned ones and those hosting a pinned guest', () => {
      const ctx = setup();
      ctx.commands.setAttendeePinned('att_20', true);
      const result = ctx.commands.clearUnpinnedTables('agent');
      expect(result).toMatchObject({
        ok: true,
        changed: true,
        removedTableIds: ['table_2', 'table_3', 'table_4', 'table_5'],
        keptTableIds: ['table_1', 'table_6'],
      });
      expect(ctx.floorPlan.tables().map((t) => t.id)).toEqual(['table_1', 'table_6']);
      expect(seatOf(ctx, 'att_20')).toBe('table_6');
      expect(seatOf(ctx, 'att_09')).toBeNull();
      expect(seatOf(ctx, 'att_01')).toBe('table_1');
      expect(labels(ctx)[0]).toBe('Cleared 4 unpinned tables');
      expect(ctx.floorPlan.undoStack().at(-1)).toMatchObject({ actor: 'agent' });

      ctx.commands.undo();
      expect(ctx.floorPlan.tables()).toHaveLength(6);
      expect(seatOf(ctx, 'att_09')).toBe('table_2');
    });

    it('does nothing when no table can be cleared', () => {
      const ctx = setup();
      ctx.commands.clearUnpinnedTables();
      const again = ctx.commands.clearUnpinnedTables();
      expect(again).toMatchObject({ ok: true, changed: false, removedTableIds: [] });
      expect(ctx.floorPlan.undoStack()).toHaveLength(1);
    });
  });

  describe('seating', () => {
    it('describes seating, moving and unseating in plain words', () => {
      const ctx = setup();
      ctx.commands.seatAttendee('att_22', 'table_2');
      ctx.commands.seatAttendee('att_22', 'table_5');
      ctx.commands.seatAttendee('att_22', null);
      expect(labels(ctx)).toEqual([
        'Unseated Maya Lin from T5 · Partner Showcase',
        'Moved Maya Lin from T2 to T5 · Partner Showcase',
        'Seated Maya Lin at T2 · Founders VIP',
      ]);
      expect(seatOf(ctx, 'att_22')).toBeNull();
    });

    it('treats seating at the current table as a no-op', () => {
      const ctx = setup();
      expect(ctx.commands.seatAttendee('att_09', 'table_2')).toMatchObject({
        ok: true,
        changed: false,
      });
      expect(ctx.floorPlan.canUndo()).toBe(false);
    });

    it('records a seating change in the shared history and undoes it', () => {
      const ctx = setup();
      ctx.commands.seatAttendee('att_08', 'table_6', 'agent');
      expect(ctx.analysis.issueCount()).toBe(3);
      ctx.commands.undo();
      expect(seatOf(ctx, 'att_08')).toBe('table_1');
      expect(ctx.analysis.issueCount()).toBe(4);
    });

    it('keeps attendees enrolled after a snapshot where they are when undoing', () => {
      const ctx = setup();
      ctx.commands.moveTable('table_5', 15.2, 7.8);
      ctx.roster.addAttendee({
        id: 'att_25',
        firstName: 'Nia',
        lastName: 'Adeyemi',
        company: 'Lumen Labs',
        role: 'Designer',
        isVip: false,
        dietaryOption: 'none',
        tags: [],
        tableId: 'table_3',
        pinned: false,
      });
      ctx.commands.undo();
      expect(seatOf(ctx, 'att_25')).toBe('table_3');
    });

    it('logs attendee pins without adding an undo step', () => {
      const ctx = setup();
      expect(ctx.commands.setAttendeePinned('att_09', true, 'human')).toMatchObject({
        ok: true,
        changed: true,
      });
      expect(ctx.roster.byId().get('att_09')?.pinned).toBe(true);
      expect(ctx.log.entries()[0]).toMatchObject({ label: 'Pinned Rohan Mehta', undoable: false });
      expect(ctx.floorPlan.canUndo()).toBe(false);
      expect(ctx.commands.setAttendeePinned('att_09', true)).toMatchObject({
        ok: true,
        changed: false,
      });
    });

    it('applies a seating plan as a single history entry with its rationale in the log', () => {
      const ctx = setup();
      const plan = planAutoSeating(
        {
          tables: ctx.floorPlan.tables(),
          attendees: ctx.roster.attendees(),
          rules: ctx.roster.rules(),
        },
        { groupByDietary: false },
      );
      expect(plan.assignments).toHaveLength(3);

      const result = ctx.commands.applySeatingPlan(plan.assignments, 'agent');
      expect(result).toMatchObject({ ok: true, changed: true, appliedCount: 3, skippedCount: 0 });
      expect(ctx.roster.unassigned()).toHaveLength(0);
      expect(ctx.floorPlan.undoStack()).toHaveLength(1);
      expect(ctx.log.entries()).toHaveLength(1);
      expect(ctx.log.entries()[0].label).toBe('Applied seating plan: seated 3 guests');
      expect(ctx.log.entries()[0].detail).toContain('Maya Lin → T2: ');

      ctx.commands.undo();
      expect(ctx.roster.unassigned().map((a) => a.id)).toEqual(['att_22', 'att_23', 'att_24']);
    });

    it('skips plan entries for unknown attendees or tables and counts them', () => {
      const ctx = setup();
      const result = ctx.commands.applySeatingPlan([
        { attendeeId: 'att_22', tableId: 'table_2', rationale: 'ok' },
        { attendeeId: 'att_99', tableId: 'table_2', rationale: 'ghost' },
        { attendeeId: 'att_23', tableId: 'table_99', rationale: 'ghost table' },
      ]);
      expect(result).toMatchObject({ ok: true, appliedCount: 1, skippedCount: 2 });
      expect(seatOf(ctx, 'att_22')).toBe('table_2');
      expect(seatOf(ctx, 'att_23')).toBeNull();
      expect(ctx.commands.applySeatingPlan([])).toMatchObject({ ok: true, changed: false });
      expect(ctx.floorPlan.undoStack()).toHaveLength(1);
    });
  });

  describe('quick fixes', () => {
    it('applies a move_table fix', () => {
      const ctx = setup();
      const result = ctx.commands.applyQuickFix(
        { kind: 'move_table', tableId: 'table_5', x: 15.2, y: 7.8 },
        'human',
      );
      expect(result).toMatchObject({ ok: true, changed: true });
      expect(table(ctx, 'table_5').x).toBe(15.2);
      expect(ctx.analysis.issues().map((v) => v.code)).not.toContain('INSUFFICIENT_WALKWAY');
    });

    it('applies a seat_attendee fix', () => {
      const ctx = setup();
      const result = ctx.commands.applyQuickFix(
        { kind: 'seat_attendee', attendeeId: 'att_15', tableId: 'table_3' },
        'human',
      );
      expect(result).toMatchObject({ ok: true, changed: true });
      expect(seatOf(ctx, 'att_15')).toBe('table_3');
      expect(ctx.analysis.issues().map((v) => v.code)).not.toContain('SEAT_TOGETHER_BROKEN');
    });

    it('clears the seed in exactly four first-fix applications', () => {
      const ctx = setup();
      let applied = 0;
      while (!ctx.analysis.isClear() && applied < 10) {
        const fix = ctx.analysis.issues()[0].quickFix;
        expect(fix).toBeDefined();
        ctx.commands.applyQuickFix(fix!, 'human');
        applied++;
      }
      expect(applied).toBe(4);
      expect(ctx.analysis.issueCount()).toBe(0);
      expect(ctx.floorPlan.undoStack()).toHaveLength(4);
    });
  });

  describe('restoreSeed', () => {
    it('brings back the four seed issues, the rules and forgets the history', () => {
      const ctx = setup();
      ctx.commands.applyQuickFix({ kind: 'move_table', tableId: 'table_5', x: 15.2, y: 7.8 });
      ctx.commands.removeTable('table_6', 'agent');
      ctx.roster.setRules([]);
      ctx.floorPlan.focus('table_2');

      const result = ctx.commands.restoreSeed('human');
      expect(result).toMatchObject({ ok: true });
      expect(ctx.analysis.issueCount()).toBe(4);
      expect(ctx.floorPlan.tables()).toHaveLength(6);
      expect(ctx.roster.rules()).toHaveLength(3);
      expect(ctx.floorPlan.canUndo()).toBe(false);
      expect(ctx.floorPlan.canRedo()).toBe(false);
      expect(ctx.floorPlan.focusedTableId()).toBe('table_2');
      expect(ctx.log.entries()[0]).toMatchObject({
        label: 'Restored the Summit Gala 2026 scenario',
        actor: 'human',
        undoable: false,
      });
    });
  });

  describe('addPairingRule', () => {
    const input = {
      type: 'keep_apart',
      attendeeIdA: 'att_12',
      attendeeIdB: 'att_13',
      reason: ' Share a manager ',
    } as const;

    it('adds the next numbered rule and logs it without an undo step', () => {
      const ctx = setup();

      const result = ctx.commands.addPairingRule(input, 'agent');

      expect(result).toEqual({
        ok: true,
        changed: true,
        rule: {
          id: 'rule_04',
          type: 'keep_apart',
          attendeeIds: ['att_12', 'att_13'],
          reason: 'Share a manager',
        },
      });
      expect(ctx.roster.rules().map((rule) => rule.id)).toEqual([
        'rule_01',
        'rule_02',
        'rule_03',
        'rule_04',
      ]);
      expect(ctx.floorPlan.canUndo()).toBe(false);
      expect(ctx.log.entries()[0]).toEqual(
        expect.objectContaining({
          actor: 'agent',
          label: 'Added a rule: keep apart Hannah Kim and Arjun Patel',
          detail: 'Share a manager',
          undoable: false,
        }),
      );
    });

    it('numbers after the highest id even when a rule was removed', () => {
      const ctx = setup();
      ctx.roster.setRules(ctx.roster.rules().filter((rule) => rule.id !== 'rule_02'));

      expect(ctx.commands.addPairingRule(input)).toMatchObject({ rule: { id: 'rule_04' } });
    });

    it('refuses an unknown attendee and changes nothing', () => {
      const ctx = setup();

      expect(ctx.commands.addPairingRule({ ...input, attendeeIdB: 'att_99' })).toEqual({
        ok: false,
        code: 'UNKNOWN_ATTENDEE',
        message: 'No attendee with id "att_99".',
      });
      expect(ctx.roster.rules()).toHaveLength(3);
      expect(ctx.log.entries()).toHaveLength(0);
    });
  });
  describe('enrollAttendee', () => {
    const input = {
      firstName: ' Priya ',
      lastName: 'Nair',
      company: 'Northwind Labs',
      role: 'Product Lead',
      dietaryOption: 'vegetarian',
      isVip: true,
      tags: ['Speaker'],
    } as const;

    it('adds the next numbered guest, unseated and unpinned, and logs it without an undo step', () => {
      const ctx = setup();

      const result = ctx.commands.enrollAttendee({ ...input, tags: [...input.tags] }, 'agent');

      expect(result).toEqual({
        ok: true,
        changed: true,
        attendee: {
          id: 'att_25',
          firstName: 'Priya',
          lastName: 'Nair',
          company: 'Northwind Labs',
          role: 'Product Lead',
          dietaryOption: 'vegetarian',
          isVip: true,
          tags: ['Speaker'],
          tableId: null,
          pinned: false,
        },
      });
      expect(ctx.roster.attendees()).toHaveLength(25);
      expect(ctx.roster.unassigned()).toHaveLength(4);
      expect(ctx.floorPlan.canUndo()).toBe(false);
      expect(ctx.log.entries()[0]).toEqual(
        expect.objectContaining({
          actor: 'agent',
          label: 'Enrolled Priya Nair',
          detail: 'Northwind Labs · Product Lead',
          undoable: false,
        }),
      );
    });

    it('numbers after the highest id even when a guest was removed', () => {
      const ctx = setup();
      ctx.roster.setAttendees(ctx.roster.attendees().filter((a) => a.id !== 'att_10'));

      expect(ctx.commands.enrollAttendee({ ...input, tags: ['General'] })).toMatchObject({
        attendee: { id: 'att_25' },
      });
    });

    it('does not share the tags array with the caller', () => {
      const ctx = setup();
      const tags = ['General'];

      ctx.commands.enrollAttendee({ ...input, tags });
      tags.push('Changed');

      expect(ctx.roster.byId().get('att_25')?.tags).toEqual(['General']);
    });
  });
});
