import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { MatIconButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { MatTooltip } from '@angular/material/tooltip';
import type { TableNode } from '../../../core/domain/venue';
import { fmtVenue } from '../../../core/engine/geometry';
import { findOpenPlacement } from '../../../core/engine/layout-rules';
import { AttendeeStore } from '../../../core/state/attendee-store';
import { CLOCK } from '../../../core/state/clock';
import { FloorPlanStore } from '../../../core/state/floor-plan-store';
import { StudioCommands } from '../../../core/state/studio-commands';
import { ZOOM_MAX, ZOOM_MIN } from '../canvas-viewport';
import { CanvasViewportState, ZOOM_STEP } from '../canvas-viewport-state';

/** What Add Table creates: a round 2.0 m table with 6 seats. */
const NEW_TABLE = { shape: 'round', widthMeters: 2, heightMeters: 2, capacity: 6 } as const;

/** How long the "no room" hint stays up. */
export const DOCK_HINT_MS = 4_000;

/** `table_7` for a room whose highest table id is `table_6`; the same rule `StudioCommands` uses. */
function nextTableNumber(tables: readonly TableNode[]): number {
  const numbers = tables
    .map((t) => /^table_(\d+)$/.exec(t.id)?.[1])
    .filter((n): n is string => n !== undefined)
    .map(Number);
  return Math.max(0, ...numbers) + 1;
}

/** What each chair on the canvas means. The swatches in the key copy the canvas's chair styles. */
const SEAT_KEY = [
  { id: 'seated', label: 'Seated guest' },
  { id: 'vip', label: 'VIP guest' },
  { id: 'pinned', label: 'Pinned guest (locked)' },
  { id: 'open', label: 'Open seat' },
  { id: 'overflow', label: 'Over capacity' },
] as const;

/**
 * The floating dock under the floor plan: zoom, display toggles, Add Table and undo/redo. Every
 * button is a human control; the pan and zoom live in the `CanvasViewportState` the studio page
 * provides, and every change to the layout goes through `StudioCommands`.
 */
@Component({
  selector: 'vg-canvas-toolbar',
  imports: [MatIcon, MatIconButton, MatTooltip],
  templateUrl: './canvas-toolbar.html',
  styleUrl: './canvas-toolbar.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CanvasToolbar {
  private readonly floorPlan = inject(FloorPlanStore);
  private readonly roster = inject(AttendeeStore);
  private readonly commands = inject(StudioCommands);
  private readonly viewport = inject(CanvasViewportState);
  private readonly clock = inject(CLOCK);

  private stopHintTimer: (() => void) | null = null;

  protected readonly zoomPercent = this.viewport.zoomPercent;
  protected readonly canZoomOut = computed(() => this.viewport.zoom() > ZOOM_MIN + 1e-9);
  protected readonly canZoomIn = computed(() => this.viewport.zoom() < ZOOM_MAX - 1e-9);
  protected readonly showClearances = computed(() => this.floorPlan.ui().showClearances);
  protected readonly showLabels = computed(() => this.floorPlan.ui().showLabels);
  protected readonly canUndo = this.floorPlan.canUndo;
  protected readonly canRedo = this.floorPlan.canRedo;
  protected readonly hint = signal<string | null>(null);
  /** Whether the seat key card is open. Not remembered between visits. */
  protected readonly keyOpen = signal(false);
  protected readonly seatKey = SEAT_KEY;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopHintTimer?.());
  }

  protected zoomIn(): void {
    this.viewport.zoomBy(ZOOM_STEP);
  }

  protected zoomOut(): void {
    this.viewport.zoomBy(1 / ZOOM_STEP);
  }

  protected fitView(): void {
    this.viewport.fit();
  }

  protected toggleClearances(): void {
    this.floorPlan.setUi({ showClearances: !this.showClearances() });
  }

  protected toggleKey(): void {
    this.keyOpen.update((open) => !open);
  }

  protected toggleLabels(): void {
    this.floorPlan.setUi({ showLabels: !this.showLabels() });
  }

  /** Puts a new 2.0 m table on the first open spot, or says there is none. */
  protected addTable(): void {
    const venue = this.floorPlan.venue();
    const tables = this.floorPlan.tables();
    const spot = findOpenPlacement(
      {
        venue,
        fixtures: this.floorPlan.fixtures(),
        tables,
        attendees: this.roster.attendees(),
        rules: this.roster.rules(),
      },
      NEW_TABLE.shape,
      NEW_TABLE.widthMeters,
      NEW_TABLE.heightMeters,
    );
    if (!spot) {
      this.showHint(`No open floor space for a ${fmtVenue(NEW_TABLE.widthMeters)} table`);
      return;
    }

    const result = this.commands.addTable(
      { ...NEW_TABLE, ...spot, label: `T${nextTableNumber(tables)} · New Table` },
      'human',
    );
    if (result.ok) this.floorPlan.focus(result.table.id);
    else this.showHint(result.message);
  }

  protected undo(): void {
    this.commands.undo('human');
  }

  protected redo(): void {
    this.commands.redo('human');
  }

  private showHint(text: string): void {
    this.stopHintTimer?.();
    this.hint.set(text);
    this.stopHintTimer = this.clock.every(DOCK_HINT_MS, () => {
      this.stopHintTimer?.();
      this.stopHintTimer = null;
      this.hint.set(null);
    });
  }
}
