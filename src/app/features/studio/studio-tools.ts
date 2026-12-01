import { inject, type WebMcpToolDescriptor } from '@angular/core';
import type { z } from 'zod';
import { fullName, type Attendee } from '../../core/domain/attendee';
import { MAX_TABLES, type RuleViolation, type TableNode } from '../../core/domain/venue';
import {
  planAutoSeating,
  UNPLACEABLE_REASON,
  type SeatingAssignment,
  type SeatingPlan,
} from '../../core/engine/auto-seating';
import { EPS, fmtM, legalCenterRange, round2 } from '../../core/engine/geometry';
import { occupancyMap, openSeats } from '../../core/engine/layout-rules';
import { ActivityPulseStore } from '../../core/state/activity-pulse-store';
import { AttendeeStore } from '../../core/state/attendee-store';
import { FloorPlanStore } from '../../core/state/floor-plan-store';
import { LayoutAnalysis } from '../../core/state/layout-analysis';
import { SEED_SCENARIO_NAME } from '../../core/state/seed-scenario';
import { StudioCommands, type TablePatch } from '../../core/state/studio-commands';
import { defineVgTool } from '../../core/webmcp/define-tool';
import { toolAnnotations } from '../../core/webmcp/tool-catalog';
import type { ApprovalSpec, ToolContext, VgToolSpec } from '../../core/webmcp/tool-guard';
import {
  AddFloorTableInput,
  AddFloorTableOutput,
  EditFocusedTableInput,
  EditFocusedTableOutput,
  ProposeAutoSeatingInput,
  ProposeAutoSeatingOutput,
  RepositionTableInput,
  RepositionTableOutput,
  ResetVenueLayoutInput,
  ResetVenueLayoutOutput,
  SeatAttendeeInput,
  SeatAttendeeOutput,
} from '../../core/webmcp/tool-schemas';

type EditInput = z.infer<typeof EditFocusedTableInput>;
type EditOutput = z.infer<typeof EditFocusedTableOutput>;
type RepositionInput = z.infer<typeof RepositionTableInput>;
type RepositionOutput = z.infer<typeof RepositionTableOutput>;
type AddTableInput = z.infer<typeof AddFloorTableInput>;
type AddTableOutput = z.infer<typeof AddFloorTableOutput>;
type SeatInput = z.infer<typeof SeatAttendeeInput>;
type SeatOutput = z.infer<typeof SeatAttendeeOutput>;
type AutoSeatingInput = z.infer<typeof ProposeAutoSeatingInput>;
type AutoSeatingOutput = z.infer<typeof ProposeAutoSeatingOutput>;
type ResetInput = z.infer<typeof ResetVenueLayoutInput>;
type ResetOutput = z.infer<typeof ResetVenueLayoutOutput>;

/** The table an organizer approved for removal, keyed by the call, so a later focus change cannot redirect it. */
const approvedRemovals = new WeakMap<ToolContext, string>();

/** `T5 · Partner Showcase` → `T5`. */
const shortLabel = (table: Pick<TableNode, 'label'>): string => table.label.split(' · ')[0];

const plural = (n: number, word: string): string => `${n} ${n === 1 ? word : `${word}s`}`;

function blocked(tableId: string, message: string): EditOutput {
  return { success: false, tableId, status: 'blocked', message };
}

/** Up to three names, then a count, so a refusal stays short. */
function nameList(attendees: readonly Attendee[]): string {
  const names = attendees.slice(0, 3).map(fullName);
  const rest = attendees.length - names.length;
  return rest > 0 ? `${names.join(', ')} and ${rest} more` : names.join(', ');
}

/**
 * Looks at the table that is focused right now and applies the rules that hold for every call: it must
 * exist, it must not be pinned, a removal must not unseat a pinned guest, and the capacity may not drop
 * below the number of guests. Runs inside an injection context.
 */
