import type { Point2D, TableNode, VenueDimensions } from '../../core/domain/venue';
import { round2, snapTo, type CenterRange } from '../../core/engine/geometry';

/** Pixels per meter at zoom 1. */
export const BASE_PX_PER_M = 48;
export const ZOOM_MIN = 0.4;
export const ZOOM_MAX = 3;

/** Normal drag snap (25 cm) and the fine snap used while Shift is held (5 cm). */
export const SNAP_STEP = 0.25;
export const SNAP_STEP_FINE = 0.05;

/** Pan (`tx`, `ty`, in CSS px) and zoom of the world group. */
export interface Viewport {
  tx: number;
  ty: number;
  zoom: number;
}

/** The size of the canvas container in CSS px. */
export interface ContainerSize {
  width: number;
  height: number;
}

/** Position and size of the `<svg>` on screen (what `getBoundingClientRect()` returns). */
export interface ScreenRect extends ContainerSize {
  left: number;
  top: number;
}

/** An axis-aligned rectangle in world meters. */
export interface WorldRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export const DEFAULT_VIEWPORT: Readonly<Viewport> = { tx: 0, ty: 0, zoom: 1 };

/** Pixels per meter at the viewport's zoom. */
export const k = (vp: Viewport): number => BASE_PX_PER_M * vp.zoom;

export const clampZoom = (zoom: number): number => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));

export function screenToWorld(
  clientX: number,
  clientY: number,
  rect: Pick<ScreenRect, 'left' | 'top'>,
  vp: Viewport,
): Point2D {
  const scale = k(vp);
  return { x: (clientX - rect.left - vp.tx) / scale, y: (clientY - rect.top - vp.ty) / scale };
}

export function worldToScreen(
  x: number,
  y: number,
  rect: Pick<ScreenRect, 'left' | 'top'>,
  vp: Viewport,
): Point2D {
  const scale = k(vp);
  return { x: rect.left + vp.tx + x * scale, y: rect.top + vp.ty + y * scale };
}

/**
 * Scales by `factor` (clamped to the zoom limits) and keeps the world point under `anchor` fixed.
 * `anchor` is in container px, measured from the top-left corner of the canvas.
 */
export function zoomAt(vp: Viewport, factor: number, anchor: Point2D): Viewport {
  const zoom = clampZoom(vp.zoom * factor);
  const ratio = (BASE_PX_PER_M * zoom) / k(vp);
  return {
    tx: anchor.x - (anchor.x - vp.tx) * ratio,
    ty: anchor.y - (anchor.y - vp.ty) * ratio,
    zoom,
  };
}

/**
 * Zoom and pan that show the whole room, centered in the container with `padding` on every side and
 * `dockReserve` extra px at the bottom for the floating dock.
 */
export function fitView(
  container: ContainerSize,
  venue: Pick<VenueDimensions, 'widthMeters' | 'heightMeters'>,
  padding = 48,
  dockReserve = 72,
): Viewport {
  const availableWidth = container.width - padding * 2;
  const availableHeight = container.height - padding * 2 - dockReserve;
  if (availableWidth <= 0 || availableHeight <= 0) return { ...DEFAULT_VIEWPORT };

  const zoom = clampZoom(
    Math.min(
      availableWidth / (venue.widthMeters * BASE_PX_PER_M),
      availableHeight / (venue.heightMeters * BASE_PX_PER_M),
    ),
  );
  const scale = BASE_PX_PER_M * zoom;
  return {
    tx: padding + (availableWidth - venue.widthMeters * scale) / 2,
    ty: padding + (availableHeight - venue.heightMeters * scale) / 2,
    zoom,
  };
}

/** The part of the world that is on screen, in meters. */
export function visibleWorldRect(container: ContainerSize, vp: Viewport): WorldRect {
  const scale = k(vp);
  return {
    left: -vp.tx / scale,
    top: -vp.ty / scale,
    right: (container.width - vp.tx) / scale,
    bottom: (container.height - vp.ty) / scale,
  };
}

/** Pans (never zooms) so the world point `target` sits at the center of the container. */
export function panToCenter(vp: Viewport, container: ContainerSize, target: Point2D): Viewport {
  const scale = k(vp);
  return {
    ...vp,
    tx: container.width / 2 - target.x * scale,
    ty: container.height / 2 - target.y * scale,
  };
}

/** The snap step for a drag: 5 cm with Shift, 25 cm otherwise. */
export const snapStep = (shift: boolean): number => (shift ? SNAP_STEP_FINE : SNAP_STEP);

/** Snaps a raw center to the grid, then keeps it inside the legal range, rounded to 1 cm. */
export function snapDragPosition(raw: Point2D, step: number, range: CenterRange): Point2D {
  const clamp = (v: number, lo: number, hi: number): number =>
    round2(Math.min(hi, Math.max(lo, v)));
  return {
    x: clamp(snapTo(raw.x, step), range.minX, range.maxX),
    y: clamp(snapTo(raw.y, step), range.minY, range.maxY),
  };
}

/** Distance from a chair center to the table edge. */
export const CHAIR_GAP_M = 0.28;

/** A chair position relative to the table center, in meters. `index` is the seat slot. */
export interface ChairPosition {
  index: number;
  x: number;
  y: number;
}

/**
 * Where the `count` chairs of a table sit, relative to its center.
 * Round tables spread chairs evenly from the top, clockwise. Rectangular tables put `ceil(n/2)` on
 * one long side and `floor(n/2)` on the other, evenly spaced; the long side is the larger of the two
 * dimensions.
 */
export function chairLayout(
  table: Pick<TableNode, 'shape' | 'widthMeters' | 'heightMeters'>,
  count: number,
): ChairPosition[] {
  const n = Math.max(0, Math.floor(count));
  const chairs: ChairPosition[] = [];

  if (table.shape === 'round') {
    const radius = table.widthMeters / 2 + CHAIR_GAP_M;
    for (let i = 0; i < n; i++) {
      const theta = -Math.PI / 2 + (2 * Math.PI * i) / n;
      chairs.push({ index: i, x: Math.cos(theta) * radius, y: Math.sin(theta) * radius });
    }
    return chairs;
  }

  const horizontal = table.widthMeters >= table.heightMeters;
  const long = horizontal ? table.widthMeters : table.heightMeters;
  const short = horizontal ? table.heightMeters : table.widthMeters;
  const offset = short / 2 + CHAIR_GAP_M;
  const sideA = Math.ceil(n / 2);
  const sideB = n - sideA;
  const place = (side: number, count_: number, i: number, index: number): void => {
    const along = -long / 2 + (long * (i + 0.5)) / count_;
    const across = side * offset;
    chairs.push(horizontal ? { index, x: along, y: across } : { index, x: across, y: along });
  };
  for (let i = 0; i < sideA; i++) place(-1, sideA, i, i);
  for (let i = 0; i < sideB; i++) place(1, sideB, i, sideA + i);
  return chairs;
}

/** `x 12.25m · y 6.50m` */
export const formatCoordTag = (x: number, y: number): string =>
  `x ${x.toFixed(2)}m · y ${y.toFixed(2)}m`;
