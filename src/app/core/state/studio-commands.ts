import { Service, inject } from '@angular/core';
import type { Actor } from '../domain/access-policy';
import {
  fullName,
  type Attendee,
  type PairingRule,
  type PairingRuleType,
} from '../domain/attendee';
import { MAX_TABLES, type QuickFix, type TableNode, type TableShape } from '../domain/venue';
import type { SeatingAssignment } from '../engine/auto-seating';
import { fmtM, round2 } from '../engine/geometry';
import { ActivityLog } from './activity-log';
import { AttendeeStore } from './attendee-store';
import { CLOCK } from './clock';
import { FloorPlanStore, type LayoutSnapshot } from './floor-plan-store';
import { createSeedScenario, SEED_SCENARIO_NAME } from './seed-scenario';

export type CommandErrorCode =
  'UNKNOWN_TABLE' | 'UNKNOWN_ATTENDEE' | 'TABLE_LIMIT' | 'NOTHING_TO_UNDO' | 'NOTHING_TO_REDO';

export interface CommandFailure {
  ok: false;
  code: CommandErrorCode;
  message: string;
}

/** `changed: false` means the request was already true: nothing moved, no history step, no log entry. */
export type CommandResult<T extends object = object> =
  ({ ok: true; changed: boolean } & T) | CommandFailure;

export interface NewTableInput {
  /** Defaults to `T{n}`. */
  label?: string;
  shape: TableShape;
  x: number;
  y: number;
  widthMeters: number;
  heightMeters: number;
  capacity: number;
  isVipZone?: boolean;
}

/** What an enrollment supplies; the command adds the id, no table and no pin. */
export type NewAttendeeInput = Pick<
  Attendee,
  'firstName' | 'lastName' | 'company' | 'role' | 'dietaryOption' | 'isVip' | 'tags'
>;

/** Fields `updateTable` may change. Position has `moveTable`, the lock has `setTablePinned`. */
export type TablePatch = Partial<
  Pick<
    TableNode,
    'label' | 'shape' | 'x' | 'y' | 'widthMeters' | 'heightMeters' | 'capacity' | 'isVipZone'
  >
>;

/** `T5 · Partner Showcase` → `T5`. */
const shortLabel = (table: Pick<TableNode, 'label'>): string => table.label.split(' · ')[0];

const plural = (n: number, word: string): string => `${n} ${n === 1 ? word : `${word}s`}`;

const failure = (code: CommandErrorCode, message: string): CommandFailure => ({
  ok: false,
  code,
  message,
});

const POSITION_TEXT = (x: number, y: number): string => `${fmtM(x)}, ${fmtM(y)}`;

/**
 * The only write API for layout and seating (D13). Humans, tools and the simulator all call it, each
 * passing who is acting. Every change that can be undone records one step in the shared history and
 * one entry in the activity log.
 */
@Service()
export class StudioCommands {
  private readonly floorPlan = inject(FloorPlanStore);
  private readonly roster = inject(AttendeeStore);
  private readonly log = inject(ActivityLog);
  private readonly clock = inject(CLOCK);

  // Tables ------------------------------------------------------------------------------------

  /** Moves a table. It does not check pins: the canvas and the tools each enforce them once. */
  moveTable(
    tableId: string,
    x: number,
    y: number,
    by: Actor = 'human',
  ): CommandResult<{ table: TableNode }> {
    const table = this.floorPlan.tableById().get(tableId);
    if (!table) return this.unknownTable(tableId);
    const next = { ...table, x: round2(x), y: round2(y) };
    if (next.x === table.x && next.y === table.y) return { ok: true, changed: false, table };

    this.commit(
      by,
      `Moved ${shortLabel(table)} to ${POSITION_TEXT(next.x, next.y)}`,
      () => {
        this.replaceTable(next);
      },
      `Was at ${POSITION_TEXT(table.x, table.y)}`,
    );
    return { ok: true, changed: true, table: next };
  }

