import type { FixtureNode, Point2D, TableNode, VenueDimensions } from '../domain/venue';

/** Tolerance for every rule comparison; a violation exists when `gap < threshold - EPS`. */
export const EPS = 1e-6;

/** Round to 0.01 m. The 1e-9 nudge keeps values like 1.005 from rounding the wrong way. */
export const round2 = (v: number): number =>
  Math.round((v + Math.sign(v) * 1e-9) * 100) / 100 + 0; // `+ 0` turns -0 into 0
export const snapTo = (v: number, step: number): number => round2(Math.round(v / step) * step);
export const ceilTo = (v: number, step: number): number => round2(Math.ceil((v - EPS) / step) * step);
export const floorTo = (v: number, step: number): number =>
  round2(Math.floor((v + EPS) / step) * step);
export const fmtM = (v: number): string => `${v.toFixed(2)}m`;
export const fmtVenue = (v: number): string => `${v.toFixed(1)}m`;

export interface Circle {
  kind: 'circle';
  cx: number;
  cy: number;
  r: number;
}

export interface Rect {
  kind: 'rect';
  cx: number;
  cy: number;
  hw: number;
  hh: number;
}

export type Shape = Circle | Rect;

export interface Bounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface NearestPoints {
  pa: Point2D;
  pb: Point2D;
  gap: number;
}