function inspectTarget(
  args: EditInput,
): { table: TableNode; guests: readonly Attendee[] } | { refusal: EditOutput } {
  const table = inject(FloorPlanStore).focusedTable();
  if (!table) {
    return {
      refusal: blocked(
        '',
        'No table is focused. Ask the organizer to click a table on the floor plan, then call again.',
      ),
    };
  }
  if (table.pinned) {
    return {
      refusal: blocked(
        table.id,
        `Table "${table.id}" is pinned by the organizer. Ask them to unlock it in the table inspector first.`,
      ),
    };
  }

  const guests = inject(AttendeeStore).occupancy().get(table.id) ?? [];
  if (args.remove === true) {
    const pinnedGuests = guests.filter((guest) => guest.pinned);
    if (pinnedGuests.length > 0) {
      return {
        refusal: blocked(
          table.id,
          `Cannot remove "${table.id}": pinned attendees sit here (${nameList(pinnedGuests)}). Ask the organizer to unpin them first.`,
        ),
      };
    }
  } else if (args.capacity !== undefined && args.capacity < guests.length) {
    return {
      refusal: blocked(
        table.id,
        `${guests.length} attendees are seated; capacity must be at least ${guests.length}.`,
      ),
    };
  }
  return { table, guests };
}

function describeEdits(patch: TablePatch): string {
  const parts: string[] = [];
  if (patch.label !== undefined) parts.push(`label "${patch.label}"`);
  if (patch.capacity !== undefined) parts.push(`capacity ${patch.capacity}`);
  if (patch.isVipZone !== undefined) parts.push(`VIP zone ${patch.isVipZone ? 'on' : 'off'}`);
  return parts.join(', ');
}

/**
 * `edit_focused_table`, the ephemeral tool (D11). `TableInspector` declares it while it is on screen,
 * so it exists only while exactly one table is focused. The handler reads the focus when it runs, never
 * the table that was focused when the tool was registered.
 */
export const EDIT_FOCUSED_TABLE_SPEC: VgToolSpec<EditInput, EditOutput> = {
  name: 'edit_focused_table',
  description:
    'Edits the table currently focused in the Floor Studio inspector: label, capacity or VIP zone, or removes it after organizer approval. Available while exactly one table is focused; pinned tables stay read-only.',
  minTier: 'floor_and_attendees',
  input: () => EditFocusedTableInput,
  output: EditFocusedTableOutput,
  annotations: toolAnnotations('edit_focused_table'),

  approval: (args, ctx) => {
    // Edits run straight away; only a removal asks the organizer.
    if (args.remove !== true) return null;
    const target = inspectTarget(args);
    if ('refusal' in target) return { early: target.refusal };

    const { table, guests } = target;
    approvedRemovals.set(ctx, table.id);
    return {
      headline: `Remove ${table.label}`,
      items: guests.map((guest) => ({ label: fullName(guest), detail: guest.company })),
      consequence:
        guests.length > 0
          ? `${table.label} leaves the floor and ${plural(guests.length, 'guest')} become unassigned. You can undo this afterwards.`
          : `${table.label} leaves the floor. You can undo this afterwards.`,
    };
  },

  handler: (args, ctx) => {
    const approvedId = approvedRemovals.get(ctx);
    if (approvedId !== undefined && approvedId !== inject(FloorPlanStore).focusedTableId()) {
      return blocked(
        approvedId,
        `The focused table changed while the organizer was deciding, so "${approvedId}" was not removed. Call again with the table focused.`,
      );
    }

    const target = inspectTarget(args);
    if ('refusal' in target) return target.refusal;
    const { table, guests } = target;
    const commands = inject(StudioCommands);

    if (args.remove === true) {
      const removed = commands.removeTable(table.id, ctx.actor);
      if (!removed.ok) return blocked(table.id, removed.message);
      return {
        success: true,
        tableId: table.id,
        status: 'removed',
        message:
          guests.length > 0
            ? `Removed ${table.label} and unassigned ${plural(guests.length, 'attendee')}.`
            : `Removed ${table.label}.`,
      };
    }

    const patch: TablePatch = {
      ...(args.label !== undefined ? { label: args.label } : {}),
      ...(args.capacity !== undefined ? { capacity: args.capacity } : {}),
      ...(args.isVipZone !== undefined ? { isVipZone: args.isVipZone } : {}),
    };
    const updated = commands.updateTable(table.id, patch, ctx.actor);
    if (!updated.ok) return blocked(table.id, updated.message);
    return {
      success: true,
      tableId: table.id,
      status: 'updated',
      message: updated.changed
        ? `Updated ${shortLabel(table)}: ${describeEdits(patch)}.`
        : `No change: ${shortLabel(table)} already has those values.`,
    };
  },

  pulse: (_args, out) => (out.success ? [out.tableId] : []),
  toast: (_args, out) =>
    out.status === 'removed'
      ? `Agent · edit_focused_table → removed ${out.tableId}`
      : `Agent · edit_focused_table → ${out.tableId} updated`,

  declinedResult: (note) => ({
    success: false,
    tableId: '',
    status: 'declined',
    message: note
      ? `Organizer declined removing the table. Note: "${note}"`
      : 'Organizer declined removing the table.',
  }),
  cancelledResult: () => ({
    success: false,
    tableId: '',
    status: 'cancelled',
    message: 'The request was cancelled before the table was removed. No change was made.',
  }),
};

