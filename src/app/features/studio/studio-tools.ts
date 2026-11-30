import { inject } from '@angular/core';
import type { z } from 'zod';
import { fullName, type Attendee } from '../../core/domain/attendee';
import type { TableNode } from '../../core/domain/venue';
import { AttendeeStore } from '../../core/state/attendee-store';
import { FloorPlanStore } from '../../core/state/floor-plan-store';
import { StudioCommands, type TablePatch } from '../../core/state/studio-commands';
import { toolAnnotations } from '../../core/webmcp/tool-catalog';
import type { ToolContext, VgToolSpec } from '../../core/webmcp/tool-guard';
import { EditFocusedTableInput, EditFocusedTableOutput } from '../../core/webmcp/tool-schemas';

type EditInput = z.infer<typeof EditFocusedTableInput>;
type EditOutput = z.infer<typeof EditFocusedTableOutput>;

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
