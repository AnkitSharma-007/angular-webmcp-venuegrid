import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  untracked,
} from '@angular/core';
import type { Attendee } from '../../../core/domain/attendee';
import type { TableNode } from '../../../core/domain/venue';
import { fmtM } from '../../../core/engine/geometry';
import { AttendeeStore } from '../../../core/state/attendee-store';
import { FloorPlanStore } from '../../../core/state/floor-plan-store';
import { CanvasViewportState } from '../canvas-viewport-state';
import { chairLayout, k } from '../canvas-viewport';
import {
  LOCK_SHACKLE,
  fixtureArt,
  outline,
  rulerArt,
  vipAccentPath,
  type Outline,
  type OutlineShape,
} from './canvas-art';

let nextCanvasUid = 0;

/** Ids of the shared SVG definitions. They carry a per-instance suffix so two canvases never clash. */
function canvasIds(): Record<'minor' | 'major' | 'hatch' | 'shadow' | 'clip', string> {
  const uid = nextCanvasUid++;
  return {
    minor: `vg-grid-minor-${uid}`,
    major: `vg-grid-major-${uid}`,
    hatch: `vg-hatch-${uid}`,
    shadow: `vg-table-shadow-${uid}`,
    clip: `vg-venue-clip-${uid}`,
  };
}

interface TableView extends OutlineShape {
  id: string;
  x: number;
  y: number;
  transform: string;
  code: string;
  ratio: string;
  overCapacity: boolean;
  pinned: boolean;
  vip: boolean;
  vipPath: string;
  body: Outline;
  focusRing: Outline;
  highlightRing: Outline;
  focused: boolean;
  highlighted: boolean;
  ariaLabel: string;
}

interface ChairView {
  index: number;
  x: number;
  y: number;
  open: boolean;
  vip: boolean;
  pinnedAttendee: boolean;
  overflow: boolean;
  name: string;
}

interface ChairSet {
  tableId: string;
  transform: string;
  chairs: ChairView[];
}

/** `T5 · Partner Showcase` → `T5`. */
const tableCode = (table: Pick<TableNode, 'label'>): string => table.label.split(' · ')[0];

/** Pinned guests first, then everyone else by id: the order in which seats fill (R6.8). */
function seatingOrder(guests: readonly Attendee[]): Attendee[] {
  return [...guests].sort(
    (a, b) => Number(b.pinned) - Number(a.pinned) || a.id.localeCompare(b.id),
  );
}

/**
 * The studio's SVG floor plan. The root `<svg>` has no viewBox: it is as big as its container in
 * CSS px, and the world group scales meters to px, so screen math stays exact. Layers are drawn in
 * the order R6.8 fixes; each is one `<g class="vg-layer-…">`.
 */
@Component({
  selector: 'vg-floor-canvas',
  imports: [NgTemplateOutlet],
  templateUrl: './floor-canvas.html',
  styleUrl: './floor-canvas.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FloorCanvas {
  private readonly floorPlan = inject(FloorPlanStore);
  private readonly roster = inject(AttendeeStore);
  private readonly viewportState = inject(CanvasViewportState);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  protected readonly ids = canvasIds();
  protected readonly lockShackle = LOCK_SHACKLE;

  protected readonly venue = this.floorPlan.venue;
  protected readonly showLabels = computed(() => this.floorPlan.ui().showLabels);

  protected readonly worldTransform = computed(() => {
    const vp = this.viewportState.viewport();
    return `translate(${vp.tx} ${vp.ty}) scale(${k(vp)})`;
  });

  protected readonly ariaLabel = computed(
    () =>
      `Floor plan, ${this.venue().widthMeters.toFixed(1)} by ${this.venue().heightMeters.toFixed(1)} meters`,
  );

  protected readonly watermark = computed(() => {
    const v = this.venue();
    const area = Math.round(v.widthMeters * v.heightMeters);
    return `${v.widthMeters.toFixed(1)}m × ${v.heightMeters.toFixed(1)}m · ${area} m² · MIN WALKWAY ${fmtM(v.minWalkwayMeters)}`;
  });

  protected readonly rulers = computed(() => rulerArt(this.venue()));
  protected readonly fixtureViews = computed(() =>
    this.floorPlan.fixtures().map((f) => fixtureArt(f, this.venue())),
  );

  protected readonly tableViews = computed<TableView[]>(() => {
    const occupancy = this.roster.occupancy();
    const focusedId = this.floorPlan.focusedTableId();
    const highlighted = new Set(this.floorPlan.highlightedIds());
    return this.floorPlan.tables().map((table) => {
      const round = table.shape === 'round';
      const hw = table.widthMeters / 2;
      const hh = round ? hw : table.heightMeters / 2;
      const seated = occupancy.get(table.id)?.length ?? 0;
      const code = tableCode(table);
      const shape: OutlineShape = { round, hw, hh };
      return {
        id: table.id,
        x: table.x,
        y: table.y,
        transform: `translate(${table.x} ${table.y})`,
        round,
        hw,
        hh,
        code,
        ratio: `${seated}/${table.capacity}`,
        overCapacity: seated > table.capacity,
        pinned: table.pinned,
        vip: table.isVipZone,
        vipPath: table.isVipZone ? vipAccentPath(hw, hh, round) : '',
        body: outline(shape),
        focusRing: outline(shape, 0.12),
        highlightRing: outline(shape, 0.2),
        focused: focusedId === table.id,
        highlighted: highlighted.has(table.id),
        ariaLabel: `Table ${table.label}, ${seated} of ${table.capacity} seats${table.pinned ? ', pinned' : ''}`,
      };
    });
  });

  protected readonly chairSets = computed<ChairSet[]>(() => {
    const occupancy = this.roster.occupancy();
    return this.floorPlan.tables().map((table) => {
      const seated = seatingOrder(occupancy.get(table.id) ?? []);
      const slots = Math.max(table.capacity, seated.length);
      const chairs = chairLayout(table, slots).map((pos): ChairView => {
        const guest = seated[pos.index] ?? null;
        return {
          index: pos.index,
          x: pos.x,
          y: pos.y,
          open: guest === null,
          vip: guest?.isVip ?? false,
          pinnedAttendee: guest?.pinned ?? false,
          overflow: pos.index >= table.capacity,
          name: guest ? `${guest.firstName} ${guest.lastName}` : 'Open seat',
        };
      });
      return { tableId: table.id, transform: `translate(${table.x} ${table.y})`, chairs };
    });
  });

  constructor() {
    this.watchContainerSize();

    // Fit the room once the canvas has a size, and again whenever the room's dimensions change.
    // A reset that restores the same dimensions keeps the person's own pan and zoom.
    const roomKey = computed(() => `${this.venue().widthMeters}x${this.venue().heightMeters}`);
    effect(() => {
      roomKey();
      if (!this.viewportState.hasSize()) return;
      untracked(() => this.viewportState.fit());
    });
  }

  private watchContainerSize(): void {
    const observer = new ResizeObserver((entries) => {
      const box = entries.at(-1)?.contentRect;
      if (box) this.viewportState.setContainer({ width: box.width, height: box.height });
    });
    observer.observe(this.host.nativeElement);
    inject(DestroyRef).onDestroy(() => observer.disconnect());
  }
}
