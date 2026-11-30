import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import type { Attendee } from '../../../core/domain/attendee';
import type { Point2D, RuleViolation, TableNode } from '../../../core/domain/venue';
import { fmtM, legalCenterRange, round2 } from '../../../core/engine/geometry';
import { ActivityPulseStore } from '../../../core/state/activity-pulse-store';
import { AttendeeStore } from '../../../core/state/attendee-store';
import { CLOCK } from '../../../core/state/clock';
import { FloorPlanStore } from '../../../core/state/floor-plan-store';
import { LayoutAnalysis } from '../../../core/state/layout-analysis';
import { StudioCommands } from '../../../core/state/studio-commands';
import { ShortcutRegistry } from '../../../shell/shortcut-sheet/shortcut-registry';
import { CanvasViewportState } from '../canvas-viewport-state';
import {
  SNAP_STEP,
  SNAP_STEP_FINE,
  chairLayout,
  formatCoordTag,
  k,
  panToCenter,
  screenToWorld,
  snapDragPosition,
  snapStep,
  visibleWorldRect,
  worldToScreen,
  type ScreenRect,
  type Viewport,
} from '../canvas-viewport';
import {
  LOCK_SHACKLE,
  dimensionArt,
  fixtureArt,
  outline,
  rulerArt,
  tableOutlineShape,
  vipAccentPath,
  type Box,
  type DimensionArt,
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
  dragging: boolean;
  shaking: boolean;
  ariaLabel: string;
}

/** An outline drawn around a table: a clearance ring, conflict ring, error outline or halo. */
interface RingView {
  key: string;
  transform: string;
  outline: Outline;
}

interface ViolationArt {
  dimensions: Array<DimensionArt & { key: string }>;
  conflictRings: RingView[];
  errorOutlines: RingView[];
  errorBoxes: Array<Box & { key: string }>;
}

interface EdgeIndicator {
  tableId: string;
  label: string;
  transform: string;
  /** Degrees; the chevron points from the canvas center toward the table. */
  angle: number;
}

/** Issue types that put a pulsing ring around the tables they name (R6.8 layer 7). */
const CONFLICT_CODES: ReadonlySet<RuleViolation['code']> = new Set([
  'OVER_CAPACITY',
  'KEEP_APART_BROKEN',
  'SEAT_TOGETHER_BROKEN',
]);
const GAP_CODES: ReadonlySet<RuleViolation['code']> = new Set([
  'INSUFFICIENT_WALKWAY',
  'TABLE_OVERLAP',
]);
const ERROR_OUTLINE_CODES: ReadonlySet<RuleViolation['code']> = new Set([
  'OUT_OF_BOUNDS',
  'FIXTURE_COLLISION',
]);

const CONFLICT_RING_OFFSET = 0.25;
const HALO_OFFSET = 0.15;
const ERROR_OUTLINE_OFFSET = 0.05;
/** Distance of an edge indicator from the canvas edge, in px. */
const EDGE_MARGIN_PX = 28;

/** The coordinate tag and guide lines shown while a table is being dragged (layer 9). */
interface DragView {
  guides: string;
  tag: string;
  tagTransform: string;
  tagWidth: number;
  tagTextX: number;
}

interface HintView {
  x: number;
  y: number;
}

interface InteractionView {
  drag: DragView | null;
  hint: HintView | null;
}

/** A pointer movement of less than this many screen px is a click, not a drag or a pan. */
const DRAG_THRESHOLD_PX = 3;
export const PINNED_HINT = 'Pinned — unlock in inspector to move';
export const SHAKE_MS = 320;
export const HINT_MS = 2_200;
/** Ctrl/⌘ + wheel: one wheel notch (100) zooms by about 28%. */
const WHEEL_ZOOM_RATE = 0.0025;
const LINE_HEIGHT_PX = 16;

type PointerGesture =
  | {
      kind: 'drag';
      svg: SVGSVGElement;
      pointerId: number;
      tableId: string;
      startX: number;
      startY: number;
      /** Pointer position minus table center, in meters, so the table does not jump under the pointer. */
      grab: Point2D;
      moved: boolean;
      rejected: boolean;
    }
  | {
      kind: 'pan';
      svg: SVGSVGElement;
      pointerId: number;
      startX: number;
      startY: number;
      origin: Viewport;
      moved: boolean;
    };