// Shared helpers for the route tools ------------------------------------------------------------

/** Ids listed in a refusal stop here, so a message stays short. */
const ID_LIST_LIMIT = 20;
/** Rule messages that come back with a result (new issues, warnings) stop here. */
const ISSUE_MESSAGE_LIMIT = 4;

function idList(ids: readonly string[]): string {
  return ids.length > ID_LIST_LIMIT
    ? `${ids.slice(0, ID_LIST_LIMIT).join(', ')}, …`
    : ids.join(', ');
}

/** `x 1.50..18.50, y 0.80..13.20` */
function rangeText(range: { minX: number; maxX: number; minY: number; maxY: number }): string {
  const pair = (low: number, high: number): string => `${low.toFixed(2)}..${high.toFixed(2)}`;
  return `x ${pair(range.minX, range.maxX)}, y ${pair(range.minY, range.maxY)}`;
}

/** The ids of the issues that exist right now, to tell later which ones a change caused. */
function issueIds(): ReadonlySet<string> {
  return new Set(
    inject(LayoutAnalysis)
      .issues()
      .map((issue) => issue.id),
  );
}

/** Issues that did not exist before the change and name one of `entityIds`. */
function newIssuesFor(before: ReadonlySet<string>, entityIds: readonly string[]): RuleViolation[] {
  return inject(LayoutAnalysis)
    .issues()
    .filter(
      (issue) =>
        !before.has(issue.id) && issue.entityIds.some((entity) => entityIds.includes(entity)),
    );
}

const messagesOf = (issues: readonly RuleViolation[]): string[] =>
  issues.slice(0, ISSUE_MESSAGE_LIMIT).map((issue) => issue.message);

/** Unpinned tables with a free seat, as `table_3 (2 open), table_6 (4 open)`. */
function openTableList(excludeId: string | null): string {
  const analysis = inject(LayoutAnalysis);
  return inject(FloorPlanStore)
    .tables()
    .filter((table) => !table.pinned && table.id !== excludeId)
    .map((table) => ({ id: table.id, open: analysis.openSeats(table.id) }))
    .filter((entry) => entry.open > 0)
    .map((entry) => `${entry.id} (${entry.open} open)`)
    .join(', ');
}

// reposition_table ----------------------------------------------------------------------------

function repositionRefusal(message: string): RepositionOutput {
  return {
    success: false,
    message,
    table: null,
    remainingIssues: inject(LayoutAnalysis).issueCount(),
  };
}

