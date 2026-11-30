import { legalCenterRange } from '../../core/engine/geometry';
import type { TableNode } from '../../core/domain/venue';
import {
  BASE_PX_PER_M,
  ZOOM_MAX,
  ZOOM_MIN,
  chairLayout,
  clampZoom,
  fitView,
  formatCoordTag,
  k,
  panToCenter,
  screenToWorld,
  snapDragPosition,
  snapStep,
  visibleWorldRect,
  worldToScreen,
  zoomAt,
  type Viewport,
} from './canvas-viewport';

const RECT = { left: 40, top: 56, width: 1200, height: 800 };
const VENUE = { widthMeters: 20, heightMeters: 14 };

function table(patch: Partial<TableNode>): TableNode {
  return {
    id: 'table_x',
    label: 'Tx',
    shape: 'round',
    x: 10,
    y: 7,
    widthMeters: 2,
    heightMeters: 2,
    capacity: 6,
    isVipZone: false,
    pinned: false,
    ...patch,
  };
}

describe('canvas-viewport', () => {
  describe('coordinates', () => {
    it('k is 48 px per meter at zoom 1', () => {
      expect(BASE_PX_PER_M).toBe(48);
      expect(k({ tx: 0, ty: 0, zoom: 1 })).toBe(48);
      expect(k({ tx: 0, ty: 0, zoom: 2.5 })).toBe(120);
    });

    it.each([0.4, 1, 3])('screenToWorld round-trips with worldToScreen at zoom %s', (zoom) => {
      const vp: Viewport = { tx: 73.5, ty: -41.25, zoom };
      const world = screenToWorld(512, 377, RECT, vp);
      const screen = worldToScreen(world.x, world.y, RECT, vp);
      expect(screen.x).toBeCloseTo(512, 9);
      expect(screen.y).toBeCloseTo(377, 9);

      const back = screenToWorld(screen.x, screen.y, RECT, vp);
      expect(back.x).toBeCloseTo(world.x, 9);
      expect(back.y).toBeCloseTo(world.y, 9);
    });

    it('maps the world origin to the pan offset plus the svg corner', () => {
      expect(worldToScreen(0, 0, RECT, { tx: 10, ty: 20, zoom: 1 })).toEqual({ x: 50, y: 76 });
    });
  });

  describe('zoomAt', () => {
    it.each([
      [1.5, 1],
      [0.5, 1],
      [2, 0.6],
      [0.2, 3],
    ])('keeps the world point under the anchor fixed (factor %s from zoom %s)', (factor, zoom) => {
      const vp: Viewport = { tx: 90, ty: 35, zoom };
      const anchor = { x: 400, y: 250 };
      const before = screenToWorld(anchor.x, anchor.y, { left: 0, top: 0 }, vp);
      const next = zoomAt(vp, factor, anchor);
      const after = screenToWorld(anchor.x, anchor.y, { left: 0, top: 0 }, next);
      expect(next.zoom).toBeCloseTo(clampZoom(zoom * factor), 12);
      expect(after.x).toBeCloseTo(before.x, 9);
      expect(after.y).toBeCloseTo(before.y, 9);
    });

    it('clamps the zoom to 0.4..3 without moving the anchor', () => {
      const vp: Viewport = { tx: 0, ty: 0, zoom: 2.9 };
      const next = zoomAt(vp, 5, { x: 100, y: 100 });
      expect(next.zoom).toBe(ZOOM_MAX);
      expect(zoomAt({ tx: 0, ty: 0, zoom: 0.45 }, 0.1, { x: 0, y: 0 }).zoom).toBe(ZOOM_MIN);
    });
  });

  describe('fitView', () => {
    it('fits and centers a 20 × 14 m room in 1200 × 800 px, leaving room for the dock', () => {
      const vp = fitView({ width: 1200, height: 800 }, VENUE);
      // Height is the limit: (800 - 2·48 - 72) / 14 = 45.142857 px per meter.
      expect(k(vp)).toBeCloseTo(632 / 14, 9);
      expect(vp.zoom).toBeCloseTo(632 / 14 / 48, 9);
      // Centered inside the padded area; the dock reserve only shifts the bottom edge.
      expect(vp.tx).toBeCloseTo(48 + (1104 - 20 * (632 / 14)) / 2, 9);
      expect(vp.ty).toBeCloseTo(48, 9);
    });

    it('is limited by width in a wide, short container', () => {
      const vp = fitView({ width: 600, height: 900 }, VENUE);
      expect(k(vp)).toBeCloseTo((600 - 96) / 20, 9);
      expect(vp.tx).toBeCloseTo(48, 9);
    });

    it('respects custom padding and dock reserve', () => {
      const vp = fitView({ width: 1000, height: 700 }, VENUE, 0, 0);
      expect(k(vp)).toBeCloseTo(50, 9);
      expect(vp.tx).toBeCloseTo(0, 9);
      expect(vp.ty).toBeCloseTo(0, 9);
    });

    it('stays within the zoom limits and survives a container that is too small', () => {
      expect(fitView({ width: 4000, height: 3000 }, VENUE).zoom).toBe(ZOOM_MAX);
      expect(fitView({ width: 170, height: 200 }, VENUE).zoom).toBe(ZOOM_MIN);
      expect(fitView({ width: 0, height: 0 }, VENUE)).toEqual({ tx: 0, ty: 0, zoom: 1 });
    });
  });

  describe('visible rect and centering', () => {
    it('reports the visible world rectangle', () => {
      const rect = visibleWorldRect({ width: 960, height: 480 }, { tx: 96, ty: -48, zoom: 1 });
      expect(rect).toEqual({ left: -2, top: 1, right: 18, bottom: 11 });
    });

    it('panToCenter moves the target to the middle without changing the zoom', () => {
      const vp: Viewport = { tx: 0, ty: 0, zoom: 1.5 };
      const next = panToCenter(vp, { width: 1000, height: 600 }, { x: 14.65, y: 7.8 });
      expect(next.zoom).toBe(1.5);
      const screen = worldToScreen(14.65, 7.8, { left: 0, top: 0 }, next);
      expect(screen.x).toBeCloseTo(500, 9);
      expect(screen.y).toBeCloseTo(300, 9);
    });
  });

  describe('snapDragPosition', () => {
    const range = legalCenterRange(table({ widthMeters: 2, heightMeters: 2 }), {
      ...VENUE,
      minWalkwayMeters: 1.2,
      entranceClearanceMeters: 1.5,
    });

    it('uses a 25 cm step, or 5 cm with Shift', () => {
      expect(snapStep(false)).toBe(0.25);
      expect(snapStep(true)).toBe(0.05);
    });

    it('snaps 12.13 to 12.25 normally and to 12.15 with Shift', () => {
      expect(snapDragPosition({ x: 12.13, y: 6.5 }, snapStep(false), range).x).toBe(12.25);
      expect(snapDragPosition({ x: 12.13, y: 6.5 }, snapStep(true), range).x).toBe(12.15);
    });

    it('rounds floating-point noise away (15.2 stays 15.2 at 5 cm)', () => {
      expect(snapDragPosition({ x: 15.2, y: 7.8 }, 0.05, range)).toEqual({ x: 15.2, y: 7.8 });
      expect(snapDragPosition({ x: 15.2, y: 7.8 }, 0.25, range)).toEqual({ x: 15.25, y: 7.75 });
    });

    it('clamps to the legal center range after snapping', () => {
      expect(range).toEqual({ minX: 1, maxX: 19, minY: 1, maxY: 13 });
      expect(snapDragPosition({ x: -3, y: 99 }, 0.25, range)).toEqual({ x: 1, y: 13 });
      expect(snapDragPosition({ x: 19.4, y: 0.2 }, 0.05, range)).toEqual({ x: 19, y: 1 });
    });

    it('clamps to an edge that is not on the grid', () => {
      const narrow = legalCenterRange(table({ widthMeters: 2.2, heightMeters: 2.2 }), {
        ...VENUE,
        minWalkwayMeters: 1.2,
        entranceClearanceMeters: 1.5,
      });
      expect(snapDragPosition({ x: 0, y: 0 }, 0.25, narrow)).toEqual({ x: 1.1, y: 1.1 });
    });
  });

  describe('chairLayout', () => {
    it('places round chairs clockwise from the top at radius r + 0.28', () => {
      const chairs = chairLayout(table({ widthMeters: 2 }), 6);
      expect(chairs).toHaveLength(6);
      const radius = 1.28;
      expect(chairs[0].x).toBeCloseTo(0, 9);
      expect(chairs[0].y).toBeCloseTo(-radius, 9);
      expect(chairs[3].x).toBeCloseTo(0, 9);
      expect(chairs[3].y).toBeCloseTo(radius, 9);
      expect(chairs[1].x).toBeCloseTo(radius * Math.cos(-Math.PI / 2 + Math.PI / 3), 9);
      for (const chair of chairs) expect(Math.hypot(chair.x, chair.y)).toBeCloseTo(radius, 9);
      expect(chairs.map((c) => c.index)).toEqual([0, 1, 2, 3, 4, 5]);
    });

    it('seats 3 + 3 along the long sides of a 3.0 × 1.6 table at x = -1, 0, 1', () => {
      const chairs = chairLayout(
        table({ shape: 'rectangular', widthMeters: 3, heightMeters: 1.6 }),
        6,
      );
      expect(chairs).toHaveLength(6);
      const off = 0.8 + 0.28;
      expect(chairs.slice(0, 3).map((c) => [c.x, c.y])).toEqual([
        [-1, -off],
        [0, -off],
        [1, -off],
      ]);
      expect(chairs.slice(3).map((c) => [c.x, c.y])).toEqual([
        [-1, off],
        [0, off],
        [1, off],
      ]);
    });

    it('puts the extra chair of an odd count on the top side (7 → 4 + 3)', () => {
      const chairs = chairLayout(
        table({ shape: 'rectangular', widthMeters: 3, heightMeters: 1.6 }),
        7,
      );
      expect(chairs).toHaveLength(7);
      expect(chairs.filter((c) => c.y < 0)).toHaveLength(4);
      expect(chairs.filter((c) => c.y > 0)).toHaveLength(3);
      expect(chairs.at(-1)?.index).toBe(6);
      expect(chairs[0].x).toBeCloseTo(-1.5 + 3 * (0.5 / 4), 9);
    });

    it('uses one top chair when only one is asked for, and none for zero', () => {
      const single = chairLayout(
        table({ shape: 'rectangular', widthMeters: 3, heightMeters: 1.6 }),
        1,
      );
      expect(single).toEqual([{ index: 0, x: 0, y: -1.08 }]);
      expect(chairLayout(table({}), 0)).toEqual([]);
    });

    it('turns a tall rectangle sideways: long axis is y', () => {
      const chairs = chairLayout(
        table({ shape: 'rectangular', widthMeters: 1.6, heightMeters: 3 }),
        4,
      );
      expect(chairs.map((c) => [c.x, c.y])).toEqual([
        [-1.08, -0.75],
        [-1.08, 0.75],
        [1.08, -0.75],
        [1.08, 0.75],
      ]);
    });
  });

  it('formats the coordinate tag with two decimals and units', () => {
    expect(formatCoordTag(12.25, 6.5)).toBe('x 12.25m · y 6.50m');
  });
});
