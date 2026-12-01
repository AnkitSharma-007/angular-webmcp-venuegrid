import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  declareExperimentalWebMcpTool,
  inject,
  input,
  isDevMode,
  signal,
} from '@angular/core';
import { MatButton, MatIconButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { MatSlideToggle } from '@angular/material/slide-toggle';
import { MatSlider, MatSliderThumb } from '@angular/material/slider';
import { fullName, type Attendee } from '../../../core/domain/attendee';
import { shortLabel } from '../../../core/domain/format';
import { CAPACITY, type TableNode } from '../../../core/domain/venue';
import { legalCenterRange, round2 } from '../../../core/engine/geometry';
import { AttendeeStore } from '../../../core/state/attendee-store';
import { FloorPlanStore } from '../../../core/state/floor-plan-store';
import { StudioCommands } from '../../../core/state/studio-commands';
import { defineVgTool } from '../../../core/webmcp/define-tool';
import { WebMcpBridge } from '../../../core/webmcp/webmcp-bridge';
import { UndoNotice } from '../../../shell/undo-notice/undo-notice';
import { EDIT_FOCUSED_TABLE_SPEC } from '../studio-tools';

/** Built once: every inspector registers the same descriptor while it is on screen. */
const EDIT_FOCUSED_TABLE_TOOL = defineVgTool(EDIT_FOCUSED_TABLE_SPEC);

/** Inspectors alive right now. D11 allows one: the page keeps a single view while focus moves. */
let liveInspectors = 0;

export function liveInspectorCount(): number {
  return liveInspectors;
}

/** `T5 · Partner Showcase` → `T5`. */

/**
 * The side panel for the focused table (D21: the human twin of `edit_focused_table`). While it is on
 * screen it also declares that tool, so agents can edit the same table, and the tool disappears with
 * the panel. `StudioPage` renders it inside a single `@if`, so moving focus from one table to another
 * updates `table` in place and never registers the tool twice (D11).
 */
@Component({
  selector: 'vg-table-inspector',
  imports: [MatButton, MatIcon, MatIconButton, MatSlideToggle, MatSlider, MatSliderThumb],
  templateUrl: './table-inspector.html',
  styleUrl: './table-inspector.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TableInspector {
  readonly table = input.required<TableNode>();

  private readonly floorPlan = inject(FloorPlanStore);
  private readonly roster = inject(AttendeeStore);
  private readonly commands = inject(StudioCommands);
  private readonly undoNotice = inject(UndoNotice);

  protected readonly toolName = EDIT_FOCUSED_TABLE_SPEC.name;
  /** False once the browser refused to register the tool; the badge then says so. */
  protected readonly toolRegistered = signal(true);
  protected readonly capacityMin = CAPACITY.min;
  protected readonly capacityMax = CAPACITY.max;

  protected readonly locked = computed(() => this.table().pinned);
  protected readonly guests = computed<readonly Attendee[]>(
    () => this.roster.occupancy().get(this.table().id) ?? [],
  );
  /** How many guests are seated beyond the capacity (0 when the table is within it). */
  protected readonly overBy = computed(() =>
    Math.max(0, this.guests().length - this.table().capacity),
  );
  protected readonly range = computed(() => legalCenterRange(this.table(), this.floorPlan.venue()));

  constructor() {
    // Checked before counting, so a refused instance never leaves a count behind.
    if (isDevMode() && liveInspectors >= 1) {
      throw new Error(
        'VG_INSPECTOR_DUPLICATE: more than one table inspector is on screen. Render it once and update its table input.',
      );
    }
    liveInspectors += 1;
    inject(DestroyRef).onDestroy(() => {
      liveInspectors -= 1;
    });

    // The tool lives exactly as long as this component. A refused registration is shown on the
    // badge and in the WebMCP Inspector instead of surfacing as an unhandled rejection.
    const bridge = inject(WebMcpBridge);
    declareExperimentalWebMcpTool(EDIT_FOCUSED_TABLE_TOOL).catch((error: unknown) => {
      this.toolRegistered.set(false);
      bridge.reportRegistrationError(EDIT_FOCUSED_TABLE_SPEC.name, error);
    });
  }

  protected fullNameOf(attendee: Attendee): string {
    return fullName(attendee);
  }

  protected clearFocus(): void {
    this.floorPlan.focus(null);
  }

  /** Commits on Enter or blur; an empty label is put back as it was. */
  protected commitLabel(field: HTMLInputElement): void {
    const label = field.value.trim();
    if (label === '') {
      field.value = this.table().label;
      return;
    }
    if (label !== this.table().label)
      this.commands.updateTable(this.table().id, { label }, 'human');
    field.value = this.table().label;
  }

  protected revertLabel(field: HTMLInputElement): void {
    field.value = this.table().label;
    field.blur();
  }

  /** Moves the table to the typed coordinate, clamped so the whole table stays in the room. */
  protected commitCoordinate(axis: 'x' | 'y', field: HTMLInputElement): void {
    const table = this.table();
    const typed = Number(field.value);
    if (field.value.trim() === '' || !Number.isFinite(typed)) {
      field.value = table[axis].toFixed(2);
      return;
    }
    const { minX, maxX, minY, maxY } = this.range();
    const [min, max] = axis === 'x' ? [minX, maxX] : [minY, maxY];
    const value = round2(Math.min(max, Math.max(min, typed)));
    this.commands.moveTable(
      table.id,
      axis === 'x' ? value : table.x,
      axis === 'y' ? value : table.y,
      'human',
    );
    field.value = this.table()[axis].toFixed(2);
  }

  protected stepCapacity(delta: number): void {
    this.setCapacity(this.table().capacity + delta);
  }

  protected setCapacity(value: number): void {
    const capacity = Math.min(this.capacityMax, Math.max(this.capacityMin, Math.round(value)));
    if (capacity !== this.table().capacity) {
      this.commands.updateTable(this.table().id, { capacity }, 'human');
    }
  }

  protected setVipZone(checked: boolean): void {
    this.commands.updateTable(this.table().id, { isVipZone: checked }, 'human');
  }

  protected setPinned(checked: boolean): void {
    this.commands.setTablePinned(this.table().id, checked, 'human');
  }

  protected toggleGuestPin(attendee: Attendee): void {
    this.commands.setAttendeePinned(attendee.id, !attendee.pinned, 'human');
  }

  protected unassign(attendee: Attendee): void {
    const result = this.commands.seatAttendee(attendee.id, null, 'human');
    if (result.ok && result.changed) this.undoNotice.show(`${fullName(attendee)} unassigned`);
  }

  protected removeTable(): void {
    const table = this.table();
    const result = this.commands.removeTable(table.id, 'human');
    if (result.ok) this.undoNotice.show(`${shortLabel(table)} removed`);
  }
}
