import type { FixtureNode, Point2D, TableNode, VenueDimensions } from '../../../core/domain/venue';
import { fmtM, nearestPoints, tableShape } from '../../../core/engine/geometry';

/** Trims float noise so generated path strings stay short and stable. */
const n3 = (v: number): number => Math.round(v * 1000) / 1000;

export type Wall = 'north' | 'south' | 'west' | 'east';

/** Width of the wall gap that hides the double wall line behind an entrance. */
const WALL_GAP_DEPTH = 0.25;
const STOOL_PITCH = 0.6;
const STOOL_OFFSET = 0.24;
const LOUVER_PITCH = 0.3;
const DOOR_LEAF_MAX = 1.2;

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DoorArt {
  /** Moves and turns the local frame (origin at the fixture center, +y toward the wall). */
  transform: string;
  gap: Box;
  leaves: string;
  arcs: string;
}

export interface FixtureArt {
  id: string;
  kind: FixtureNode['kind'];
  label: string;
  box: Box;
  /** Path of the louver lines of a stage; empty for other fixtures. */
  louvers: string;
  /** Stool centers of a bar. */
  stools: Point2D[];
  door: DoorArt | null;
  /** The dashed entrance clearance buffer, in world meters. */
  buffer: Box | null;
  labelAt: Point2D;
}

/** The wall a fixture stands closest to. Ties go south, north, west, east. */
function nearestWall(
  f: Pick<FixtureNode, 'x' | 'y' | 'widthMeters' | 'heightMeters'>,
  venue: Pick<VenueDimensions, 'widthMeters' | 'heightMeters'>,
): Wall {
  const distance: Record<Wall, number> = {
    south: venue.heightMeters - (f.y + f.heightMeters / 2),
    north: f.y - f.heightMeters / 2,
    west: f.x - f.widthMeters / 2,
    east: venue.widthMeters - (f.x + f.widthMeters / 2),
  };
  const order: Wall[] = ['south', 'north', 'west', 'east'];
  return order.reduce((best, wall) => (distance[wall] < distance[best] - 1e-9 ? wall : best));
}

const WALL_NORMAL: Record<Wall, Point2D> = {
  south: { x: 0, y: 1 },
  north: { x: 0, y: -1 },
  west: { x: -1, y: 0 },
  east: { x: 1, y: 0 },
};

const WALL_TURN: Record<Wall, number> = { south: 0, west: 90, north: 180, east: -90 };

function doorArt(
  f: FixtureNode,
  venue: VenueDimensions,
  wall: Wall,
): { door: DoorArt; wallDistance: number } {
  const alongX = wall === 'south' || wall === 'north';
  const opening = alongX ? f.widthMeters : f.heightMeters;
  const wallDistance =
    wall === 'south'
      ? venue.heightMeters - f.y
      : wall === 'north'
        ? f.y
        : wall === 'west'
          ? f.x
          : venue.widthMeters - f.x;
  const leaf = Math.min(opening / 2, DOOR_LEAF_MAX);
  const half = opening / 2;
  const d = wallDistance;
  return {
    wallDistance,
    door: {
      transform: `translate(${n3(f.x)} ${n3(f.y)}) rotate(${WALL_TURN[wall]})`,
      gap: { x: -half, y: n3(d - 0.05), width: opening, height: WALL_GAP_DEPTH },
      leaves: `M${n3(-half)} ${n3(d)}V${n3(d - leaf)}M${n3(half)} ${n3(d)}V${n3(d - leaf)}`,
      arcs:
        `M${n3(-half + leaf)} ${n3(d)}A${n3(leaf)} ${n3(leaf)} 0 0 0 ${n3(-half)} ${n3(d - leaf)}` +
        `M${n3(half - leaf)} ${n3(d)}A${n3(leaf)} ${n3(leaf)} 0 0 1 ${n3(half)} ${n3(d - leaf)}`,
    },
  };
}

function louverPath(box: Box): string {
  const segments: string[] = [];
  if (box.width >= box.height) {
    for (let y = box.y + LOUVER_PITCH; y < box.y + box.height - 0.05; y += LOUVER_PITCH) {
      segments.push(`M${n3(box.x)} ${n3(y)}H${n3(box.x + box.width)}`);
    }
  } else {
    for (let x = box.x + LOUVER_PITCH; x < box.x + box.width - 0.05; x += LOUVER_PITCH) {
      segments.push(`M${n3(x)} ${n3(box.y)}V${n3(box.y + box.height)}`);
    }
  }
  return segments.join('');
}