const REPOSITION_TABLE_SPEC: VgToolSpec<RepositionInput, RepositionOutput> = {
  name: 'reposition_table',
  description:
    'Moves one unpinned table to a new center point in meters (x east from the west wall, y south from the north wall). Returns the new position and the remaining rule issue count; refusals include the legal coordinate ranges.',
  minTier: 'floor_and_attendees',
  input: () => RepositionTableInput,
  output: RepositionTableOutput,
  annotations: toolAnnotations('reposition_table'),

  handler: (args, ctx) => {
    const floorPlan = inject(FloorPlanStore);
    const analysis = inject(LayoutAnalysis);

    const table = floorPlan.tableById().get(args.tableId);
    if (!table) {
      const ids = floorPlan.tables().map((candidate) => candidate.id);
      return repositionRefusal(`Unknown table id "${args.tableId}". Valid ids: ${idList(ids)}.`);
    }
    if (table.pinned) {
      const unpinned = floorPlan
        .tables()
        .filter((candidate) => !candidate.pinned)
        .map((candidate) => candidate.id);
      return repositionRefusal(
        `Table "${table.id}" is pinned by the organizer. Move a neighboring unpinned table instead (unpinned: ${unpinned.join(', ') || 'none'}).`,
      );
    }

    const x = round2(args.x);
    const y = round2(args.y);
    const range = legalCenterRange(table, floorPlan.venue());
    if (
      x < range.minX - EPS ||
      x > range.maxX + EPS ||
      y < range.minY - EPS ||
      y > range.maxY + EPS
    ) {
      return repositionRefusal(`Legal centers for "${table.id}": ${rangeText(range)}.`);
    }

    const before = issueIds();
    const moved = inject(StudioCommands).moveTable(table.id, x, y, ctx.actor);
    if (!moved.ok) return repositionRefusal(moved.message);

    const created = newIssuesFor(before, [table.id]);
    const where = `${fmtM(moved.table.x)}, ${fmtM(moved.table.y)}`;
    const message = moved.changed
      ? `Moved ${shortLabel(table)} to ${where}.`
      : `${shortLabel(table)} is already at ${where}. No change was made.`;
    if (moved.changed) {
      inject(ActivityPulseStore).emit({
        toolName: 'reposition_table',
        tableIds: [table.id],
        summary: `Agent · reposition_table → ${shortLabel(table)} (${where})`,
      });
    }
    return {
      success: true,
      message:
        created.length > 0 ? `${message} New issues: ${messagesOf(created).join(' ')}` : message,
      table: { id: table.id, x: moved.table.x, y: moved.table.y },
      remainingIssues: analysis.issueCount(),
    };
  },
};

// add_floor_table -----------------------------------------------------------------------------

const addTableRefusal = (message: string): AddTableOutput => ({
  success: false,
  createdTableId: null,
  message,
  spatialWarnings: [],
});

const ADD_FLOOR_TABLE_SPEC: VgToolSpec<AddTableInput, AddTableOutput> = {
  name: 'add_floor_table',
  description:
    'Adds a new table at a center point in meters. Round tables use equal width and height (the diameter). Returns the new table id plus any spatial warnings to resolve with reposition_table.',
  minTier: 'floor_and_attendees',
  input: () => AddFloorTableInput,
  output: AddFloorTableOutput,
  annotations: toolAnnotations('add_floor_table'),

  handler: (args, ctx) => {
    const floorPlan = inject(FloorPlanStore);
    if (floorPlan.tables().length >= MAX_TABLES) {
      return addTableRefusal(
        `The room already has the maximum of ${MAX_TABLES} tables. Remove one before adding another.`,
      );
    }

    const x = round2(args.x);
    const y = round2(args.y);
    const footprint = {
      shape: args.shape,
      x,
      y,
      widthMeters: round2(args.widthMeters),
      heightMeters: round2(args.heightMeters),
    };
    const range = legalCenterRange(footprint, floorPlan.venue());
    if (
      x < range.minX - EPS ||
      x > range.maxX + EPS ||
      y < range.minY - EPS ||
      y > range.maxY + EPS
    ) {
      return addTableRefusal(
        `Legal centers for a ${footprint.widthMeters}m by ${footprint.heightMeters}m table: ${rangeText(range)}.`,
      );
    }

    const added = inject(StudioCommands).addTable(
      {
        label: args.label,
        shape: args.shape,
        x,
        y,
        widthMeters: args.widthMeters,
        heightMeters: args.heightMeters,
        capacity: args.capacity,
        isVipZone: args.isVipZone,
      },
      ctx.actor,
    );
    if (!added.ok) return addTableRefusal(added.message);

    const { table } = added;
    const warnings = inject(LayoutAnalysis)
      .issues()
      .filter((issue) => issue.entityIds.includes(table.id));
    inject(ActivityPulseStore).emit({
      toolName: 'add_floor_table',
      tableIds: [table.id],
      summary: `Agent · add_floor_table → ${shortLabel(table)} added`,
    });
    return {
      success: true,
      createdTableId: table.id,
      message:
        warnings.length > 0
          ? `Added ${table.label} (${table.id}) at ${fmtM(table.x)}, ${fmtM(table.y)}, but it breaks ${warnings.length} rule${warnings.length === 1 ? '' : 's'}. Fix them with reposition_table.`
          : `Added ${table.label} (${table.id}) at ${fmtM(table.x)}, ${fmtM(table.y)}.`,
      spatialWarnings: messagesOf(warnings),
    };
  },
};

