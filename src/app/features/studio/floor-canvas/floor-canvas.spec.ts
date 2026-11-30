import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideVgTestingCore } from '../../../../testing/testing-providers';
import { FloorPlanStore } from '../../../core/state/floor-plan-store';
import { StudioCommands } from '../../../core/state/studio-commands';
import { fitView, k } from '../canvas-viewport';
import { CanvasViewportState } from '../canvas-viewport-state';
import { FloorCanvas } from './floor-canvas';

describe('FloorCanvas · base layers', () => {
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
});
