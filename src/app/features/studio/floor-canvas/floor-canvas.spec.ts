import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FakeClock } from '../../../../testing/fake-clock';
import { firePointer, stubBoundingRect } from '../../../../testing/pointer-events';
import { provideVgTestingCore } from '../../../../testing/testing-providers';
import { CLOCK } from '../../../core/state/clock';
import type { TableNode } from '../../../core/domain/venue';
import { FloorPlanStore } from '../../../core/state/floor-plan-store';
import { StudioCommands } from '../../../core/state/studio-commands';
import { ShortcutRegistry } from '../../../shell/shortcut-sheet/shortcut-registry';
import { fitView, k, screenToWorld } from '../canvas-viewport';
import { CanvasViewportState } from '../canvas-viewport-state';
import { FloorCanvas, HINT_MS, PINNED_HINT, SHAKE_MS } from './floor-canvas';

describe('FloorCanvas', () => {
  let fixture: ComponentFixture<FloorCanvas>;
  let host: HTMLElement;
  let viewport: CanvasViewportState;
  let floorPlan: FloorPlanStore;

  function create(): ComponentFixture<FloorCanvas> {
    const created = TestBed.createComponent(FloorCanvas);
    TestBed.tick();
    return created;
  }

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [...provideVgTestingCore(), CanvasViewportState] });
    viewport = TestBed.inject(CanvasViewportState);
    floorPlan = TestBed.inject(FloorPlanStore);
    fixture = create();
    host = fixture.nativeElement as HTMLElement;
  });

  const all = (selector: string, root: ParentNode = host): Element[] => [
    ...root.querySelectorAll(selector),
  ];
  const text = (element: Element | null): string =>
    (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const table = (id: string): Element => host.querySelector(`[data-table-id="${id}"]`) as Element;
  const chairs = (id: string): Element[] =>
    all('.vg-chair', host.querySelector(`[data-chairs-for="${id}"]`) as Element);

  it('describes the room for assistive technology', () => {
    const svg = host.querySelector('svg') as SVGElement;
    expect(svg.getAttribute('aria-label')).toBe('Floor plan, 20.0 by 14.0 meters');
    expect(svg.getAttribute('role')).toBe('group');
    expect(svg.hasAttribute('viewBox')).toBe(false);
  });

  describe('structure', () => {
    it('renders 6 tables and 4 fixtures', () => {
      expect(all('[data-table-id]')).toHaveLength(6);
      expect(all('[data-fixture-id]').map((f) => f.getAttribute('data-fixture-id'))).toEqual([
        'stage_main',
        'bar_west',
        'entrance_south',
        'pillar_east',
      ]);
    });

    it('draws the layers in the R6.8 order (4, 7, 8 and 9 stay out until they have content)', () => {
      const layers = all('.vg-world > g').map((g) => g.getAttribute('class'));
      expect(layers).toEqual([
        'vg-layer-grid',
        'vg-layer-rulers',
        'vg-layer-fixtures',
        'vg-layer-tables',
        'vg-layer-chairs',
      ]);
    });

    it('creates every drawn shape in the SVG namespace, including the shared outlines', () => {
      const SVG_NS = 'http://www.w3.org/2000/svg';
      const shapes = all(
        '.vg-table-body > *, .vg-focus-ring > *, .vg-chair-seat, .vg-fixture-body',
      );
      expect(shapes.length).toBeGreaterThan(20);
      expect(shapes.every((s) => s.namespaceURI === SVG_NS)).toBe(true);
    });

    it('keeps tables keyboard reachable and named', () => {
      const t5 = table('table_5');
      expect(t5.getAttribute('role')).toBe('button');
      expect(t5.getAttribute('tabindex')).toBe('0');
      expect(t5.getAttribute('aria-label')).toBe('Table T5 · Partner Showcase, 2 of 6 seats');
      expect(table('table_1').getAttribute('aria-label')).toBe(
        'Table T1 · Keynote VIP, 7 of 6 seats, pinned',
      );
    });
  });

  describe('definitions', () => {
    it('defines the patterns, filter and clip path with a per-instance suffix', () => {
      const ids = all('defs [id]').map((e) => e.getAttribute('id') as string);
      expect(ids).toHaveLength(5);
      expect(
        ids.every((id) =>
          /^vg-(grid-minor|grid-major|hatch|table-shadow|venue-clip)-\d+$/.test(id),
        ),
      ).toBe(true);
    });

    it('never shares an id between two canvases', () => {
      const second = create();
      const idsOf = (el: HTMLElement): string[] =>
        all('defs [id]', el).map((e) => e.getAttribute('id') as string);
      const first = idsOf(host);
      const other = idsOf(second.nativeElement as HTMLElement);
      expect(first.filter((id) => other.includes(id))).toEqual([]);
    });

    it('points the grid layers at their own patterns', () => {
      const ids = all('defs pattern').map((p) => p.getAttribute('id'));
      const fills = all('.vg-layer-grid rect').map((r) => r.getAttribute('fill'));
      expect(fills).toContain(`url(#${ids[0]})`);
      expect(fills).toContain(`url(#${ids[1]})`);
    });
  });

  describe('tables and chairs', () => {
    it('draws the over-booked T1 with 7 chairs: 1 overflow, 3 pinned guests', () => {
      const t1 = chairs('table_1');
      expect(t1).toHaveLength(7);
      expect(t1.filter((c) => c.classList.contains('is-overflow'))).toHaveLength(1);
      expect(t1.filter((c) => c.classList.contains('is-pinned-attendee'))).toHaveLength(3);
      expect(t1.filter((c) => c.classList.contains('is-vip'))).toHaveLength(3);
    });

    it('fills pinned guests first, then the rest by id, so the last slot is the overflow', () => {
      const t1 = chairs('table_1');
      expect(t1.slice(0, 3).every((c) => c.classList.contains('is-pinned-attendee'))).toBe(true);
      expect(text(t1[3].querySelector('title'))).toBe('Daniel Brooks');
      expect(text(t1[6].querySelector('title'))).toBe('Grace Liu');
      expect(t1[6].classList.contains('is-overflow')).toBe(true);
    });

    it('shows open seats with a dashed outline', () => {
      expect(chairs('table_6').filter((c) => c.classList.contains('is-open'))).toHaveLength(4);
      expect(chairs('table_6')).toHaveLength(6);
      expect(chairs('table_2').filter((c) => c.classList.contains('is-vip'))).toHaveLength(2);
    });

    it('puts a lock badge on T1 only', () => {
      const badges = all('.vg-lock-badge');
      expect(badges).toHaveLength(1);
      expect(table('table_1').contains(badges[0])).toBe(true);
    });

    it('marks VIP tables with a brass accent', () => {
      const vip = all('.vg-vip-accent');
      expect(vip).toHaveLength(2);
      expect(table('table_1').querySelector('.vg-vip-accent')).not.toBeNull();
      expect(table('table_2').querySelector('.vg-vip-accent')).not.toBeNull();
      expect(table('table_3').querySelector('.vg-vip-accent')).toBeNull();
    });

    it('shows the short code and a seated/capacity ratio, red when over', () => {
      expect(text(table('table_5').querySelector('.vg-table-code'))).toBe('T5');
      expect(text(table('table_1').querySelector('.vg-table-ratio'))).toBe('7/6');
      expect(table('table_1').querySelector('.vg-table-ratio')?.classList).toContain('is-over');
      expect(text(table('table_3').querySelector('.vg-table-ratio'))).toBe('3/6');
      expect(table('table_3').querySelector('.vg-table-ratio')?.classList).not.toContain('is-over');
    });

    it('draws round and rectangular bodies with the right size', () => {
      const t5 = table('table_5').querySelector('.vg-table-body circle');
      expect(t5?.getAttribute('r')).toBe('1');
      const t3 = table('table_3').querySelector('.vg-table-body rect');
      expect(t3?.getAttribute('width')).toBe('3');
      expect(t3?.getAttribute('height')).toBe('1.6');
      expect(t3?.getAttribute('rx')).toBe('0.12');
    });

    it('translates each table to its center', () => {
      expect(table('table_5').getAttribute('transform')).toBe('translate(14.65 7.8)');
    });

    it('draws the focus ring only for the focused table, and the highlight ring on request', () => {
      expect(all('.is-focused')).toHaveLength(0);
      floorPlan.focus('table_3');
      floorPlan.highlight(['table_2']);
      TestBed.tick();
      expect(all('.is-focused')).toEqual([table('table_3')]);
      expect(table('table_3').getAttribute('aria-pressed')).toBe('true');
      expect(all('.vg-highlight-ring')).toHaveLength(1);
      expect(table('table_2').querySelector('.vg-highlight-ring')).not.toBeNull();
    });

    it('follows the seating when someone is moved', () => {
      TestBed.inject(StudioCommands).seatAttendee('att_22', 'table_6');
      TestBed.tick();
      expect(chairs('table_6').filter((c) => c.classList.contains('is-open'))).toHaveLength(3);
      expect(text(table('table_6').querySelector('.vg-table-ratio'))).toBe('3/6');
    });
  });

  describe('rulers and watermark', () => {
    it('labels the top ruler 0m … 20m and the left ruler 0m … 14m', () => {
      const labels = all('.vg-ruler-label').map((l) => text(l));
      expect(labels).toContain('0m');
      expect(labels).toContain('20m');
      expect(labels).toContain('14m');
      expect(labels.filter((l) => l === '0m')).toHaveLength(2);
      expect(labels).toHaveLength(11 + 8);
    });

    it('prints the room facts in the watermark', () => {
      expect(text(host.querySelector('.vg-watermark'))).toBe(
        '20.0m × 14.0m · 280 m² · MIN WALKWAY 1.20m',
      );
    });

    it('draws a double wall and ticks every meter', () => {
      expect(host.querySelector('.vg-wall-outer')).not.toBeNull();
      expect(host.querySelector('.vg-wall-inner')).not.toBeNull();
      const top = host.querySelector('.vg-tick')?.getAttribute('d') ?? '';
      expect(top.match(/M/g)).toHaveLength(21);
      expect(top.startsWith('M0 -0.14v-0.28')).toBe(true);
      expect(top).toContain('M1 -0.14v-0.12');
    });
  });

  describe('fixtures', () => {
    const fixtureEl = (id: string): Element =>
      host.querySelector(`[data-fixture-id="${id}"]`) as Element;

    it('cuts louvers into the stage every 0.30 m along its long side', () => {
      const d = fixtureEl('stage_main').querySelector('.vg-louver')?.getAttribute('d') ?? '';
      expect(d.match(/M/g)).toHaveLength(5);
      expect(d.startsWith('M5.5 0.5H14.5')).toBe(true);
    });

    it('lines the bar with stools every 0.60 m on the room-facing side', () => {
      const stools = all('.vg-stool', fixtureEl('bar_west'));
      expect(stools).toHaveLength(8);
      expect(stools.every((s) => s.getAttribute('cx') === '2.04')).toBe(true);
      expect(stools[0].getAttribute('cy')).toBe('4.9');
      expect(stools[1].getAttribute('cy')).toBe('5.5');
    });

    it('opens the entrance in the south wall with two door swings and a 1.5 m buffer', () => {
      const entrance = fixtureEl('entrance_south');
      expect(entrance.querySelector('.vg-wall-gap')).not.toBeNull();
      expect(entrance.querySelector('.vg-door-swing')?.getAttribute('d')).toContain('A1.2 1.2');
      const buffer = entrance.querySelector('.vg-entrance-buffer');
      expect(buffer?.getAttribute('x')).toBe('6.7');
      expect(buffer?.getAttribute('width')).toBe('6.6');
      expect(buffer?.getAttribute('rx')).toBe('1.5');
    });

    it('hatches the pillar', () => {
      const body = fixtureEl('pillar_east').querySelector('.vg-fixture-body');
      expect(body?.getAttribute('fill')).toMatch(/^url\(#vg-hatch-\d+\)$/);
    });

    it('shows fixture labels, and hides them with Toggle Labels', () => {
      expect(all('.vg-fixture-label').map((l) => text(l))).toEqual([
        'Keynote Stage',
        'Lounge Bar',
        'Grand Entrance',
        'Structural Column',
      ]);
      floorPlan.setUi({ showLabels: false });
      TestBed.tick();
      expect(all('.vg-fixture-label')).toHaveLength(0);
    });
  });

  describe('viewport', () => {
    it('applies the viewport as pan and scale on the world group', () => {
      viewport.setViewport({ tx: 30, ty: 12, zoom: 2 });
      TestBed.tick();
      expect(host.querySelector('.vg-world')?.getAttribute('transform')).toBe(
        'translate(30 12) scale(96)',
      );
    });

    it('fits the room when the first size arrives', () => {
      viewport.setContainer({ width: 1200, height: 800 });
      TestBed.tick();
      expect(viewport.viewport()).toEqual(fitView({ width: 1200, height: 800 }, floorPlan.venue()));
      expect(k(viewport.viewport())).toBeCloseTo(632 / 14, 9);
    });

    it('fits again when the room changes size, but not when the same room is restored', () => {
      viewport.setContainer({ width: 1200, height: 800 });
      TestBed.tick();

      viewport.setViewport({ tx: 5, ty: 6, zoom: 2 });
      TestBed.inject(StudioCommands).restoreSeed();
      TestBed.tick();
      expect(viewport.viewport()).toEqual({ tx: 5, ty: 6, zoom: 2 });

      floorPlan.setVenueAndFixtures(
        { ...floorPlan.venue(), widthMeters: 30 },
        floorPlan.fixtures(),
      );
      TestBed.tick();
      expect(viewport.viewport()).toEqual(fitView({ width: 1200, height: 800 }, floorPlan.venue()));
      expect(host.querySelector('svg')?.getAttribute('aria-label')).toBe(
        'Floor plan, 30.0 by 14.0 meters',
      );
    });

    it('reports its size to the shared viewport state when the container is measured', () => {
      let notify: ResizeObserverCallback = () => undefined;
      vi.stubGlobal(
        'ResizeObserver',
        class {
          constructor(callback: ResizeObserverCallback) {
            notify = callback;
          }
          observe(): void {}
          unobserve(): void {}
          disconnect(): void {}
        },
      );
      try {
        const measured = create();
        notify(
          [{ contentRect: { width: 900, height: 600 } } as ResizeObserverEntry],
          {} as ResizeObserver,
        );
        TestBed.tick();
        expect(viewport.container()).toEqual({ width: 900, height: 600 });
        measured.destroy();
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });
  describe('interactions', () => {
    let commands: StudioCommands;
    let clock: FakeClock;
    let shortcuts: ShortcutRegistry;
    let svg: SVGSVGElement;

    const T5 = { x: 14.65 * 48, y: 7.8 * 48 };
    const key = (name: string, init: KeyboardEventInit = {}): KeyboardEvent =>
      new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init });
    const tableState = (id: string) => floorPlan.tableById().get(id) as TableNode;
    const interactionLayer = (): Element | null => host.querySelector('.vg-layer-interaction');

    /** Presses on T5's center, then moves by `dx` px to the right. */
    function dragT5(dx: number, init: { shiftKey?: boolean } = {}): void {
      firePointer('pointerdown', table('table_5'), { clientX: T5.x, clientY: T5.y });
      firePointer('pointermove', svg, { clientX: T5.x + dx, clientY: T5.y, ...init });
      TestBed.tick();
    }

    beforeEach(() => {
      commands = TestBed.inject(StudioCommands);
      clock = TestBed.inject(CLOCK) as FakeClock;
      shortcuts = TestBed.inject(ShortcutRegistry);
      svg = host.querySelector('svg') as SVGSVGElement;
      stubBoundingRect(svg, { left: 0, top: 0, width: 1200, height: 800 });
      viewport.setContainer({ width: 1200, height: 800 });
      TestBed.tick();
      viewport.setViewport({ tx: 0, ty: 0, zoom: 1 });
      TestBed.tick();
    });

    describe('dragging a table', () => {
      it('commits x = 15.25 for +26.4 px at 48 px/m (25 cm snap)', () => {
        dragT5(26.4);
        firePointer('pointerup', svg, { clientX: T5.x + 26.4, clientY: T5.y });
        TestBed.tick();
        expect(tableState('table_5').x).toBe(15.25);
      });

      it('commits x = 15.20 with Shift (5 cm snap)', () => {
        dragT5(26.4, { shiftKey: true });
        firePointer('pointerup', svg, { clientX: T5.x + 26.4, clientY: T5.y, shiftKey: true });
        TestBed.tick();
        expect(tableState('table_5').x).toBe(15.2);
        expect(tableState('table_5').y).toBe(7.8);
      });

      it('previews the move without touching the store until release', () => {
        dragT5(26.4);
        expect(table('table_5').getAttribute('transform')).toBe('translate(15.25 7.75)');
        expect(table('table_5').classList).toContain('is-dragging');
        expect(tableState('table_5').x).toBe(14.65);
        expect(floorPlan.undoStack()).toHaveLength(0);
        const chairs5 = host.querySelector('[data-chairs-for="table_5"]');
        expect(chairs5?.getAttribute('transform')).toBe('translate(15.25 7.75)');
      });

      it('keeps the grab point: the table does not jump to the pointer', () => {
        // Grab T5 by a point 0.5 m east of its center.
        firePointer('pointerdown', table('table_5'), { clientX: T5.x + 24, clientY: T5.y });
        firePointer('pointermove', svg, { clientX: T5.x + 24 + 12, clientY: T5.y, shiftKey: true });
        TestBed.tick();
        expect(table('table_5').getAttribute('transform')).toBe('translate(14.9 7.8)');
      });

      it('writes one undo step per drag, however long it takes', () => {
        firePointer('pointerdown', table('table_5'), { clientX: T5.x, clientY: T5.y });
        for (const dx of [5, 12, 20, 26.4]) {
          firePointer('pointermove', svg, { clientX: T5.x + dx, clientY: T5.y });
        }
        firePointer('pointerup', svg, { clientX: T5.x + 26.4, clientY: T5.y });
        TestBed.tick();
        expect(floorPlan.undoStack()).toHaveLength(1);
        expect(floorPlan.undoStack()[0].label).toBe('Moved T5 to 15.25m, 7.75m');

        commands.undo();
        expect(tableState('table_5').x).toBe(14.65);
      });

      it('keeps the table inside the room', () => {
        firePointer('pointerdown', table('table_5'), { clientX: T5.x, clientY: T5.y });
        firePointer('pointermove', svg, { clientX: 5000, clientY: -300 });
        firePointer('pointerup', svg, { clientX: 5000, clientY: -300 });
        expect(tableState('table_5').x).toBe(19);
        expect(tableState('table_5').y).toBe(1);
      });

      it('shows the coordinate tag and guides in layer 9 while dragging', () => {
        expect(interactionLayer()).toBeNull();
        dragT5(26.4);
        const layers = all('.vg-world > g').map((g) => g.getAttribute('class'));
        expect(layers.at(-1)).toBe('vg-layer-interaction');
        expect(text(host.querySelector('.vg-coord-tag text'))).toBe('x 15.25m · y 7.75m');
        expect(host.querySelector('.vg-guide')?.getAttribute('d')).toBe(
          'M15.25 -0.14V7.75M-0.14 7.75H15.25',
        );

        firePointer('pointerup', svg, { clientX: T5.x + 26.4, clientY: T5.y });
        TestBed.tick();
        expect(interactionLayer()).toBeNull();
      });

      it('reads the svg rectangle again when the viewport changed during a drag', () => {
        const rectSpy = svg.getBoundingClientRect as unknown as ReturnType<typeof vi.fn>;
        firePointer('pointerdown', table('table_5'), { clientX: T5.x, clientY: T5.y });
        firePointer('pointermove', svg, { clientX: T5.x + 10, clientY: T5.y });
        firePointer('pointermove', svg, { clientX: T5.x + 11, clientY: T5.y });
        const reads = rectSpy.mock.calls.length;
        expect(reads).toBe(1);

        viewport.setViewport({ tx: 0, ty: 0, zoom: 1 });
        firePointer('pointermove', svg, { clientX: T5.x + 12, clientY: T5.y });
        expect(rectSpy.mock.calls.length).toBe(2);
      });

      it('captures the pointer and lets go of it on cancel without moving anything', () => {
        const capture = vi.spyOn(svg, 'setPointerCapture');
        const release = vi.spyOn(svg, 'releasePointerCapture');
        dragT5(26.4);
        expect(capture).toHaveBeenCalledWith(1);

        firePointer('pointercancel', svg);
        TestBed.tick();
        expect(release).toHaveBeenCalledWith(1);
        expect(table('table_5').classList).not.toContain('is-dragging');
        expect(tableState('table_5').x).toBe(14.65);
        expect(floorPlan.undoStack()).toHaveLength(0);
      });

      it('ignores buttons other than the primary one', () => {
        firePointer('pointerdown', table('table_5'), { clientX: T5.x, clientY: T5.y, button: 2 });
        firePointer('pointermove', svg, { clientX: T5.x + 40, clientY: T5.y });
        TestBed.tick();
        expect(table('table_5').classList).not.toContain('is-dragging');
      });
    });

    describe('Escape', () => {
      it('cancels the drag and leaves the table where it was', () => {
        dragT5(26.4);
        expect(shortcuts.handle(key('Escape'))).toBe(true);
        TestBed.tick();
        expect(table('table_5').classList).not.toContain('is-dragging');
        expect(table('table_5').getAttribute('transform')).toBe('translate(14.65 7.8)');

        firePointer('pointerup', svg, { clientX: T5.x + 26.4, clientY: T5.y });
        expect(tableState('table_5').x).toBe(14.65);
        expect(floorPlan.undoStack()).toHaveLength(0);
      });

      it('is only a shortcut while a drag is under way', () => {
        expect(shortcuts.entries().some((e) => e.keys === 'Escape')).toBe(false);
        firePointer('pointerdown', table('table_5'), { clientX: T5.x, clientY: T5.y });
        expect(shortcuts.entries().filter((e) => e.keys === 'Escape')).toHaveLength(1);
        firePointer('pointerup', svg, { clientX: T5.x, clientY: T5.y });
        expect(shortcuts.entries().some((e) => e.keys === 'Escape')).toBe(false);
        expect(shortcuts.handle(key('Escape'))).toBe(false);
      });
    });

    describe('clicking', () => {
      it('focuses a table when the pointer moves less than 3 px', () => {
        const c = { x: 6.5 * 48, y: 7.8 * 48 };
        firePointer('pointerdown', table('table_3'), { clientX: c.x, clientY: c.y });
        firePointer('pointermove', svg, { clientX: c.x + 2, clientY: c.y + 1 });
        firePointer('pointerup', svg, { clientX: c.x + 2, clientY: c.y + 1 });
        TestBed.tick();
        expect(floorPlan.focusedTableId()).toBe('table_3');
        expect(tableState('table_3').x).toBe(6.5);
        expect(floorPlan.undoStack()).toHaveLength(0);
        expect(table('table_3').classList).toContain('is-focused');
      });

      it('clears the focus when the empty floor is clicked', () => {
        floorPlan.focus('table_3');
        firePointer('pointerdown', host.querySelector('.vg-paper') as Element, {
          clientX: 100,
          clientY: 100,
        });
        firePointer('pointerup', svg, { clientX: 100, clientY: 100 });
        expect(floorPlan.focusedTableId()).toBeNull();
      });

      it('focuses a table from the keyboard with Enter or Space', () => {
        table('table_4').dispatchEvent(key('Enter'));
        expect(floorPlan.focusedTableId()).toBe('table_4');
        table('table_6').dispatchEvent(key(' '));
        expect(floorPlan.focusedTableId()).toBe('table_6');
      });
    });

    describe('panning and zooming', () => {
      it('pans when the empty floor is dragged', () => {
        floorPlan.focus('table_3');
        const paper = host.querySelector('.vg-paper') as Element;
        firePointer('pointerdown', paper, { clientX: 100, clientY: 100 });
        firePointer('pointermove', svg, { clientX: 160, clientY: 130 });
        TestBed.tick();
        expect(svg.classList).toContain('is-panning');
        firePointer('pointerup', svg, { clientX: 160, clientY: 130 });
        TestBed.tick();
        expect(viewport.viewport()).toEqual({ tx: 60, ty: 30, zoom: 1 });
        expect(floorPlan.focusedTableId()).toBe('table_3');
        expect(svg.classList).not.toContain('is-panning');
      });

      it('zooms at the pointer with Ctrl + wheel and keeps the point under it fixed', () => {
        viewport.setViewport({ tx: 40, ty: 20, zoom: 1 });
        const origin = { left: 0, top: 0 };
        const before = screenToWorld(300, 200, origin, viewport.viewport());
        const wheel = new WheelEvent('wheel', {
          ctrlKey: true,
          deltaY: -100,
          clientX: 300,
          clientY: 200,
          bubbles: true,
          cancelable: true,
        });
        svg.dispatchEvent(wheel);

        expect(wheel.defaultPrevented).toBe(true);
        expect(viewport.viewport().zoom).toBeGreaterThan(1);
        const after = screenToWorld(300, 200, origin, viewport.viewport());
        expect(after.x).toBeCloseTo(before.x, 9);
        expect(after.y).toBeCloseTo(before.y, 9);
      });

      it('leaves a plain wheel alone', () => {
        const wheel = new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true });
        svg.dispatchEvent(wheel);
        expect(wheel.defaultPrevented).toBe(false);
        expect(viewport.viewport().zoom).toBe(1);
      });

      it('registers the wheel listener as non-passive', () => {
        const add = vi.spyOn(HTMLElement.prototype, 'addEventListener');
        const second = create();
        const wheelCalls = add.mock.calls.filter(([type]) => type === 'wheel');
        expect(wheelCalls).toHaveLength(1);
        expect(wheelCalls[0][2]).toEqual({ passive: false });
        second.destroy();
        add.mockRestore();
      });
    });

    describe('pinned tables', () => {
      function dragT1(): void {
        const c = { x: 7 * 48, y: 4.4 * 48 };
        firePointer('pointerdown', table('table_1'), { clientX: c.x, clientY: c.y });
        firePointer('pointermove', svg, { clientX: c.x + 30, clientY: c.y });
        TestBed.tick();
      }

      it('shakes and explains instead of moving', () => {
        dragT1();
        expect(table('table_1').classList).toContain('is-shaking');
        expect(table('table_1').classList).not.toContain('is-dragging');
        expect(table('table_1').getAttribute('transform')).toBe('translate(7 4.4)');
        expect(text(host.querySelector('.vg-pinned-hint'))).toBe(PINNED_HINT);
        expect(PINNED_HINT).toBe('Pinned — unlock in inspector to move');
        expect(host.querySelector('.vg-coord-tag')).toBeNull();

        firePointer('pointerup', svg, { clientX: 7 * 48 + 30, clientY: 4.4 * 48 });
        TestBed.tick();
        expect(tableState('table_1').x).toBe(7);
        expect(floorPlan.undoStack()).toHaveLength(0);
      });

      it('ends the shake after 320 ms and the hint after 2.2 s', () => {
        dragT1();
        clock.advance(SHAKE_MS);
        TestBed.tick();
        expect(table('table_1').classList).not.toContain('is-shaking');
        expect(host.querySelector('.vg-pinned-hint')).not.toBeNull();

        clock.advance(HINT_MS - SHAKE_MS);
        TestBed.tick();
        expect(host.querySelector('.vg-pinned-hint')).toBeNull();
        expect(clock.activeTimerCount).toBe(0);
      });

      it('still focuses a pinned table on a plain click', () => {
        const c = { x: 7 * 48, y: 4.4 * 48 };
        firePointer('pointerdown', table('table_1'), { clientX: c.x, clientY: c.y });
        firePointer('pointerup', svg, { clientX: c.x, clientY: c.y });
        expect(floorPlan.focusedTableId()).toBe('table_1');
        expect(host.querySelector('.vg-pinned-hint')).toBeNull();
      });
    });

    describe('arrow keys', () => {
      it('nudges the focused table by 25 cm, or 5 cm with Shift', () => {
        floorPlan.focus('table_3');
        expect(shortcuts.handle(key('ArrowRight'))).toBe(true);
        expect(tableState('table_3').x).toBe(6.75);
        expect(shortcuts.handle(key('ArrowDown', { shiftKey: true }))).toBe(true);
        expect(tableState('table_3').y).toBe(7.85);
        shortcuts.handle(key('ArrowLeft'));
        shortcuts.handle(key('ArrowUp', { shiftKey: true }));
        expect(tableState('table_3')).toMatchObject({ x: 6.5, y: 7.8 });
        expect(floorPlan.undoStack()).toHaveLength(4);
      });

      it('does not snap: a table off the grid keeps its offset', () => {
        shortcuts.handle(key('ArrowRight'));
        floorPlan.focus('table_5');
        shortcuts.handle(key('ArrowRight'));
        expect(tableState('table_5').x).toBe(14.9);
      });

      it('stops at the wall', () => {
        commands.moveTable('table_6', 1.1, 11);
        floorPlan.focus('table_6');
        const before = floorPlan.undoStack().length;
        shortcuts.handle(key('ArrowLeft'));
        expect(tableState('table_6').x).toBe(1);
        shortcuts.handle(key('ArrowLeft'));
        expect(tableState('table_6').x).toBe(1);
        expect(floorPlan.undoStack()).toHaveLength(before + 1);
      });

      it('does nothing without a focused table', () => {
        shortcuts.handle(key('ArrowRight'));
        expect(floorPlan.undoStack()).toHaveLength(0);
      });

      it('shakes a pinned table instead of moving it', () => {
        floorPlan.focus('table_1');
        shortcuts.handle(key('ArrowRight'));
        TestBed.tick();
        expect(tableState('table_1').x).toBe(7);
        expect(table('table_1').classList).toContain('is-shaking');
      });

      it('lists the nudges in the shortcut sheet and removes them with the canvas', () => {
        const nudges = () => shortcuts.entries().filter((e) => e.label.startsWith('Nudge'));
        expect(nudges()).toHaveLength(8);
        expect(nudges().every((e) => e.scope === 'studio')).toBe(true);
        fixture.destroy();
        expect(nudges()).toHaveLength(0);
      });
    });
  });
});