// seat_attendee -------------------------------------------------------------------------------

const seatRefusal = (message: string): SeatOutput => ({
  success: false,
  message,
  triggeredIssues: [],
});

const SEAT_ATTENDEE_SPEC: VgToolSpec<SeatInput, SeatOutput> = {
  name: 'seat_attendee',
  description:
    'Seats one unpinned attendee at an unpinned table with an open seat, or unassigns them when tableId is an empty string. Returns any rule issues the move triggers so you can self-correct.',
  minTier: 'attendees_unlocked',
  input: () => SeatAttendeeInput,
  output: SeatAttendeeOutput,
  annotations: toolAnnotations('seat_attendee'),

  handler: (args, ctx) => {
    const floorPlan = inject(FloorPlanStore);
    const roster = inject(AttendeeStore);
    const analysis = inject(LayoutAnalysis);
    const unassign = args.tableId === '';

    const attendee = roster.byId().get(args.attendeeId);
    if (!attendee) {
      const ids = roster.attendees().map((candidate) => candidate.id);
      return seatRefusal(`Unknown attendee id "${args.attendeeId}". Valid ids: ${idList(ids)}.`);
    }
    const target = unassign ? null : (floorPlan.tableById().get(args.tableId) ?? null);
    if (!unassign && !target) {
      const ids = floorPlan.tables().map((candidate) => candidate.id);
      return seatRefusal(
        `Unknown table id "${args.tableId}". Valid ids: ${idList(ids)}. Use "" to unassign.`,
      );
    }

    const name = fullName(attendee);
    if (attendee.pinned) {
      return seatRefusal(
        attendee.tableId === null
          ? `${name} (${attendee.id}) is pinned by the organizer and cannot be reassigned.`
          : `${name} (${attendee.id}) is pinned at "${attendee.tableId}" and cannot be moved. Pick an unpinned attendee.`,
      );
    }

    const source =
      attendee.tableId === null ? null : (floorPlan.tableById().get(attendee.tableId) ?? null);
    if (target === null) {
      if (source === null)
        return { success: true, message: `${name} is already unassigned.`, triggeredIssues: [] };
    } else {
      if (target.pinned) {
        const open = openTableList(target.id);
        return seatRefusal(
          `Table "${target.id}" is pinned by the organizer, so agents cannot seat attendees there. ${open ? `Tables with open seats: ${open}.` : 'No unpinned table has an open seat.'}`,
        );
      }
      if (attendee.tableId === target.id) {
        return {
          success: true,
          message: `${name} already sits at ${target.label}. No change was made.`,
          triggeredIssues: [],
        };
      }
      if (analysis.openSeats(target.id) === 0) {
        const open = openTableList(target.id);
        return seatRefusal(
          `Table "${target.id}" is full. ${open ? `Tables with open seats: ${open}.` : 'No unpinned table has an open seat.'}`,
        );
      }
    }

    const before = issueIds();
    const seated = inject(StudioCommands).seatAttendee(attendee.id, target?.id ?? null, ctx.actor);
    if (!seated.ok) return seatRefusal(seated.message);

    const touched = [attendee.id, ...(target ? [target.id] : [])];
    const message = target
      ? source
        ? `Moved ${name} from ${shortLabel(source)} to ${target.label}.`
        : `Seated ${name} at ${target.label}.`
      : `Unassigned ${name} from ${source?.label ?? 'their table'}.`;
    inject(ActivityPulseStore).emit({
      toolName: 'seat_attendee',
      tableIds: [
        ...new Set([source?.id, target?.id].filter((id): id is string => id !== undefined)),
      ],
      summary: target
        ? `Agent · seat_attendee → ${name} to ${shortLabel(target)}`
        : `Agent · seat_attendee → ${name} unassigned`,
    });
    return {
      success: true,
      message,
      triggeredIssues: messagesOf(newIssuesFor(before, touched)),
    };
  },
};

// propose_auto_seating ------------------------------------------------------------------------

/** The plan the organizer was shown, keyed by the call, so the handler applies exactly that plan (D15). */
const proposedPlans = new WeakMap<ToolContext, SeatingPlan>();

