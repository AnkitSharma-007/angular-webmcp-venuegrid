import type { TableNode, VenueDimensions } from '../domain/venue';
import {
  EPS,
  bounds,
  ceilTo,
  floorTo,
  fixtureShape,
  fmtM,
  fmtVenue,
  legalCenterRange,
  nearestPoints,
  round2,
  signedGap,
  snapTo,
  suggestSeparation,
  tableShape,
  type Shape,
} from './geometry';

const VENUE: VenueDimensions = {
  widthMeters: 20,
  heightMeters: 14,
  minWalkwayMeters: 1.2,
  entranceClearanceMeters: 1.5,
};

const circle = (cx: number, cy: number, r: number): Shape => ({ kind: 'circle', cx, cy, r });
const rect = (cx: number, cy: number, hw: number, hh: number): Shape => ({
  kind: 'rect',
  cx,
  cy,
  hw,
  hh,
});

const table = (over: Partial<TableNode>): TableNode => ({
  id: 't',
  label: 'T',
  shape: 'round',
  x: 0,
  y: 0,
  widthMeters: 2,
  heightMeters: 2,
  capacity: 6,
  isVipZone: false,
  pinned: false,
  ...over,
});

const T4 = table({
  id: 'table_4',
  shape: 'rectangular',
  x: 11.5,
  y: 7.8,
  widthMeters: 3,
  heightMeters: 1.6,
});
const T5 = table({
  id: 'table_5',
  shape: 'round',
  x: 14.65,
  y: 7.8,
  widthMeters: 2,
  heightMeters: 2,
});

describe('numeric helpers', () => {
  it('round2 rounds to 0.01 and never yields -0', () => {
    expect(round2(1.005)).toBe(1.01);
    expect(round2(-1.005)).toBe(-1.01);
    expect(Object.is(round2(-0.0001), 0)).toBe(true);
  });

  it('ceilTo does not fall into the IEEE trap', () => {
    expect(ceilTo(15.2, 0.05)).toBe(15.2);
    expect(ceilTo(15.21, 0.05)).toBe(15.25);
  });

  it('floorTo is EPS tolerant', () => {
    expect(floorTo(18.5, 0.05)).toBe(18.5);
    expect(floorTo(18.54, 0.05)).toBe(18.5);
  });

  it('snapTo snaps to the nearest step', () => {
    expect(snapTo(12.13, 0.25)).toBe(12.25);
    expect(snapTo(12.13, 0.05)).toBe(12.15);
  });

  it('formats meters', () => {
    expect(fmtM(0.65)).toBe('0.65m');
    expect(fmtM(15.2)).toBe('15.20m');
    expect(fmtVenue(20)).toBe('20.0m');
  });
});

describe('shapes', () => {
  it('builds circles for round tables and rects for rectangular ones', () => {
    expect(tableShape(T5)).toEqual({ kind: 'circle', cx: 14.65, cy: 7.8, r: 1 });
    expect(tableShape(T4)).toEqual({ kind: 'rect', cx: 11.5, cy: 7.8, hw: 1.5, hh: 0.8 });
  });

  it('builds rects for fixtures', () => {
    expect(fixtureShape({ x: 10, y: 1.1, widthMeters: 9, heightMeters: 1.8 })).toEqual({
      kind: 'rect',
      cx: 10,
      cy: 1.1,
      hw: 4.5,
      hh: 0.9,
    });
  });

  it('computes bounds', () => {
    const b = bounds(rect(10, 1.1, 4.5, 0.9));
    expect(b.left).toBeCloseTo(5.5, 9);
    expect(b.right).toBeCloseTo(14.5, 9);
    expect(b.top).toBeCloseTo(0.2, 9);
    expect(b.bottom).toBeCloseTo(2.0, 9);
    expect(bounds(circle(5, 5, 1))).toEqual({ left: 4, right: 6, top: 4, bottom: 6 });
  });
});