  addTable(input: NewTableInput, by: Actor = 'human'): CommandResult<{ table: TableNode }> {
    const tables = this.floorPlan.tables();
    if (tables.length >= MAX_TABLES) {
      return failure('TABLE_LIMIT', `The room already has the maximum of ${MAX_TABLES} tables.`);
    }
    const number = this.nextTableNumber(tables);
    const table: TableNode = {
      id: `table_${number}`,
      label: input.label?.trim() || `T${number}`,
      shape: input.shape,
      x: round2(input.x),
      y: round2(input.y),
      widthMeters: round2(input.widthMeters),
      heightMeters: round2(input.heightMeters),
      capacity: input.capacity,
      isVipZone: input.isVipZone ?? false,
      pinned: false,
    };
    this.commit(by, `Added ${table.label} at ${POSITION_TEXT(table.x, table.y)}`, () => {
      this.floorPlan.setTables([...tables, table]);
    });
    return { ok: true, changed: true, table };
  }

  updateTable(
    tableId: string,
    patch: TablePatch,
    by: Actor = 'human',
  ): CommandResult<{ table: TableNode }> {
    const table = this.floorPlan.tableById().get(tableId);
    if (!table) return this.unknownTable(tableId);

    const next: TableNode = { ...table, ...patch };
    for (const key of ['x', 'y', 'widthMeters', 'heightMeters'] as const)
      next[key] = round2(next[key]);
    const changedFields = (Object.keys(patch) as Array<keyof TablePatch>).filter(
      (key) => next[key] !== table[key],
    );
    if (changedFields.length === 0) return { ok: true, changed: false, table };

    this.commit(by, `Edited ${shortLabel(table)}: ${changedFields.join(', ')}`, () => {
      this.replaceTable(next);
    });
    return { ok: true, changed: true, table: next };
  }

  /** Removes a table and unseats its guests in the same step, so one undo brings both back. */
  removeTable(
    tableId: string,
    by: Actor = 'human',
  ): CommandResult<{ table: TableNode; unseatedCount: number }> {
    const table = this.floorPlan.tableById().get(tableId);
    if (!table) return this.unknownTable(tableId);
    const guests = this.roster.occupancy().get(tableId)?.length ?? 0;
    const label =
      guests > 0
        ? `Removed ${table.label} (${plural(guests, 'guest')} unseated)`
        : `Removed ${table.label}`;

    this.commit(by, label, () => {
      this.floorPlan.setTables(this.floorPlan.tables().filter((t) => t.id !== tableId));
      this.unseatFrom(new Set([tableId]));
    });
    return { ok: true, changed: true, table, unseatedCount: guests };
  }

  setTablePinned(
    tableId: string,
    pinned: boolean,
    by: Actor = 'human',
  ): CommandResult<{ table: TableNode }> {
    const table = this.floorPlan.tableById().get(tableId);
    if (!table) return this.unknownTable(tableId);
    if (table.pinned === pinned) return { ok: true, changed: false, table };

    const next = { ...table, pinned };
    this.commit(by, `${pinned ? 'Pinned' : 'Unpinned'} ${shortLabel(table)}`, () => {
      this.replaceTable(next);
    });
    return { ok: true, changed: true, table: next };
  }

  /**
   * Removes every unpinned table except those that host a pinned guest, and unseats the guests of
   * the removed tables, all as one step.
   */
  clearUnpinnedTables(
    by: Actor = 'human',
  ): CommandResult<{ removedTableIds: string[]; keptTableIds: string[] }> {
    const tables = this.floorPlan.tables();
    const hostsPinnedGuest = new Set(
      this.roster
        .attendees()
        .filter((a) => a.pinned && a.tableId !== null)
        .map((a) => a.tableId),
    );
    const removed = tables.filter((t) => !t.pinned && !hostsPinnedGuest.has(t.id));
    const keptTableIds = tables.filter((t) => !removed.includes(t)).map((t) => t.id);
    if (removed.length === 0)
      return { ok: true, changed: false, removedTableIds: [], keptTableIds };

    const removedIds = new Set(removed.map((t) => t.id));
    this.commit(
      by,
      `Cleared ${plural(removed.length, 'unpinned table')}`,
      () => {
        this.floorPlan.setTables(tables.filter((t) => !removedIds.has(t.id)));
        this.unseatFrom(removedIds);
      },
      `Removed ${removed.map(shortLabel).join(', ')}. Kept ${keptTableIds.map((id) => shortLabel(this.tableOrId(id))).join(', ') || 'none'}.`,
    );
    return { ok: true, changed: true, removedTableIds: [...removedIds], keptTableIds };
  }

