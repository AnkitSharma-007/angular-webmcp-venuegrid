import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FakeClock } from '../../../../testing/fake-clock';
import { provideVgTestingCore } from '../../../../testing/testing-providers';
import type { TableNode } from '../../../core/domain/venue';
import { CLOCK } from '../../../core/state/clock';
import { FloorPlanStore } from '../../../core/state/floor-plan-store';
import { LayoutAnalysis } from '../../../core/state/layout-analysis';
import { StudioCommands } from '../../../core/state/studio-commands';
import { fitView } from '../canvas-viewport';
import { CanvasViewportState } from '../canvas-viewport-state';
import { CanvasToolbar, DOCK_HINT_MS } from './canvas-toolbar';

describe('CanvasToolbar', () => {
  let fixture: ComponentFixture<CanvasToolbar>;
  let host: HTMLElement;
  let viewport: CanvasViewportState;
  let floorPlan: FloorPlanStore;
  let commands: StudioCommands;
  let analysis: LayoutAnalysis;
  let clock: FakeClock;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [...provideVgTestingCore(), CanvasViewportState] });
    viewport = TestBed.inject(CanvasViewportState);
    floorPlan = TestBed.inject(FloorPlanStore);
    commands = TestBed.inject(StudioCommands);
    analysis = TestBed.inject(LayoutAnalysis);
    clock = TestBed.inject(CLOCK) as FakeClock;
    fixture = TestBed.createComponent(CanvasToolbar);
    host = fixture.nativeElement as HTMLElement;
    TestBed.tick();
  });

  const button = (label: string): HTMLButtonElement =>
    host.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement;
  const press = (label: string): void => {
    button(label).click();
    TestBed.tick();
  };
  const zoomText = (): string => (host.querySelector('.zoom')?.textContent ?? '').trim();
  const hintText = (): string | null =>
    (host.querySelector('.hint')?.textContent ?? '').trim() || null;
  const tableIds = (): string[] => floorPlan.tables().map((t) => t.id);

  it('offers every tool as a named button, in three groups', () => {
    const labels = [...host.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'));
    expect(labels).toEqual([
      'Zoom out',
      'Zoom in',
      'Fit view',
      'Toggle clearances',
      'Toggle labels',
      'Seat key',
      'Add table',
      'Undo',
      'Redo',
    ]);
    expect(host.querySelector('.dock')?.getAttribute('role')).toBe('toolbar');
    expect(host.querySelectorAll('[role="group"]')).toHaveLength(3);
  });

  describe('zoom', () => {
    it('starts at 100% and follows the zoom buttons', () => {
      expect(zoomText()).toBe('100%');
      press('Zoom in');
      expect(zoomText()).toBe('125%');
      press('Zoom in');
      expect(zoomText()).toBe('156%');
      press('Zoom out');
      press('Zoom out');
      press('Zoom out');
      expect(zoomText()).toBe('80%');
      expect(viewport.zoomPercent()).toBe(80);
    });

    it('rounds the zoom to a whole percent', () => {
      viewport.setViewport({ tx: 0, ty: 0, zoom: 0.9405 });
      TestBed.tick();
      expect(zoomText()).toBe('94%');
    });

    it('zooms around the middle of the canvas', () => {
      viewport.setContainer({ width: 1000, height: 600 });
      viewport.setViewport({ tx: 100, ty: 50, zoom: 1 });
      const worldAtCenter = { x: (500 - 100) / 48, y: (300 - 50) / 48 };
      press('Zoom in');
      const vp = viewport.viewport();
      expect((500 - vp.tx) / (48 * vp.zoom)).toBeCloseTo(worldAtCenter.x, 9);
      expect((300 - vp.ty) / (48 * vp.zoom)).toBeCloseTo(worldAtCenter.y, 9);
    });

    it('stops at the zoom limits', () => {
      viewport.setViewport({ tx: 0, ty: 0, zoom: 3 });
      TestBed.tick();
      expect(button('Zoom in').disabled).toBe(true);
      expect(button('Zoom out').disabled).toBe(false);
      expect(zoomText()).toBe('300%');

      viewport.setViewport({ tx: 0, ty: 0, zoom: 0.4 });
      TestBed.tick();
      expect(button('Zoom out').disabled).toBe(true);
      expect(button('Zoom in').disabled).toBe(false);
      expect(zoomText()).toBe('40%');
    });

    it('fits the whole room with Fit view', () => {
      viewport.setContainer({ width: 1200, height: 800 });
      viewport.setViewport({ tx: 300, ty: 300, zoom: 2.2 });
      press('Fit view');
      expect(viewport.viewport()).toEqual(fitView({ width: 1200, height: 800 }, floorPlan.venue()));
      expect(zoomText()).toBe('94%');
    });
  });

  describe('display toggles', () => {
    it('reports its state with aria-pressed', () => {
      expect(button('Toggle clearances').getAttribute('aria-pressed')).toBe('false');
      expect(button('Toggle labels').getAttribute('aria-pressed')).toBe('true');
    });

    it('switches clearance rings and labels', () => {
      press('Toggle clearances');
      expect(floorPlan.ui().showClearances).toBe(true);
      expect(button('Toggle clearances').getAttribute('aria-pressed')).toBe('true');
      expect(button('Toggle clearances').classList).toContain('is-on');

      press('Toggle labels');
      expect(floorPlan.ui().showLabels).toBe(false);
      expect(button('Toggle labels').getAttribute('aria-pressed')).toBe('false');

      press('Toggle clearances');
      expect(floorPlan.ui().showClearances).toBe(false);
    });

    it('follows changes made elsewhere, such as a keyboard shortcut', () => {
      floorPlan.setUi({ showClearances: true });
      TestBed.tick();
      expect(button('Toggle clearances').getAttribute('aria-pressed')).toBe('true');
    });
  });

  describe('seat key', () => {
    const keyItems = (): string[] =>
      [...host.querySelectorAll('.key-item')].map((item) => (item.textContent ?? '').trim());

    it('is closed until the person asks for it', () => {
      expect(host.querySelector('.key')).toBeNull();
      expect(button('Seat key').getAttribute('aria-pressed')).toBe('false');
    });

    it('opens a card that names every chair style, and closes again', () => {
      press('Seat key');
      expect(button('Seat key').getAttribute('aria-pressed')).toBe('true');
      expect(host.querySelector('.key')?.getAttribute('aria-label')).toBe('Seat key');
      expect(keyItems()).toEqual([
        'Seated guest',
        'VIP guest',
        'Pinned guest (locked)',
        'Open seat',
        'Over capacity',
      ]);

      press('Seat key');
      expect(host.querySelector('.key')).toBeNull();
    });
  });

  describe('undo and redo', () => {
    it('are disabled until there is something to undo or redo', () => {
      expect(button('Undo').disabled).toBe(true);
      expect(button('Redo').disabled).toBe(true);

      commands.moveTable('table_5', 15.2, 7.8, 'agent');
      TestBed.tick();
      expect(button('Undo').disabled).toBe(false);
      expect(button('Redo').disabled).toBe(true);

      press('Undo');
      expect(floorPlan.tableById().get('table_5')?.x).toBe(14.65);
      expect(button('Undo').disabled).toBe(true);
      expect(button('Redo').disabled).toBe(false);

      press('Redo');
      expect(floorPlan.tableById().get('table_5')?.x).toBe(15.2);
      expect(button('Redo').disabled).toBe(true);
    });
  });

  describe('Add table', () => {
    it('creates T7 on the first open spot without adding an issue', () => {
      expect(analysis.issueCount()).toBe(4);
      press('Add table');

      expect(tableIds()).toEqual([
        'table_1',
        'table_2',
        'table_3',
        'table_4',
        'table_5',
        'table_6',
        'table_7',
      ]);
      expect(floorPlan.tableById().get('table_7')).toEqual<TableNode>({
        id: 'table_7',
        label: 'T7 · New Table',
        shape: 'round',
        x: 1.5,
        y: 1.5,
        widthMeters: 2,
        heightMeters: 2,
        capacity: 6,
        isVipZone: false,
        pinned: false,
      });
      expect(analysis.issueCount()).toBe(4);
      expect(floorPlan.focusedTableId()).toBe('table_7');
      expect(hintText()).toBeNull();
    });

    it('is one undo step: undo removes the new table, redo brings it back', () => {
      press('Add table');
      expect(floorPlan.undoStack()).toHaveLength(1);

      press('Undo');
      expect(tableIds()).toHaveLength(6);
      expect(floorPlan.tableById().has('table_7')).toBe(false);
      expect(analysis.issueCount()).toBe(4);

      press('Redo');
      expect(tableIds()).toHaveLength(7);
    });

    it('numbers the next table after the highest id, even after a removal', () => {
      press('Add table');
      commands.removeTable('table_3');
      press('Add table');
      expect(tableIds()).toContain('table_8');
      expect(floorPlan.tableById().get('table_8')?.label).toBe('T8 · New Table');
    });

    it('says so when the room has no open space, and adds nothing', () => {
      floorPlan.setVenueAndFixtures({ ...floorPlan.venue(), widthMeters: 3, heightMeters: 3 }, []);
      floorPlan.setTables([
        { ...(floorPlan.tableById().get('table_6') as TableNode), x: 1.5, y: 1.5 },
      ]);
      TestBed.tick();

      press('Add table');
      expect(hintText()).toBe('No open floor space for a 2.0m table');
      expect(host.querySelector('.hint')?.getAttribute('role')).toBe('status');
      expect(floorPlan.tables()).toHaveLength(1);
      expect(floorPlan.undoStack()).toHaveLength(0);
    });

    it('clears the hint after 4 seconds', () => {
      floorPlan.setVenueAndFixtures({ ...floorPlan.venue(), widthMeters: 3, heightMeters: 3 }, []);
      floorPlan.setTables([
        { ...(floorPlan.tableById().get('table_6') as TableNode), x: 1.5, y: 1.5 },
      ]);
      press('Add table');
      expect(hintText()).not.toBeNull();

      clock.advance(DOCK_HINT_MS - 1);
      TestBed.tick();
      expect(hintText()).not.toBeNull();
      clock.advance(1);
      TestBed.tick();
      expect(hintText()).toBeNull();
      expect(clock.activeTimerCount).toBe(0);
    });

    it('reports the table limit instead of failing silently', () => {
      floorPlan.setVenueAndFixtures(
        { ...floorPlan.venue(), widthMeters: 70, heightMeters: 20 },
        [],
      );
      const template = floorPlan.tableById().get('table_6') as TableNode;
      floorPlan.setTables(
        Array.from({ length: 12 }, (_, i) => ({
          ...template,
          id: `table_${i + 1}`,
          label: `T${i + 1}`,
          x: 2.5 + i * 5,
          y: 10,
        })),
      );
      TestBed.tick();

      press('Add table');
      expect(hintText()).toBe('The room already has the maximum of 12 tables.');
      expect(floorPlan.tables()).toHaveLength(12);
    });
  });
});