function stoolCenters(box: Box, wall: Wall): Point2D[] {
  const alongY = wall === 'west' || wall === 'east';
  const length = alongY ? box.height : box.width;
  const count = Math.floor(length / STOOL_PITCH + 1e-9);
  const margin = (length - count * STOOL_PITCH) / 2 + STOOL_PITCH / 2;
  const stools: Point2D[] = [];
  for (let i = 0; i < count; i++) {
    const along = margin + i * STOOL_PITCH;
    // The stools stand on the room-facing edge, which is opposite the nearest wall.
    if (alongY) {
      const x = wall === 'west' ? box.x + box.width + STOOL_OFFSET : box.x - STOOL_OFFSET;
      stools.push({ x: n3(x), y: n3(box.y + along) });
    } else {
      const y = wall === 'north' ? box.y + box.height + STOOL_OFFSET : box.y - STOOL_OFFSET;
      stools.push({ x: n3(box.x + along), y: n3(y) });
    }
  }
  return stools;
}

/** Everything the canvas needs to draw one fixture (R6.8 layer 3). */
export function fixtureArt(f: FixtureNode, venue: VenueDimensions): FixtureArt {
  const box: Box = {
    x: n3(f.x - f.widthMeters / 2),
    y: n3(f.y - f.heightMeters / 2),
    width: f.widthMeters,
    height: f.heightMeters,
  };
  const wall = nearestWall(f, venue);
  const art: FixtureArt = {
    id: f.id,
    kind: f.kind,
    label: f.label,
    box,
    louvers: f.kind === 'stage' ? louverPath(box) : '',
    stools: f.kind === 'bar' ? stoolCenters(box, wall) : [],
    door: null,
    buffer: null,
    labelAt: { x: f.x, y: f.y },
  };

  if (f.kind === 'entrance') {
    const { door, wallDistance } = doorArt(f, venue, wall);
    const clearance = venue.entranceClearanceMeters;
    art.door = door;
    art.buffer = {
      x: n3(box.x - clearance),
      y: n3(box.y - clearance),
      width: n3(box.width + clearance * 2),
      height: n3(box.height + clearance * 2),
    };
    // The label sits outside the wall so the door swings stay clear.
    const normal = WALL_NORMAL[wall];
    art.labelAt = {
      x: n3(f.x + normal.x * (wallDistance + 0.62)),
      y: n3(f.y + normal.y * (wallDistance + 0.62)),
    };
  } else if (f.kind === 'pillar') {
    art.labelAt = { x: f.x, y: n3(box.y + box.height + 0.34) };
  }
  return art;
}

export interface RulerArt {
  /** Tick marks along the top wall and the left wall. */
  topTicks: string;
  leftTicks: string;
  topLabels: { x: number; text: string }[];
  leftLabels: { y: number; text: string }[];
}

const WALL_OFFSET = 0.14;
const TICK_SHORT = 0.12;
const TICK_LONG = 0.28;

/** Ticks every meter (long every 2 m) and labels every 2 m, outside the double wall. */
export function rulerArt(venue: Pick<VenueDimensions, 'widthMeters' | 'heightMeters'>): RulerArt {
  const ticks = (length: number, top: boolean): string => {
    let d = '';
    for (let i = 0; i <= length + 1e-9; i++) {
      const tick = i % 2 === 0 ? TICK_LONG : TICK_SHORT;
      d += top ? `M${i} ${-WALL_OFFSET}v${-tick}` : `M${-WALL_OFFSET} ${i}h${-tick}`;
    }
    return d;
  };
  const labelEvery = (length: number): number[] => {
    const values: number[] = [];
    for (let i = 0; i <= length + 1e-9; i += 2) values.push(i);
    return values;
  };
  return {
    topTicks: ticks(venue.widthMeters, true),
    leftTicks: ticks(venue.heightMeters, false),
    topLabels: labelEvery(venue.widthMeters).map((x) => ({ x, text: `${x}m` })),
    leftLabels: labelEvery(venue.heightMeters).map((y) => ({ y, text: `${y}m` })),
  };
}