export interface CenterRange {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export interface Separation {
  axis: 'x' | 'y';
  op: '>=' | '<=';
  value: number;
}

export function tableShape(
  t: Pick<TableNode, 'shape' | 'x' | 'y' | 'widthMeters' | 'heightMeters'>,
): Shape {
  return t.shape === 'round'
    ? { kind: 'circle', cx: t.x, cy: t.y, r: t.widthMeters / 2 }
    : { kind: 'rect', cx: t.x, cy: t.y, hw: t.widthMeters / 2, hh: t.heightMeters / 2 };
}

export function fixtureShape(
  f: Pick<FixtureNode, 'x' | 'y' | 'widthMeters' | 'heightMeters'>,
): Rect {
  return { kind: 'rect', cx: f.x, cy: f.y, hw: f.widthMeters / 2, hh: f.heightMeters / 2 };
}

export function bounds(s: Shape): Bounds {
  const hw = s.kind === 'circle' ? s.r : s.hw;
  const hh = s.kind === 'circle' ? s.r : s.hh;
  return { left: s.cx - hw, right: s.cx + hw, top: s.cy - hh, bottom: s.cy + hh };
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

function unit(dx: number, dy: number): Point2D | null {
  const len = Math.hypot(dx, dy);
  return len < EPS ? null : { x: dx / len, y: dy / len };
}

/** Edge-to-edge distance. Negative when the shapes overlap; the magnitude is the minimum penetration. */
export function signedGap(a: Shape, b: Shape): number {
  if (a.kind === 'circle' && b.kind === 'circle') {
    return Math.hypot(a.cx - b.cx, a.cy - b.cy) - a.r - b.r;
  }
  if (a.kind === 'circle' && b.kind === 'rect') return circleRectGap(a, b);
  if (a.kind === 'rect' && b.kind === 'circle') return circleRectGap(b, a);
  return rectRectGap(a as Rect, b as Rect);
}

function circleRectGap(c: Circle, rect: Rect): number {
  const bb = bounds(rect);
  const strictlyInside = c.cx > bb.left && c.cx < bb.right && c.cy > bb.top && c.cy < bb.bottom;
  if (strictlyInside) {
    return -Math.min(c.cx - bb.left, bb.right - c.cx, c.cy - bb.top, bb.bottom - c.cy) - c.r;
  }
  const qx = clamp(c.cx, bb.left, bb.right);
  const qy = clamp(c.cy, bb.top, bb.bottom);
  return Math.hypot(c.cx - qx, c.cy - qy) - c.r;
}

function rectRectGap(a: Rect, b: Rect): number {
  const A = bounds(a);
  const B = bounds(b);
  const gx = Math.max(A.left - B.right, B.left - A.right);
  const gy = Math.max(A.top - B.bottom, B.top - A.bottom);
  return gx >= 0 && gy >= 0 ? Math.hypot(gx, gy) : Math.max(gx, gy);
}

/** The pair of points that realise the gap, for dimension lines. `|pa - pb| === |gap|`. */
export function nearestPoints(a: Shape, b: Shape): NearestPoints {
  const gap = signedGap(a, b);
  if (a.kind === 'circle' && b.kind === 'circle') {
    const d = unit(b.cx - a.cx, b.cy - a.cy) ?? { x: 1, y: 0 };
    return {
      pa: { x: a.cx + d.x * a.r, y: a.cy + d.y * a.r },
      pb: { x: b.cx - d.x * b.r, y: b.cy - d.y * b.r },
      gap,
    };
  }
  if (a.kind === 'circle' && b.kind === 'rect') {
    const { pc, pr } = circleRectPoints(a, b);
    return { pa: pc, pb: pr, gap };
  }
  if (a.kind === 'rect' && b.kind === 'circle') {
    const { pc, pr } = circleRectPoints(b, a);
    return { pa: pr, pb: pc, gap };
  }
  const { pa, pb } = rectRectPoints(a as Rect, b as Rect);
  return { pa, pb, gap };
}

function circleRectPoints(c: Circle, rect: Rect): { pc: Point2D; pr: Point2D } {
  const bb = bounds(rect);
  const q = { x: clamp(c.cx, bb.left, bb.right), y: clamp(c.cy, bb.top, bb.bottom) };
  const d = unit(c.cx - q.x, c.cy - q.y);
  if (d) {
    return { pc: { x: c.cx - d.x * c.r, y: c.cy - d.y * c.r }, pr: q };
  }
  // Center inside (or on the border of) the rectangle: project onto the nearest edge.
  const edges = [
    { dist: c.cx - bb.left, n: { x: -1, y: 0 }, p: { x: bb.left, y: c.cy } },
    { dist: bb.right - c.cx, n: { x: 1, y: 0 }, p: { x: bb.right, y: c.cy } },
    { dist: c.cy - bb.top, n: { x: 0, y: -1 }, p: { x: c.cx, y: bb.top } },
    { dist: bb.bottom - c.cy, n: { x: 0, y: 1 }, p: { x: c.cx, y: bb.bottom } },
  ];
  const nearest = edges.reduce((best, e) => (e.dist < best.dist ? e : best));
  return {
    pc: { x: c.cx - nearest.n.x * c.r, y: c.cy - nearest.n.y * c.r },
    pr: nearest.p,
  };
}

function rectRectPoints(a: Rect, b: Rect): { pa: Point2D; pb: Point2D } {
  const A = bounds(a);
  const B = bounds(b);
  const gx = Math.max(A.left - B.right, B.left - A.right);
  const gy = Math.max(A.top - B.bottom, B.top - A.bottom);
  const aIsWest = B.left - A.right >= A.left - B.right;
  const aIsNorth = B.top - A.bottom >= A.top - B.bottom;
  const xA = aIsWest ? A.right : A.left;
  const xB = aIsWest ? B.left : B.right;
  const yA = aIsNorth ? A.bottom : A.top;
  const yB = aIsNorth ? B.top : B.bottom;

  if (gx >= 0 && gy < 0) {
    const y = (Math.max(A.top, B.top) + Math.min(A.bottom, B.bottom)) / 2;
    return { pa: { x: xA, y }, pb: { x: xB, y } };
  }
  if (gy >= 0 && gx < 0) {
    const x = (Math.max(A.left, B.left) + Math.min(A.right, B.right)) / 2;
    return { pa: { x, y: yA }, pb: { x, y: yB } };
  }
  if (gx >= 0 && gy >= 0) {
    return { pa: { x: xA, y: yA }, pb: { x: xB, y: yB } };
  }
  const center = {
    x: (Math.max(A.left, B.left) + Math.min(A.right, B.right)) / 2,
    y: (Math.max(A.top, B.top) + Math.min(A.bottom, B.bottom)) / 2,
  };
  return { pa: center, pb: { ...center } };
}

function centerRangeFor(s: Shape, venue: VenueDimensions): CenterRange {
  const hw = s.kind === 'circle' ? s.r : s.hw;
  const hh = s.kind === 'circle' ? s.r : s.hh;
  return {
    minX: round2(hw),
    maxX: round2(venue.widthMeters - hw),
    minY: round2(hh),
    maxY: round2(venue.heightMeters - hh),
  };
}

/** Center positions that keep the whole table inside the room. */
export function legalCenterRange(
  table: Pick<TableNode, 'shape' | 'x' | 'y' | 'widthMeters' | 'heightMeters'>,
  venue: VenueDimensions,
): CenterRange {
  return centerRangeFor(tableShape(table), venue);
}

const SEARCH_STEP = 0.05;
const SEARCH_MAX_STEPS = 160;

/**
 * Finds the nearest single-axis move of `mover` that opens a gap of at least `required`
 * to `other`, in 0.05 m steps up to 8 m. Pairwise only; callers must say "e.g.".
 */
export function suggestSeparation(
  mover: Shape,
  other: Shape,
  required: number,
  venue: VenueDimensions,
): Separation | null {
  const { pa, pb, gap } = nearestPoints(mover, other);
  // For overlapping shapes `pa - pb` points *toward* the other shape, which would suggest moving
  // through it. Use the center-to-center direction there (the same fallback R4.3 uses for
  // degenerate vectors); separated pairs, including the seed, keep `pa - pb`.
  let vx = gap < 0 ? 0 : pa.x - pb.x;
  let vy = gap < 0 ? 0 : pa.y - pb.y;
  if (Math.hypot(vx, vy) < EPS) {
    vx = mover.cx - other.cx;
    vy = mover.cy - other.cy;
    if (Math.hypot(vx, vy) < EPS) {
      vx = 1;
      vy = 0;
    }
  }
  const sx = vx >= 0 ? 1 : -1;
  const sy = vy >= 0 ? 1 : -1;
  const dominantIsX = Math.abs(vx) >= Math.abs(vy);
  const candidates: Array<{ axis: 'x' | 'y'; sign: 1 | -1 }> = dominantIsX
    ? [
        { axis: 'x', sign: sx },
        { axis: 'y', sign: sy },
        { axis: 'x', sign: -sx as 1 | -1 },
        { axis: 'y', sign: -sy as 1 | -1 },
      ]
    : [
        { axis: 'y', sign: sy },
        { axis: 'x', sign: sx },
        { axis: 'y', sign: -sy as 1 | -1 },
        { axis: 'x', sign: -sx as 1 | -1 },
      ];

  const range = centerRangeFor(mover, venue);
  for (const { axis, sign } of candidates) {
    const start = axis === 'x' ? mover.cx : mover.cy;
    const lo = axis === 'x' ? range.minX : range.minY;
    const hi = axis === 'x' ? range.maxX : range.maxY;
    for (let k = 1; k <= SEARCH_MAX_STEPS; k++) {
      const value = round2(start + sign * k * SEARCH_STEP);
      if (value < lo - EPS || value > hi + EPS) break;
      const moved: Shape =
        axis === 'x' ? { ...mover, cx: value } : { ...mover, cy: value };
      if (signedGap(moved, other) >= required - EPS) {
        return { axis, op: sign > 0 ? '>=' : '<=', value };
      }
    }
  }
  return null;
}