describe('signedGap', () => {
  const cases: Array<[string, Shape, Shape, number]> = [
    ['circle-circle separated', circle(0, 0, 1), circle(2.5, 0, 1), 0.5],
    ['circle-circle touching', circle(0, 0, 1), circle(2, 0, 1), 0],
    ['circle-circle overlapping', circle(0, 0, 1), circle(1.7, 0, 1), -0.3],
    ['rect-rect horizontal', rect(0, 0, 1, 1), rect(4, 0, 1, 1), 2],
    ['rect-rect vertical', rect(0, 0, 1, 1), rect(0, 5, 1, 1), 3],
    ['rect-rect diagonal 3-4-5', rect(0, 0, 1, 1), rect(5, 6, 1, 1), 5],
    ['rect-rect overlapping (min penetration)', rect(0, 0, 1, 1), rect(1.5, 0.5, 1, 1), -0.5],
    ['circle-rect side', circle(4, 0, 1), rect(0, 0, 1, 1), 2],
    ['circle-rect corner', circle(4, 5, 1), rect(0, 0, 1, 1), 4],
    ['circle-rect inside', circle(0.2, 0, 0.5), rect(0, 0, 1, 1), -(0.8 + 0.5)],
  ];

  it.each(cases)('%s', (_name, a, b, expected) => {
    expect(signedGap(a, b)).toBeCloseTo(expected, 9);
  });

  it.each(cases)('%s is symmetric', (_name, a, b) => {
    expect(signedGap(a, b)).toBeCloseTo(signedGap(b, a), 12);
  });

  it('measures the seed pair table_4 / table_5 as 0.65', () => {
    expect(Math.abs(signedGap(tableShape(T5), tableShape(T4)) - 0.65)).toBeLessThan(1e-9);
  });

  it('passes the walkway rule after table_5.x = 15.2', () => {
    const moved = tableShape({ ...T5, x: 15.2 });
    expect(signedGap(moved, tableShape(T4))).toBeGreaterThanOrEqual(1.2 - EPS);
  });
});

describe('nearestPoints', () => {
  const lengthOf = (r: ReturnType<typeof nearestPoints>) =>
    Math.hypot(r.pa.x - r.pb.x, r.pa.y - r.pb.y);

  it('circle-circle follows the center line', () => {
    const r = nearestPoints(circle(0, 0, 1), circle(4, 0, 1));
    expect(r.pa).toEqual({ x: 1, y: 0 });
    expect(r.pb).toEqual({ x: 3, y: 0 });
    expect(r.gap).toBeCloseTo(2, 9);
  });

  it('circle-circle handles coincident centers', () => {
    const r = nearestPoints(circle(2, 2, 1), circle(2, 2, 1));
    expect(r.pa).toEqual({ x: 3, y: 2 });
    expect(r.pb).toEqual({ x: 1, y: 2 });
    expect(r.gap).toBeCloseTo(-2, 9);
  });

  it('circle-rect uses the clamped point', () => {
    const r = nearestPoints(circle(4, 0, 1), rect(0, 0, 1, 1));
    expect(r.pa).toEqual({ x: 3, y: 0 });
    expect(r.pb).toEqual({ x: 1, y: 0 });
  });

  it('rect-circle returns points in argument order', () => {
    const r = nearestPoints(rect(0, 0, 1, 1), circle(4, 0, 1));
    expect(r.pa).toEqual({ x: 1, y: 0 });
    expect(r.pb).toEqual({ x: 3, y: 0 });
  });

  it('circle inside a rect projects onto the nearest edge', () => {
    const r = nearestPoints(circle(0.2, 0, 0.5), rect(0, 0, 1, 1));
    expect(r.pb).toEqual({ x: 1, y: 0 });
    expect(lengthOf(r)).toBeCloseTo(Math.abs(r.gap), 9);
  });

  it('rect-rect facing edges use the midpoint of the overlap', () => {
    const r = nearestPoints(rect(0, 0, 1, 1), rect(4, 0.5, 1, 1));
    expect(r.pa).toEqual({ x: 1, y: 0.25 });
    expect(r.pb).toEqual({ x: 3, y: 0.25 });
  });

  it('rect-rect vertical facing edges', () => {
    const r = nearestPoints(rect(0, 0, 1, 1), rect(0.5, 5, 1, 1));
    expect(r.pa).toEqual({ x: 0.25, y: 1 });
    expect(r.pb).toEqual({ x: 0.25, y: 4 });
  });

  it('rect-rect diagonal uses the nearest corners', () => {
    const r = nearestPoints(rect(0, 0, 1, 1), rect(5, 6, 1, 1));
    expect(r.pa).toEqual({ x: 1, y: 1 });
    expect(r.pb).toEqual({ x: 4, y: 5 });
    expect(lengthOf(r)).toBeCloseTo(5, 9);
  });

  it('rect-rect overlap collapses to the center of the intersection', () => {
    const r = nearestPoints(rect(0, 0, 1, 1), rect(1.5, 0.5, 1, 1));
    expect(r.pa).toEqual({ x: 0.75, y: 0.25 });
    expect(r.pb).toEqual(r.pa);
  });

  it('the segment length equals |gap| for separated pairs', () => {
    const pairs: Array<[Shape, Shape]> = [
      [circle(0, 0, 1), circle(3, 4, 1)],
      [circle(4, 5, 1), rect(0, 0, 1, 1)],
      [rect(0, 0, 1, 1), rect(5, 6, 1, 1)],
    ];
    for (const [a, b] of pairs) {
      const r = nearestPoints(a, b);
      expect(lengthOf(r)).toBeCloseTo(Math.abs(r.gap), 9);
    }
  });
});