  // Seating -----------------------------------------------------------------------------------

  /** Seats an attendee at `tableId`, or unseats them when `tableId` is `null`. */
  seatAttendee(
    attendeeId: string,
    tableId: string | null,
    by: Actor = 'human',
  ): CommandResult<{ attendee: Attendee; fromTableId: string | null; toTableId: string | null }> {
    const attendee = this.roster.byId().get(attendeeId);
    if (!attendee) return this.unknownAttendee(attendeeId);
    const target = tableId === null ? null : (this.floorPlan.tableById().get(tableId) ?? null);
    if (tableId !== null && !target) return this.unknownTable(tableId);

    const fromTableId = attendee.tableId;
    const toTableId = tableId;
    if (fromTableId === toTableId) {
      return { ok: true, changed: false, attendee, fromTableId, toTableId };
    }

    const name = fullName(attendee);
    let label: string;
    if (target === null) label = `Unseated ${name} from ${this.tableOrId(fromTableId).label}`;
    else if (fromTableId === null) label = `Seated ${name} at ${target.label}`;
    else label = `Moved ${name} from ${shortLabel(this.tableOrId(fromTableId))} to ${target.label}`;

    const next = { ...attendee, tableId: toTableId };
    this.commit(by, label, () => {
      this.roster.setAttendees(
        this.roster.attendees().map((a) => (a.id === attendeeId ? next : a)),
      );
    });
    return { ok: true, changed: true, attendee: next, fromTableId, toTableId };
  }

  /**
   * Locks or unlocks an attendee. The undo history only restores tables and seats, so this is logged
   * but is not an undo step.
   */
  setAttendeePinned(
    attendeeId: string,
    pinned: boolean,
    by: Actor = 'human',
  ): CommandResult<{ attendee: Attendee }> {
    const attendee = this.roster.byId().get(attendeeId);
    if (!attendee) return this.unknownAttendee(attendeeId);
    if (attendee.pinned === pinned) return { ok: true, changed: false, attendee };

    const next = { ...attendee, pinned };
    this.roster.setAttendees(this.roster.attendees().map((a) => (a.id === attendeeId ? next : a)));
    this.log.append({
      actor: by,
      label: `${pinned ? 'Pinned' : 'Unpinned'} ${fullName(attendee)}`,
      undoable: false,
    });
    return { ok: true, changed: true, attendee: next };
  }

  /**
   * Commits a whole seating plan as one step. Assignments that name an unknown attendee or table are
   * skipped and counted; callers decide beforehand whether a plan is still valid (D15).
   */
  applySeatingPlan(
    assignments: readonly SeatingAssignment[],
    by: Actor = 'human',
  ): CommandResult<{ appliedCount: number; skippedCount: number }> {
    const byId = this.roster.byId();
    const tableById = this.floorPlan.tableById();
    const valid = assignments.filter((a) => byId.has(a.attendeeId) && tableById.has(a.tableId));
    const skippedCount = assignments.length - valid.length;
    if (valid.length === 0) return { ok: true, changed: false, appliedCount: 0, skippedCount };

    const tableOf = new Map(valid.map((a) => [a.attendeeId, a.tableId]));
    const detail = valid
      .map((a) => {
        const attendee = byId.get(a.attendeeId) as Attendee;
        const table = tableById.get(a.tableId) as TableNode;
        return `${fullName(attendee)} → ${shortLabel(table)}: ${a.rationale}`;
      })
      .join('\n');
    this.commit(
      by,
      `Applied seating plan: seated ${plural(valid.length, 'guest')}`,
      () => {
        this.roster.setAttendees(
          this.roster
            .attendees()
            .map((a) => (tableOf.has(a.id) ? { ...a, tableId: tableOf.get(a.id) ?? null } : a)),
        );
      },
      detail,
    );
    return { ok: true, changed: true, appliedCount: valid.length, skippedCount };
  }