/** The approval bar shows this many guests, then a `+k more` chip. */
const APPROVAL_ITEM_LIMIT = 8;
/** Summaries name this many guests, then `and k more`, so they stay within the output budget. */
const SUMMARY_NAME_LIMIT = 5;
/** Delay between the halos of a plan that is applied, so the organizer can follow each placement (D24). */
const PULSE_STAGGER_MS = 250;

const namesWithRest = (names: readonly string[], limit: number): string =>
  names.length > limit
    ? `${names.slice(0, limit).join(', ')}, and ${names.length - limit} more`
    : names.join(', ');

/** `Maya Lin → T2 · Founders VIP` */
function describeAssignment(assignment: SeatingAssignment): string {
  const attendee = inject(AttendeeStore).byId().get(assignment.attendeeId);
  const table = inject(FloorPlanStore).tableById().get(assignment.tableId);
  return `${attendee ? fullName(attendee) : assignment.attendeeId} → ${table?.label ?? assignment.tableId}`;
}

/**
 * Why a planned assignment no longer holds, or `null` when it can still be applied. `seatOf` and
 * `taken` carry the earlier assignments of the same plan, so two guests cannot take one last seat.
 */
function staleReason(
  assignment: SeatingAssignment,
  seatOf: ReadonlyMap<string, string | null>,
  taken: ReadonlyMap<string, number>,
): string | null {
  const roster = inject(AttendeeStore);
  const attendee = roster.byId().get(assignment.attendeeId);
  const table = inject(FloorPlanStore).tableById().get(assignment.tableId);
  if (!attendee) return 'no longer on the roster';
  if (seatOf.get(attendee.id) !== null) return 'already seated';
  if (attendee.pinned) return 'now pinned';
  if (!table) return 'the table was removed';
  if (table.pinned) return `${shortLabel(table)} is now pinned`;
  if (openSeats(table, taken) === 0) return `${shortLabel(table)} is full`;
  const partners = roster
    .rules()
    .filter((rule) => rule.type === 'keep_apart' && rule.attendeeIds.includes(attendee.id))
    .flatMap((rule) => rule.attendeeIds)
    .filter((id) => id !== attendee.id);
  if (partners.some((id) => seatOf.get(id) === table.id)) {
    return `a keep-apart partner sits at ${shortLabel(table)}`;
  }
  return null;
}

