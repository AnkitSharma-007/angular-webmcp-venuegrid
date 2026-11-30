import { ChangeDetectionStrategy, Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import type { FakeModelContext } from '../../../../testing/fake-model-context';
import { provideVgTestingCore } from '../../../../testing/testing-providers';
import { FloorPlanStore } from '../../../core/state/floor-plan-store';
import { StudioCommands } from '../../../core/state/studio-commands';
import { AgentToast } from '../../../shell/agent-toast/agent-toast';
import { ShortcutRegistry } from '../../../shell/shortcut-sheet/shortcut-registry';
import { CanvasToolbar } from '../canvas-toolbar/canvas-toolbar';
import { CanvasViewportState, ZOOM_STEP } from '../canvas-viewport-state';
import { FloorCanvas } from '../floor-canvas/floor-canvas';
import { RuleIssuesPanel } from '../rule-issues-panel/rule-issues-panel';
import { TableInspector, liveInspectorCount } from '../table-inspector/table-inspector';
import { StudioPage } from './studio-page';

@Component({
  selector: 'vg-floor-canvas',
  template: '',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class CanvasStub {}

@Component({
  selector: 'vg-canvas-toolbar',
  template: '',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class ToolbarStub {}

@Component({
  selector: 'vg-agent-toast',
  template: '',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class ToastStub {}

describe('StudioPage', () => {
  let fixture: ComponentFixture<StudioPage>;
  let host: HTMLElement;
  let context: FakeModelContext;
  let floorPlan: FloorPlanStore;
  let commands: StudioCommands;
  let shortcuts: ShortcutRegistry;
  let viewport: CanvasViewportState;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [...provideVgTestingCore()] });
    TestBed.overrideComponent(StudioPage, {
      remove: { imports: [FloorCanvas, CanvasToolbar, AgentToast] },
      add: { imports: [CanvasStub, ToolbarStub, ToastStub] },
    });
    context = globalThis.__vgFakeModelContext as FakeModelContext;
    floorPlan = TestBed.inject(FloorPlanStore);
    commands = TestBed.inject(StudioCommands);
    shortcuts = TestBed.inject(ShortcutRegistry);
    fixture = TestBed.createComponent(StudioPage);
    host = fixture.nativeElement as HTMLElement;
    viewport = fixture.debugElement.injector.get(CanvasViewportState);
    TestBed.tick();
  });

  const settle = async (): Promise<void> => {
    TestBed.tick();
    await fixture.whenStable();
    TestBed.tick();
  };
  const focus = async (id: string | null): Promise<void> => {
    floorPlan.focus(id);
    await settle();
  };
  const press = (key: string, init: KeyboardEventInit = {}): boolean =>
    shortcuts.handle(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
    );
  const inspectors = (): number => host.querySelectorAll('vg-table-inspector').length;
  const studioKeys = (): string[] =>
    shortcuts
      .entries()
      .filter((entry) => entry.scope === 'studio')
      .map((entry) => entry.keys);

  it('shows the canvas region with the dock and the toast, and the issues panel beside it', () => {
    expect(host.querySelector('.canvas-region vg-floor-canvas')).not.toBeNull();
    expect(host.querySelector('.canvas-region vg-canvas-toolbar')).not.toBeNull();
    expect(host.querySelector('.canvas-region vg-agent-toast')).not.toBeNull();
    expect(host.querySelector('.side-panel vg-rule-issues-panel')).not.toBeNull();
    expect(inspectors()).toBe(0);
    expect(context.names()).toEqual([]);
  });

  it('provides its own canvas viewport state', () => {
    expect(fixture.debugElement.injector.get(CanvasViewportState, null, { self: true })).toBe(
      viewport,
    );
  });

  describe('focus', () => {
    it('swaps the issues panel for one inspector, and registers the tool, when T2 is focused', async () => {
      await focus('table_2');

      expect(inspectors()).toBe(1);
      expect(host.querySelector('vg-rule-issues-panel')).toBeNull();
      expect(context.names()).toEqual(['edit_focused_table']);
    });

    it('keeps the same inspector instance and one registration when focus moves to T3', async () => {
      await focus('table_2');
      const first = fixture.debugElement.query(By.directive(TableInspector));
      const instance = first.componentInstance as TableInspector;
      const registered = context.tool('edit_focused_table');

      await focus('table_3');

      const second = fixture.debugElement.query(By.directive(TableInspector));
      expect(inspectors()).toBe(1);
      expect(second.componentInstance).toBe(instance);
      expect(second.nativeElement).toBe(first.nativeElement);
      expect(instance.table().id).toBe('table_3');
      expect(context.names()).toEqual(['edit_focused_table']);
      expect(context.tool('edit_focused_table')).toBe(registered);
      expect(liveInspectorCount()).toBe(1);
    });

    it('goes back to the issues panel and unregisters the tool when Escape is pressed', async () => {
      await focus('table_2');

      expect(press('Escape')).toBe(true);
      await settle();

      expect(floorPlan.focusedTableId()).toBeNull();
      expect(inspectors()).toBe(0);
      expect(host.querySelector('vg-rule-issues-panel')).not.toBeNull();
      expect(context.names()).toEqual([]);
    });

    it('registers the tool again when a table is focused again', async () => {
      await focus('table_2');
      await focus(null);
      await focus('table_4');

      expect(inspectors()).toBe(1);
      expect(context.names()).toEqual(['edit_focused_table']);
    });

    it('leaves Escape alone while typing in a field, so a label edit is never cut short', async () => {
      await focus('table_2');
      const field = host.querySelector<HTMLInputElement>('#vg-inspector-label')!;
      const event = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(event, 'target', { value: field });

      expect(shortcuts.handle(event)).toBe(false);
      expect(floorPlan.focusedTableId()).toBe('table_2');
    });

    it('clears the focus when the issues are requested, so the panel is visible', async () => {
      await focus('table_2');

      floorPlan.requestIssuesPanel();
      await settle();

      expect(floorPlan.focusedTableId()).toBeNull();
      expect(host.querySelector('vg-rule-issues-panel')).not.toBeNull();
    });

    it('does not clear the focus for a request made before the page existed', async () => {
      fixture.destroy();
      floorPlan.requestIssuesPanel();
      floorPlan.focus('table_2');

      const later = TestBed.createComponent(StudioPage);
      TestBed.tick();
      await later.whenStable();

      expect(floorPlan.focusedTableId()).toBe('table_2');
      later.destroy();
    });
  });

  describe('keyboard', () => {
    it('registers the studio shortcuts of the page', () => {
      expect(studioKeys()).toEqual(['Escape', 'Ctrl+Z', 'Ctrl+Shift+Z', '+', '-', '0', 'C', 'L']);
    });

    it('undoes the last move on Ctrl+Z and redoes it on Ctrl+Shift+Z', () => {
      commands.moveTable('table_5', 15.2, 7.8);

      expect(press('z', { ctrlKey: true })).toBe(true);
      expect(floorPlan.tableById().get('table_5')).toMatchObject({ x: 14.65 });

      expect(press('z', { ctrlKey: true, shiftKey: true })).toBe(true);
      expect(floorPlan.tableById().get('table_5')).toMatchObject({ x: 15.2 });
    });

    it('does nothing on Ctrl+Z when there is nothing to undo', () => {
      expect(press('z', { ctrlKey: true })).toBe(true);
      expect(floorPlan.tableById().get('table_5')).toMatchObject({ x: 14.65 });
    });

    it('toggles the clearance rings on C and the fixture labels on L', () => {
      expect(floorPlan.ui()).toMatchObject({ showClearances: false, showLabels: true });

      press('c');
      expect(floorPlan.ui().showClearances).toBe(true);
      press('C');
      expect(floorPlan.ui().showClearances).toBe(false);

      press('l');
      expect(floorPlan.ui().showLabels).toBe(false);
    });

    it('zooms with + and - and fits the room with 0', () => {
      viewport.setContainer({ width: 1000, height: 700 });
      viewport.fit();
      const fitted = viewport.zoom();

      press('+');
      expect(viewport.zoom()).toBeCloseTo(fitted * ZOOM_STEP, 6);
      press('-');
      press('-');
      expect(viewport.zoom()).toBeCloseTo(fitted / ZOOM_STEP, 6);
      press('0');
      expect(viewport.zoom()).toBeCloseTo(fitted, 6);
    });

    it('ignores the shortcuts while typing in a field', async () => {
      await focus('table_2');
      const field = host.querySelector<HTMLInputElement>('#vg-inspector-label')!;

      const event = new KeyboardEvent('keydown', { key: 'c', bubbles: true, cancelable: true });
      Object.defineProperty(event, 'target', { value: field });

      expect(shortcuts.handle(event)).toBe(false);
      expect(floorPlan.ui().showClearances).toBe(false);
    });

    it('removes its shortcuts when the page is left', () => {
      expect(studioKeys()).toHaveLength(8);

      fixture.destroy();

      expect(studioKeys()).toEqual([]);
      expect(press('c')).toBe(false);
      expect(floorPlan.ui().showClearances).toBe(false);
    });

    it('unregisters the tool when the page is left while a table is focused', async () => {
      await focus('table_2');
      expect(context.names()).toEqual(['edit_focused_table']);

      fixture.destroy();

      expect(context.names()).toEqual([]);
      expect(liveInspectorCount()).toBe(0);
    });
  });

  it('uses the real panel components', () => {
    expect(fixture.debugElement.query(By.directive(RuleIssuesPanel))).not.toBeNull();
  });
});