/** VIP accent (R6.8 layer 5): four corner brackets on a rectangle, a 70° arc at the north-east of a circle. */
export function vipAccentPath(hw: number, hh: number, round: boolean): string {
  if (round) {
    const at = (deg: number): string =>
      `${n3(hw * Math.cos((deg * Math.PI) / 180))} ${n3(hw * Math.sin((deg * Math.PI) / 180))}`;
    return `M${at(-80)}A${n3(hw)} ${n3(hw)} 0 0 1 ${at(-10)}`;
  }
  const c = 0.3;
  return (
    `M${n3(-hw)} ${n3(-hh + c)}V${n3(-hh)}H${n3(-hw + c)}` +
    `M${n3(hw - c)} ${n3(-hh)}H${n3(hw)}V${n3(-hh + c)}` +
    `M${n3(hw)} ${n3(hh - c)}V${n3(hh)}H${n3(hw - c)}` +
    `M${n3(-hw + c)} ${n3(hh)}H${n3(-hw)}V${n3(hh - c)}`
  );
}

/** A 0.22 m padlock, centered on the origin: the shackle path. The body is a rectangle in the template. */
export const LOCK_SHACKLE = 'M-0.06 -0.01V-0.06A0.06 0.06 0 0 1 0.06 -0.06V-0.01';

/** Half extents of a table: `hw` is the radius of a round table. */
export interface OutlineShape {
  round: boolean;
  hw: number;
  hh: number;
}

/** A circle or a rounded rectangle, centered on the origin, ready for the template. */
export interface Outline {
  round: boolean;
  r: number;
  x: number;
  y: number;
  width: number;
  height: number;
  rx: number;
}

/** Corner radius of a rectangular table body, in meters. */
const TABLE_CORNER = 0.12;

/** The table outline grown by `offset` meters on every side (the corner radius grows with it). */
export function outline(shape: OutlineShape, offset = 0): Outline {
  const hw = shape.hw + offset;
  const hh = shape.hh + offset;
  return {
    round: shape.round,
    r: n3(hw),
    x: n3(-hw),
    y: n3(-hh),
    width: n3(hw * 2),
    height: n3(hh * 2),
    rx: n3(TABLE_CORNER + offset),
  };
}

/** The outline shape of a table: a circle (`hw` = radius) or a rectangle. */
export function tableOutlineShape(
  t: Pick<TableNode, 'shape' | 'widthMeters' | 'heightMeters'>,
): OutlineShape {
  const round = t.shape === 'round';
  const hw = t.widthMeters / 2;
  return { round, hw, hh: round ? hw : t.heightMeters / 2 };
}

/** A walkway or overlap dimension line between two tables (R6.8 layer 7). */
export interface DimensionArt {
  /** The two points that realise the gap, in world meters. */
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Perpendicular end ticks, 0.15 m long. */
  ticks: string;
  /** `0.65m < 1.20m` (the gap is negative when the tables overlap). */
  label: string;
  /** The pill behind the label, centered on the midpoint. */
  pill: Box;
  labelAt: Point2D;
}

const TICK_LENGTH = 0.15;
const PILL_HEIGHT = 0.4;
const PILL_CHAR_WIDTH = 0.145;

export function dimensionArt(
  a: Pick<TableNode, 'shape' | 'x' | 'y' | 'widthMeters' | 'heightMeters'>,
  b: Pick<TableNode, 'shape' | 'x' | 'y' | 'widthMeters' | 'heightMeters'>,
  minWalkway: number,
): DimensionArt {
  const { pa, pb, gap } = nearestPoints(tableShape(a), tableShape(b));
  const dx = pb.x - pa.x;
  const dy = pb.y - pa.y;
  const length = Math.hypot(dx, dy);
  // Overlapping tables have no gap to draw along, so the ticks stand on a horizontal line.
  const dir = length < 1e-6 ? { x: 1, y: 0 } : { x: dx / length, y: dy / length };
  // Each tick crosses the dimension line at a right angle, half of it on either side.
  const half = TICK_LENGTH / 2;
  const perp = { x: -dir.y * half, y: dir.x * half };
  const tick = (p: Point2D): string =>
    `M${n3(p.x - perp.x)} ${n3(p.y - perp.y)}L${n3(p.x + perp.x)} ${n3(p.y + perp.y)}`;

  const label = `${fmtM(gap)} < ${fmtM(minWalkway)}`;
  const mid = { x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 };
  const width = n3(label.length * PILL_CHAR_WIDTH + 0.3);
  return {
    x1: n3(pa.x),
    y1: n3(pa.y),
    x2: n3(pb.x),
    y2: n3(pb.y),
    ticks: tick(pa) + tick(pb),
    label,
    pill: { x: n3(mid.x - width / 2), y: n3(mid.y - PILL_HEIGHT / 2), width, height: PILL_HEIGHT },
    labelAt: { x: n3(mid.x), y: n3(mid.y) },
  };
}