  /**
   * Adds a pairing rule with the next id (`rule_04`). Rules are not part of the undo snapshot, so
   * this is logged but is not an undo step. Callers check for duplicates and contradictions first.
   */
  addPairingRule(
    input: { type: PairingRuleType; attendeeIdA: string; attendeeIdB: string; reason: string },
    by: Actor = 'human',
  ): CommandResult<{ rule: PairingRule }> {
    const first = this.roster.byId().get(input.attendeeIdA);
    if (!first) return this.unknownAttendee(input.attendeeIdA);
    const second = this.roster.byId().get(input.attendeeIdB);
    if (!second) return this.unknownAttendee(input.attendeeIdB);

    const numbers = this.roster
      .rules()
      .map((r) => /^rule_(\d+)$/.exec(r.id)?.[1])
      .filter((n) => n !== undefined)
      .map(Number);
    const next = (numbers.length > 0 ? Math.max(...numbers) : this.roster.rules().length) + 1;
    const rule: PairingRule = {
      id: `rule_${String(next).padStart(2, '0')}`,
      type: input.type,
      attendeeIds: [first.id, second.id],
      reason: input.reason.trim(),
    };
    this.roster.addRule(rule);
    this.log.append({
      actor: by,
      label: `Added a rule: ${input.type === 'keep_apart' ? 'keep apart' : 'seat together'} ${fullName(first)} and ${fullName(second)}`,
      detail: rule.reason,
      undoable: false,
    });
    return { ok: true, changed: true, rule };
  }

  /**
   * Adds a guest to the roster with the next id (`att_25`), unseated and unpinned. Guests are not
   * part of the undo snapshot, so this is logged but is not an undo step. Callers check for
   * duplicates first.
   */
  enrollAttendee(
    input: NewAttendeeInput,
    by: Actor = 'human',
  ): CommandResult<{ attendee: Attendee }> {
    const numbers = this.roster
      .attendees()
      .map((a) => /^att_(\d+)$/.exec(a.id)?.[1])
      .filter((n) => n !== undefined)
      .map(Number);
    const next = (numbers.length > 0 ? Math.max(...numbers) : this.roster.attendees().length) + 1;
    const attendee: Attendee = {
      id: `att_${String(next).padStart(2, '0')}`,
      firstName: input.firstName.trim(),
      lastName: input.lastName.trim(),
      company: input.company.trim(),
      role: input.role.trim(),
      dietaryOption: input.dietaryOption,
      isVip: input.isVip,
      tags: [...input.tags],
      tableId: null,
      pinned: false,
    };
    this.roster.addAttendee(attendee);
    this.log.append({
      actor: by,
      label: `Enrolled ${fullName(attendee)}`,
      detail: `${attendee.company} · ${attendee.role}`,
      undoable: false,
    });
    return { ok: true, changed: true, attendee };
  }

  /** Applies the machine-readable version of a suggested fix (D23). */
  applyQuickFix(fix: QuickFix, by: Actor = 'human'): CommandResult<object> {
    return fix.kind === 'move_table'
      ? this.moveTable(fix.tableId, fix.x, fix.y, by)
      : this.seatAttendee(fix.attendeeId, fix.tableId, by);
  }

  // Scenario and history ----------------------------------------------------------------------