const PROPOSE_AUTO_SEATING_SPEC: VgToolSpec<AutoSeatingInput, AutoSeatingOutput> = {
  name: 'propose_auto_seating',
  description:
    'Plans seats for every unassigned attendee (VIPs to VIP zones, pairing rules respected, optional dietary grouping) and asks the organizer to approve the plan in VenueGrid. The layout changes only after the organizer approves.',
  minTier: 'attendees_unlocked',
  input: () => ProposeAutoSeatingInput,
  output: ProposeAutoSeatingOutput,
  annotations: toolAnnotations('propose_auto_seating'),

  approval: (args, ctx) => {
    const roster = inject(AttendeeStore);
    if (roster.unassigned().length === 0) {
      return {
        early: {
          status: 'noop',
          appliedCount: 0,
          summary: 'Everyone is already seated, so there is nothing to plan.',
        },
      };
    }

    const plan = planAutoSeating(
      {
        tables: inject(FloorPlanStore).tables(),
        attendees: roster.attendees(),
        rules: roster.rules(),
      },
      { groupByDietary: args.groupByDietary },
    );
    if (plan.assignments.length === 0) {
      return {
        early: {
          status: 'noop',
          appliedCount: 0,
          summary: `No unassigned attendee can be placed. ${UNPLACEABLE_REASON}`,
        },
      };
    }

    proposedPlans.set(ctx, plan);
    const items: ApprovalSpec['items'] = plan.assignments
      .slice(0, APPROVAL_ITEM_LIMIT)
      .map((assignment) => ({
        label: describeAssignment(assignment),
        detail: assignment.rationale,
      }));
    const more = plan.assignments.length - items.length;
    if (more > 0) items.push({ label: `+${more} more` });

    const count = plan.assignments.length;
    const stuck = plan.unplaceable.length;
    return {
      headline: `Seat ${plural(count, 'unassigned attendee')} automatically`,
      items,
      consequence:
        `${plural(count, 'attendee')} take${count === 1 ? 's' : ''} the seats listed here. You can undo this afterwards.` +
        (stuck > 0 ? ` ${stuck} more cannot be placed and stay unassigned.` : ''),
    };
  },

  handler: (_args, ctx) => {
    const plan = proposedPlans.get(ctx);
    proposedPlans.delete(ctx);
    if (!plan) {
      return {
        status: 'noop',
        appliedCount: 0,
        summary: 'No seating plan was prepared. Call propose_auto_seating again.',
      };
    }

    // The floor may have changed while the organizer decided, so every assignment is checked again.
    const floorPlan = inject(FloorPlanStore);
    const roster = inject(AttendeeStore);
    const seatOf = new Map(roster.attendees().map((a) => [a.id, a.tableId]));
    const taken = occupancyMap(floorPlan.tables(), roster.attendees());
    const valid: SeatingAssignment[] = [];
    const skipped: string[] = [];
    for (const assignment of plan.assignments) {
      const reason = staleReason(assignment, seatOf, taken);
      if (reason === null) {
        valid.push(assignment);
        seatOf.set(assignment.attendeeId, assignment.tableId);
        taken.set(assignment.tableId, (taken.get(assignment.tableId) ?? 0) + 1);
      } else {
        const attendee = roster.byId().get(assignment.attendeeId);
        skipped.push(`${attendee ? fullName(attendee) : assignment.attendeeId} (${reason})`);
      }
    }

    const applied =
      valid.length > 0 ? inject(StudioCommands).applySeatingPlan(valid, ctx.actor) : null;
    const appliedCount = applied?.ok ? applied.appliedCount : 0;
    const skippedText = skipped.length > 0 ? ` Skipped ${namesWithRest(skipped, 3)}.` : '';
    const stuck = plan.unplaceable.length;
    const stuckText = stuck > 0 ? ` ${stuck} could not be placed.` : '';

    if (appliedCount === 0) {
      return {
        status: 'approved',
        appliedCount: 0,
        summary: `Nothing was applied.${skippedText}${stuckText}`.trim(),
      };
    }

    const pulses = inject(ActivityPulseStore);
    const toast = `Agent · propose_auto_seating → seated ${plural(appliedCount, 'attendee')}`;
    const haloed = new Set<string>();
    valid.forEach((assignment, index) => {
      if (haloed.has(assignment.tableId)) return;
      haloed.add(assignment.tableId);
      pulses.emit({
        toolName: 'propose_auto_seating',
        tableIds: [assignment.tableId],
        summary: toast,
        delayMs: index * PULSE_STAGGER_MS,
      });
    });

    return {
      status: 'approved',
      appliedCount,
      summary: `Seated ${plural(appliedCount, 'attendee')}: ${namesWithRest(valid.map(describeAssignment), SUMMARY_NAME_LIMIT)}.${skippedText}${stuckText}`,
    };
  },

  declinedResult: (note) => ({
    status: 'declined',
    appliedCount: 0,
    summary: note
      ? `Organizer declined the seating plan. Note: "${note}"`
      : 'Organizer declined the seating plan.',
  }),
  cancelledResult: () => ({
    status: 'cancelled',
    appliedCount: 0,
    summary: 'The request was cancelled before the plan was applied. No change was made.',
  }),
};

// reset_venue_layout --------------------------------------------------------------------------

/** Unpinned tables that `clear_unpinned_tables` would leave alone because a pinned guest sits there. */
function tablesHostingPinnedGuests(): ReadonlySet<string> {
  return new Set(
    inject(AttendeeStore)
      .attendees()
      .filter((attendee) => attendee.pinned && attendee.tableId !== null)
      .map((attendee) => attendee.tableId as string),
  );
}