const NUDGE_KEYS = [
  { key: 'ArrowLeft', dx: -1, dy: 0, name: 'left' },
  { key: 'ArrowRight', dx: 1, dy: 0, name: 'right' },
  { key: 'ArrowUp', dx: 0, dy: -1, name: 'up' },
  { key: 'ArrowDown', dx: 0, dy: 1, name: 'down' },
] as const;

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
  private readonly commands = inject(StudioCommands);
  private readonly shortcuts = inject(ShortcutRegistry);
  private readonly clock = inject(CLOCK);
  private readonly analysis = inject(LayoutAnalysis);
  private readonly pulseStore = inject(ActivityPulseStore);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly svg = viewChild.required<ElementRef<SVGSVGElement>>('svg');

  /** Where the dragged table would land. View state only: the store is written once, on release. */
  private readonly dragPreview = signal<{ tableId: string; x: number; y: number } | null>(null);
  private readonly shakingTableId = signal<string | null>(null);
  private readonly hintTableId = signal<string | null>(null);
  protected readonly panning = signal(false);

  private gesture: PointerGesture | null = null;
  private cachedRect: { svg: SVGSVGElement; viewport: Viewport; rect: ScreenRect } | null = null;
  private stopEscape: (() => void) | null = null;
  private stopShake: (() => void) | null = null;
  private stopHint: (() => void) | null = null;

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

  /** The tables as drawn: the dragged one sits at its preview position. */
  private readonly shownTables = computed(() => {
    const preview = this.dragPreview();
    const tables = this.floorPlan.tables();
    if (!preview) return tables;
    return tables.map((t) => (t.id === preview.tableId ? { ...t, x: preview.x, y: preview.y } : t));
  });

  protected readonly rulers = computed(() => rulerArt(this.venue()));
  protected readonly fixtureViews = computed(() =>
    this.floorPlan.fixtures().map((f) => fixtureArt(f, this.venue())),
  );

  protected readonly tableViews = computed<TableView[]>(() => {
    const occupancy = this.roster.occupancy();
    const focusedId = this.floorPlan.focusedTableId();
    const highlighted = new Set(this.floorPlan.highlightedIds());
    const draggingId = this.dragPreview()?.tableId ?? null;
    const shakingId = this.shakingTableId();
    return this.shownTables().map((table) => {
      const round = table.shape === 'round';
      const hw = table.widthMeters / 2;
      const hh = round ? hw : table.heightMeters / 2;
      const seated = occupancy.get(table.id)?.length ?? 0;
      const code = tableCode(table);
      const shape = tableOutlineShape(table);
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
        dragging: draggingId === table.id,
        shaking: shakingId === table.id,
        ariaLabel: `Table ${table.label}, ${seated} of ${table.capacity} seats${table.pinned ? ', pinned' : ''}`,
      };
    });
  });

  protected readonly chairSets = computed<ChairSet[]>(() => {
    const occupancy = this.roster.occupancy();
    return this.shownTables().map((table) => {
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

  protected readonly showClearances = computed(() => this.floorPlan.ui().showClearances);
  protected readonly legend = computed(
    () => `${fmtM(this.venue().minWalkwayMeters)} walkway · rings must not overlap`,
  );

  /** Layer 4: every table outline grown by half the minimum walkway (D17). */
  protected readonly clearanceRings = computed<RingView[]>(() => {
    const offset = this.venue().minWalkwayMeters / 2;
    return this.shownTables().map((t) => ({
      key: t.id,
      transform: `translate(${t.x} ${t.y})`,
      outline: outline(tableOutlineShape(t), offset),
    }));
  });

  /** Layer 7: what the rule engine found, drawn on the plan. */
  protected readonly violationArt = computed<ViolationArt>(() => {
    const byId = this.floorPlan.tableById();
    const fixtures = this.fixtureViews();
    const minWalkway = this.venue().minWalkwayMeters;
    const art: ViolationArt = {
      dimensions: [],
      conflictRings: [],
      errorOutlines: [],
      errorBoxes: [],
    };
    const ringed = new Set<string>();
    const outlined = new Set<string>();
    const boxed = new Set<string>();

    const ring = (id: string, offset: number): RingView | null => {
      const table = byId.get(id);
      return table
        ? {
            key: id,
            transform: `translate(${table.x} ${table.y})`,
            outline: outline(tableOutlineShape(table), offset),
          }
        : null;
    };

    for (const issue of this.analysis.issues()) {
      if (GAP_CODES.has(issue.code)) {
        const [a, b] = issue.entityIds.map((id) => byId.get(id));
        if (a && b) art.dimensions.push({ key: issue.id, ...dimensionArt(a, b, minWalkway) });
      }
      if (CONFLICT_CODES.has(issue.code)) {
        for (const id of issue.entityIds) {
          const conflict = ringed.has(id) ? null : ring(id, CONFLICT_RING_OFFSET);
          if (conflict) {
            ringed.add(id);
            art.conflictRings.push(conflict);
          }
        }
      }
      if (ERROR_OUTLINE_CODES.has(issue.code)) {
        const [tableId, fixtureId] = issue.entityIds;
        const outlinedTable = outlined.has(tableId) ? null : ring(tableId, ERROR_OUTLINE_OFFSET);
        if (outlinedTable) {
          outlined.add(tableId);
          art.errorOutlines.push(outlinedTable);
        }
        const fixture = fixtures.find((f) => f.id === fixtureId);
        if (fixture && !boxed.has(fixture.id)) {
          boxed.add(fixture.id);
          art.errorBoxes.push({ key: fixture.id, ...fixture.box });
        }
      }
    }
    return art;
  });

  protected readonly hasViolationArt = computed(() => {
    const art = this.violationArt();
    return (
      art.dimensions.length +
        art.conflictRings.length +
        art.errorOutlines.length +
        art.errorBoxes.length >
      0
    );
  });

  /** Layer 8: one halo per table of every live agent pulse. */
  protected readonly halos = computed<RingView[]>(() => {
    const byId = this.floorPlan.tableById();
    const halos: RingView[] = [];
    for (const pulse of this.pulseStore.pulses()) {
      for (const tableId of pulse.tableIds) {
        const table = byId.get(tableId);
        if (!table) continue;
        halos.push({
          key: `${pulse.id}:${tableId}`,
          transform: `translate(${table.x} ${table.y})`,
          outline: outline(tableOutlineShape(table), HALO_OFFSET),
        });
      }
    }
    return halos;
  });

  /**
   * A teal chevron at the canvas edge for each pulsing table that is out of sight (D22). The canvas
   * never pans or zooms by itself; only a click on an indicator moves the view.
   */
  protected readonly edgeIndicators = computed<EdgeIndicator[]>(() => {
    const container = this.viewportState.container();
    if (!this.viewportState.hasSize()) return [];
    const viewport = this.viewportState.viewport();
    const visible = visibleWorldRect(container, viewport);
    const byId = this.floorPlan.tableById();
    const pulsing = new Set(this.pulseStore.pulses().flatMap((pulse) => pulse.tableIds));

    const indicators: EdgeIndicator[] = [];
    for (const id of pulsing) {
      const table = byId.get(id);
      if (!table) continue;
      const { hw, hh } = tableOutlineShape(table);
      const onScreen =
        table.x + hw > visible.left &&
        table.x - hw < visible.right &&
        table.y + hh > visible.top &&
        table.y - hh < visible.bottom;
      if (onScreen) continue;

      const at = worldToScreen(table.x, table.y, { left: 0, top: 0 }, viewport);
      const x = Math.min(Math.max(at.x, EDGE_MARGIN_PX), container.width - EDGE_MARGIN_PX);
      const y = Math.min(Math.max(at.y, EDGE_MARGIN_PX), container.height - EDGE_MARGIN_PX);
      indicators.push({
        tableId: id,
        label: `Show ${tableCode(table)}, changed by an agent, off screen`,
        transform: `translate(${round2(x)} ${round2(y)})`,
        angle: round2(
          (Math.atan2(at.y - container.height / 2, at.x - container.width / 2) * 180) / Math.PI,
        ),
      });
    }
    return indicators;
  });

  protected readonly interaction = computed<InteractionView | null>(() => {
    const preview = this.dragPreview();
    const hintId = this.hintTableId();
    const shown = this.shownTables();
    const dragged = preview ? shown.find((t) => t.id === preview.tableId) : undefined;
    const hinted = hintId ? shown.find((t) => t.id === hintId) : undefined;
    if (!dragged && !hinted) return null;

    let drag: DragView | null = null;
    if (dragged) {
      const hw = dragged.widthMeters / 2;
      const hh = dragged.shape === 'round' ? hw : dragged.heightMeters / 2;
      const tag = formatCoordTag(dragged.x, dragged.y);
      const tagWidth = round2(tag.length * 0.145 + 0.4);
      drag = {
        guides: `M${dragged.x} -0.14V${dragged.y}M-0.14 ${dragged.y}H${dragged.x}`,
        tag,
        tagTransform: `translate(${round2(dragged.x + hw + 0.25)} ${round2(dragged.y - hh - 0.75)})`,
        tagWidth,
        tagTextX: round2(tagWidth / 2),
      };
    }
    let hint: HintView | null = null;
    if (hinted) {
      const hh = hinted.shape === 'round' ? hinted.widthMeters / 2 : hinted.heightMeters / 2;
      hint = { x: hinted.x, y: round2(hinted.y - hh - 0.45) };
    }
    return { drag, hint };
  });

  protected readonly pinnedHint = PINNED_HINT;

  constructor() {
    this.watchContainerSize();
    this.watchWheel();
    this.registerNudgeShortcuts();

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

  // Pointer interactions ----------------------------------------------------------------------

  protected startPointer(event: PointerEvent): void {
    if (event.button !== 0 || this.gesture) return;
    const svg = event.currentTarget as SVGSVGElement;
    this.cachedRect = null;
    const tableId =
      (event.target as Element | null)?.closest('[data-table-id]')?.getAttribute('data-table-id') ??
      null;
    const table = tableId ? this.floorPlan.tableById().get(tableId) : undefined;
    this.capturePointer(svg, event.pointerId);

    if (table) {
      const rect = this.rectFor(svg);
      const world = screenToWorld(
        event.clientX,
        event.clientY,
        rect,
        this.viewportState.viewport(),
      );
      this.gesture = {
        kind: 'drag',
        svg,
        pointerId: event.pointerId,
        tableId: table.id,
        startX: event.clientX,
        startY: event.clientY,
        grab: { x: world.x - table.x, y: world.y - table.y },
        moved: false,
        rejected: false,
      };
      this.stopEscape = this.shortcuts.register({
        keys: 'Escape',
        label: 'Cancel the drag',
        scope: 'studio',
        run: () => this.cancelDrag(),
      });
    } else {
      this.gesture = {
        kind: 'pan',
        svg,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        origin: this.viewportState.viewport(),
        moved: false,
      };
    }
  }

  protected movePointer(event: PointerEvent): void {
    const gesture = this.gesture;
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    const dx = event.clientX - gesture.startX;
    const dy = event.clientY - gesture.startY;
    if (!gesture.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
    gesture.moved = true;

    if (gesture.kind === 'pan') {
      this.panning.set(true);
      this.viewportState.setViewport({
        ...gesture.origin,
        tx: gesture.origin.tx + dx,
        ty: gesture.origin.ty + dy,
      });
      return;
    }

    const table = this.floorPlan.tableById().get(gesture.tableId);
    if (!table) {
      this.cancelDrag();
      return;
    }
    if (table.pinned) {
      // A pinned table never previews a move; the person is told why, once per gesture.
      if (!gesture.rejected) {
        gesture.rejected = true;
        this.rejectPinned(table.id);
      }
      return;
    }
    const rect = this.rectFor(gesture.svg);
    const world = screenToWorld(event.clientX, event.clientY, rect, this.viewportState.viewport());
    const raw = { x: world.x - gesture.grab.x, y: world.y - gesture.grab.y };
    const snapped = snapDragPosition(
      raw,
      snapStep(event.shiftKey),
      legalCenterRange(table, this.venue()),
    );
    this.dragPreview.set({ tableId: table.id, ...snapped });
  }

  protected endPointer(event: PointerEvent): void {
    const gesture = this.gesture;
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    const preview = this.dragPreview();
    this.finishGesture();

    if (gesture.kind === 'pan') {
      if (!gesture.moved) this.floorPlan.focus(null);
      return;
    }
    if (!gesture.moved) {
      this.floorPlan.focus(gesture.tableId);
      return;
    }
    // One undo step per drag: the store is written once, on release.
    if (preview) this.commands.moveTable(preview.tableId, preview.x, preview.y, 'human');
  }

  protected abortPointer(event: PointerEvent): void {
    if (this.gesture && event.pointerId === this.gesture.pointerId) this.finishGesture();
  }

  /** Drops a drag or pan in progress without changing anything (Escape, a lost pointer). */
  cancelDrag(): void {
    if (this.gesture) this.finishGesture();
  }

  /** Pans (never zooms) so a table that changed off screen is in the middle of the canvas. */
  protected panToTable(tableId: string): void {
    const table = this.floorPlan.tableById().get(tableId);
    if (!table) return;
    this.viewportState.setViewport(
      panToCenter(this.viewportState.viewport(), this.viewportState.container(), {
        x: table.x,
        y: table.y,
      }),
    );
  }

  protected activateTable(tableId: string, event: Event): void {
    event.preventDefault();
    this.floorPlan.focus(tableId);
  }

  private finishGesture(): void {
    const gesture = this.gesture;
    this.gesture = null;
    this.dragPreview.set(null);
    this.panning.set(false);
    this.stopEscape?.();
    this.stopEscape = null;
    if (gesture) this.releasePointer(gesture.svg, gesture.pointerId);
  }

  private capturePointer(svg: SVGSVGElement, pointerId: number): void {
    try {
      svg.setPointerCapture(pointerId);
    } catch {
      // The pointer is already gone (for example a synthetic event); the gesture still works.
    }
  }

  private releasePointer(svg: SVGSVGElement, pointerId: number): void {
    try {
      svg.releasePointerCapture(pointerId);
    } catch {
      // Nothing was captured, so there is nothing to release.
    }
  }

  /** The svg's screen rectangle, read at pointer down and again whenever the viewport changed. */
  private rectFor(svg: SVGSVGElement): ScreenRect {
    const viewport = this.viewportState.viewport();
    if (!this.cachedRect || this.cachedRect.svg !== svg || this.cachedRect.viewport !== viewport) {
      const { left, top, width, height } = svg.getBoundingClientRect();
      this.cachedRect = { svg, viewport, rect: { left, top, width, height } };
    }
    return this.cachedRect.rect;
  }

  /** Shakes a pinned table for 320 ms and shows the hint for 2.2 s. */
  private rejectPinned(tableId: string): void {
    this.stopShake?.();
    this.shakingTableId.set(tableId);
    this.stopShake = this.clock.every(SHAKE_MS, () => {
      this.stopShake?.();
      this.stopShake = null;
      this.shakingTableId.set(null);
    });

    this.stopHint?.();
    this.hintTableId.set(tableId);
    this.stopHint = this.clock.every(HINT_MS, () => {
      this.stopHint?.();
      this.stopHint = null;
      this.hintTableId.set(null);
    });
  }

  /** Moves the focused table by one step. Unlike a drag, an arrow key does not snap to the grid. */
  private nudgeFocused(dx: number, dy: number, step: number): void {
    const table = this.floorPlan.focusedTable();
    if (!table) return;
    if (table.pinned) {
      this.rejectPinned(table.id);
      return;
    }
    const range = legalCenterRange(table, this.venue());
    const clamp = (v: number, lo: number, hi: number): number =>
      Math.min(hi, Math.max(lo, round2(v)));
    this.commands.moveTable(
      table.id,
      clamp(table.x + dx * step, range.minX, range.maxX),
      clamp(table.y + dy * step, range.minY, range.maxY),
      'human',
    );
  }

  private registerNudgeShortcuts(): void {
    const stops = NUDGE_KEYS.flatMap(({ key, dx, dy, name }) => [
      this.shortcuts.register({
        keys: key,
        label: `Nudge the focused table ${name} 25 cm`,
        scope: 'studio',
        run: () => this.nudgeFocused(dx, dy, SNAP_STEP),
      }),
      this.shortcuts.register({
        keys: `Shift+${key}`,
        label: `Nudge the focused table ${name} 5 cm`,
        scope: 'studio',
        run: () => this.nudgeFocused(dx, dy, SNAP_STEP_FINE),
      }),
    ]);
    inject(DestroyRef).onDestroy(() => {
      stops.forEach((stop) => stop());
      this.stopEscape?.();
      this.stopShake?.();
      this.stopHint?.();
    });
  }

  /** Ctrl/⌘ + wheel zooms at the pointer. It must be a non-passive listener to stop page zoom. */
  private watchWheel(): void {
    const zoomAtPointer = (event: WheelEvent): void => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const rect = this.svg().nativeElement.getBoundingClientRect();
      const delta = event.deltaMode === 1 ? event.deltaY * LINE_HEIGHT_PX : event.deltaY;
      this.viewportState.zoomAround(Math.exp(-delta * WHEEL_ZOOM_RATE), {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
      });
    };
    const element = this.host.nativeElement;
    element.addEventListener('wheel', zoomAtPointer, { passive: false });
    inject(DestroyRef).onDestroy(() => element.removeEventListener('wheel', zoomAtPointer));
  }
}