describe('legalCenterRange', () => {
  it('keeps a 3.0 x 1.6 rectangle inside a 20 x 14 room', () => {
    expect(legalCenterRange(T4, VENUE)).toEqual({ minX: 1.5, maxX: 18.5, minY: 0.8, maxY: 13.2 });
  });

  it('uses the radius for round tables', () => {
    expect(legalCenterRange(T5, VENUE)).toEqual({ minX: 1, maxX: 19, minY: 1, maxY: 13 });
  });
});

describe('suggestSeparation', () => {
  it('moves table_5 east to 15.2 for the seed walkway issue', () => {
    expect(suggestSeparation(tableShape(T5), tableShape(T4), 1.2, VENUE)).toEqual({
      axis: 'x',
      op: '>=',
      value: 15.2,
    });
  });

  it('goes west when the mover sits west of the other shape', () => {
    const mover = circle(5, 7, 1);
    const other = rect(8, 7, 1, 1);
    expect(suggestSeparation(mover, other, 1.2, VENUE)).toEqual({
      axis: 'x',
      op: '<=',
      value: 4.8,
    });
  });

  it('falls back to the next candidate when the first runs into a wall', () => {
    // Pushing east would leave the room (maxX = 19, gap there is only 1.0), so it tries y.
    const mover = circle(18, 7, 1);
    const other = rect(16, 7, 1, 1);
    const result = suggestSeparation(mover, other, 1.2, VENUE);
    expect(result).not.toBeNull();
    expect(result?.axis).toBe('y');
    expect(result?.op).toBe('>=');
  });

  it('returns null when no candidate fits inside the room', () => {
    const tiny: VenueDimensions = { ...VENUE, widthMeters: 2, heightMeters: 2 };
    expect(suggestSeparation(circle(1, 1, 1), circle(1, 1, 0.5), 1.2, tiny)).toBeNull();
  });

  it('pushes an overlapping mover away from the other shape, not through it', () => {
    expect(suggestSeparation(circle(6.7, 7, 1), circle(5, 7, 1), 1.2, VENUE)).toEqual({
      axis: 'x',
      op: '>=',
      value: 8.2,
    });
    expect(suggestSeparation(circle(10, 2.5, 1), rect(10, 1.1, 4.5, 0.9), 0, VENUE)).toEqual({
      axis: 'y',
      op: '>=',
      value: 3,
    });
  });

  it('copes with coincident centers', () => {
    const result = suggestSeparation(circle(10, 7, 1), circle(10, 7, 1), 1.2, VENUE);
    expect(result).toEqual({ axis: 'x', op: '>=', value: 13.2 });
  });
});