const RESET_VENUE_LAYOUT_SPEC: VgToolSpec<ResetInput, ResetOutput> = {
  name: 'reset_venue_layout',
  description:
    'Asks the organizer to restore the Summit Gala 2026 seed scenario or to remove every unpinned table. Requires the full_supervised policy and organizer approval; returns approved, declined or cancelled.',
  minTier: 'full_supervised',
  input: () => ResetVenueLayoutInput,
  output: ResetVenueLayoutOutput,
  annotations: toolAnnotations('reset_venue_layout'),

  // Every reset asks the organizer, whatever the layout looks like right now.
  approval: (args) => {
    if (args.mode === 'restore_seed_scenario') {
      return {
        headline: `Restore the ${SEED_SCENARIO_NAME} scenario`,
        items: [],
        consequence:
          'Tables, guests and pairing rules go back to the original scenario. Your current layout is replaced and the undo history is cleared.',
      };
    }

    const hosting = tablesHostingPinnedGuests();
    const removable = inject(FloorPlanStore)
      .tables()
      .filter((table) => !table.pinned && !hosting.has(table.id));
    const roster = inject(AttendeeStore).occupancy();
    const items: ApprovalSpec['items'] = removable.slice(0, APPROVAL_ITEM_LIMIT).map((table) => ({
      label: table.label,
      detail: `${plural(roster.get(table.id)?.length ?? 0, 'guest')} seated`,
    }));
    const more = removable.length - items.length;
    if (more > 0) items.push({ label: `+${more} more` });
    return {
      headline: 'Remove every unpinned table',
      items,
      consequence: `${plural(removable.length, 'table')} leave${removable.length === 1 ? 's' : ''} the floor and their guests become unassigned. Pinned tables, and tables where a pinned guest sits, stay. You can undo this afterwards.`,
    };
  },

  handler: (args, ctx) => {
    const commands = inject(StudioCommands);
    const pulses = inject(ActivityPulseStore);

    if (args.mode === 'restore_seed_scenario') {
      commands.restoreSeed(ctx.actor);
      pulses.emit({
        toolName: 'reset_venue_layout',
        tableIds: [],
        summary: `Agent · reset_venue_layout → ${SEED_SCENARIO_NAME} restored`,
      });
      return {
        status: 'approved',
        message: `Restored the ${SEED_SCENARIO_NAME} scenario. The undo history was cleared.`,
      };
    }

    const floorPlan = inject(FloorPlanStore);
    const hosting = tablesHostingPinnedGuests();
    const labels = new Map(floorPlan.tables().map((table) => [table.id, shortLabel(table)]));
    const pinnedTables = floorPlan.tables().filter((table) => table.pinned);
    const hostTables = floorPlan.tables().filter((table) => !table.pinned && hosting.has(table.id));

    const cleared = commands.clearUnpinnedTables(ctx.actor);
    if (!cleared.ok || cleared.removedTableIds.length === 0) {
      return {
        status: 'approved',
        message: 'No unpinned table could be removed. Nothing changed.',
      };
    }

    const removed = cleared.removedTableIds.map((id) => labels.get(id) ?? id);
    const kept = [
      pinnedTables.length > 0 ? ` Kept ${pinnedTables.map(shortLabel).join(', ')} (pinned).` : '',
      hostTables.length > 0
        ? ` Kept ${hostTables.map(shortLabel).join(', ')} because pinned attendees sit there.`
        : '',
    ].join('');
    pulses.emit({
      toolName: 'reset_venue_layout',
      tableIds: [],
      summary: `Agent · reset_venue_layout → removed ${plural(removed.length, 'table')}`,
    });
    return {
      status: 'approved',
      message: `Removed ${namesWithRest(removed, SUMMARY_NAME_LIMIT)}.${kept}`,
    };
  },

  declinedResult: (note) => ({
    status: 'declined',
    message: note
      ? `Organizer declined the reset. Note: "${note}"`
      : 'Organizer declined the reset.',
  }),
  cancelledResult: () => ({
    status: 'cancelled',
    message: 'The request was cancelled before the layout changed. No change was made.',
  }),
};

/**
 * The studio's route-scoped tools. `studio.routes.ts` provides them, so they register when the route
 * is entered and unregister (aborting any call still waiting) when it is left (D10).
 */
export const STUDIO_TOOLS: WebMcpToolDescriptor[] = [
  defineVgTool(REPOSITION_TABLE_SPEC),
  defineVgTool(ADD_FLOOR_TABLE_SPEC),
  defineVgTool(SEAT_ATTENDEE_SPEC),
  defineVgTool(PROPOSE_AUTO_SEATING_SPEC),
  defineVgTool(RESET_VENUE_LAYOUT_SPEC),
];