  /** Puts the Summit Gala 2026 data back (venue, tables, guests, rules) and forgets the undo history. */
  restoreSeed(by: Actor = 'human'): CommandResult<object> {
    const seed = createSeedScenario(this.clock.now());
    this.floorPlan.setVenueAndFixtures(seed.venue, seed.fixtures);
    this.floorPlan.setTables(seed.tables);
    this.roster.setAttendees(seed.attendees);
    this.roster.setRules(seed.rules);
    this.floorPlan.clearHistory();
    this.log.append({
      actor: by,
      label: `Restored the ${SEED_SCENARIO_NAME} scenario`,
      undoable: false,
    });
    return { ok: true, changed: true };
  }

  undo(by: Actor = 'human'): CommandResult<{ label: string; changedBy: Actor }> {
    const entry = this.floorPlan.takeUndo(this.snapshot());
    if (!entry) return failure('NOTHING_TO_UNDO', 'There is nothing to undo.');
    this.restore(entry.snapshot);
    this.log.append({
      actor: by,
      label: `Undid: ${entry.label}`,
      detail: `Original change by ${entry.actor}`,
      undoable: false,
    });
    return { ok: true, changed: true, label: entry.label, changedBy: entry.actor };
  }

  redo(by: Actor = 'human'): CommandResult<{ label: string; changedBy: Actor }> {
    const entry = this.floorPlan.takeRedo(this.snapshot());
    if (!entry) return failure('NOTHING_TO_REDO', 'There is nothing to redo.');
    this.restore(entry.snapshot);
    this.log.append({
      actor: by,
      label: `Redid: ${entry.label}`,
      detail: `Original change by ${entry.actor}`,
      undoable: false,
    });
    return { ok: true, changed: true, label: entry.label, changedBy: entry.actor };
  }

  // Internals ---------------------------------------------------------------------------------

  /** Records the pre-change state, applies the change, then logs it. */
  private commit(by: Actor, label: string, apply: () => void, detail?: string): void {
    this.floorPlan.pushHistory(this.snapshot(), { actor: by, label });
    apply();
    this.log.append({ actor: by, label, ...(detail ? { detail } : {}), undoable: true });
  }

  private snapshot(): LayoutSnapshot {
    const seating = Object.fromEntries(this.roster.attendees().map((a) => [a.id, a.tableId]));
    return this.floorPlan.snapshot(seating);
  }

  /** Restores tables and seats. Attendees added after the snapshot keep their current seat. */
  private restore(snapshot: LayoutSnapshot): void {
    this.floorPlan.setTables(snapshot.tables);
    this.roster.setAttendees(
      this.roster
        .attendees()
        .map((a) => (a.id in snapshot.seating ? { ...a, tableId: snapshot.seating[a.id] } : a)),
    );
  }

  private replaceTable(next: TableNode): void {
    this.floorPlan.setTables(this.floorPlan.tables().map((t) => (t.id === next.id ? next : t)));
  }

  private unseatFrom(tableIds: ReadonlySet<string>): void {
    this.roster.setAttendees(
      this.roster
        .attendees()
        .map((a) => (a.tableId !== null && tableIds.has(a.tableId) ? { ...a, tableId: null } : a)),
    );
  }

  /** The table, or a stand-in carrying only the id when it no longer exists. */
  private tableOrId(tableId: string | null): Pick<TableNode, 'label'> {
    return {
      label: (tableId && this.floorPlan.tableById().get(tableId)?.label) || tableId || 'no table',
    };
  }

  private nextTableNumber(tables: readonly TableNode[]): number {
    const numbers = tables
      .map((t) => /^table_(\d+)$/.exec(t.id)?.[1])
      .filter((n) => n !== undefined)
      .map(Number);
    return (numbers.length > 0 ? Math.max(...numbers) : tables.length) + 1;
  }

  private unknownTable(tableId: string): CommandFailure {
    return failure('UNKNOWN_TABLE', `No table with id "${tableId}".`);
  }

  private unknownAttendee(attendeeId: string): CommandFailure {
    return failure('UNKNOWN_ATTENDEE', `No attendee with id "${attendeeId}".`);
  }
}
