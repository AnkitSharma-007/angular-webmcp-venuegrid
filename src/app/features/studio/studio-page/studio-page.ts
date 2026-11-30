import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  effect,
  inject,
  untracked,
} from '@angular/core';
import { FloorPlanStore } from '../../../core/state/floor-plan-store';
import { StudioCommands } from '../../../core/state/studio-commands';
import { AgentToast } from '../../../shell/agent-toast/agent-toast';
import {
  ShortcutRegistry,
  type ShortcutSpec,
} from '../../../shell/shortcut-sheet/shortcut-registry';
import { CanvasToolbar } from '../canvas-toolbar/canvas-toolbar';
import { CanvasViewportState, ZOOM_STEP } from '../canvas-viewport-state';
import { FloorCanvas } from '../floor-canvas/floor-canvas';
import { RuleIssuesPanel } from '../rule-issues-panel/rule-issues-panel';
import { TableInspector } from '../table-inspector/table-inspector';

/**
 * The Floor Studio: the canvas with its dock and toast on the left, and on the right either the
 * inspector of the focused table or the issues panel. The inspector sits in one `@if`, so moving focus
 * from one table to another updates it in place and its WebMCP tool stays registered once (D11).
 */
@Component({
  selector: 'vg-studio-page',
  imports: [AgentToast, CanvasToolbar, FloorCanvas, RuleIssuesPanel, TableInspector],
  providers: [CanvasViewportState],
  templateUrl: './studio-page.html',
  styleUrl: './studio-page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StudioPage {
  protected readonly floorPlan = inject(FloorPlanStore);
  private readonly commands = inject(StudioCommands);
  private readonly viewport = inject(CanvasViewportState);
  private readonly shortcuts = inject(ShortcutRegistry);

  constructor() {
    this.registerShortcuts();
    this.showIssuesWhenRequested();
  }

  /**
   * Registers the studio shortcuts of R6.12 and removes them when the page goes away. The canvas adds
   * its own `Esc` while a drag is in progress, and the newest registration wins, so this one only
   * runs when nothing is being dragged. The nudge keys live in the canvas.
   */
  private registerShortcuts(): void {
    const specs: ShortcutSpec[] = [
      {
        keys: 'Escape',
        label: 'Clear the focused table',
        scope: 'studio',
        run: () => this.floorPlan.focus(null),
      },
      {
        keys: 'Ctrl+Z',
        label: 'Undo the last change',
        scope: 'studio',
        run: () => void this.commands.undo('human'),
      },
      {
        keys: 'Ctrl+Shift+Z',
        label: 'Redo the last undone change',
        scope: 'studio',
        run: () => void this.commands.redo('human'),
      },
      {
        keys: '+',
        label: 'Zoom in',
        scope: 'studio',
        run: () => this.viewport.zoomBy(ZOOM_STEP),
      },
      {
        keys: '-',
        label: 'Zoom out',
        scope: 'studio',
        run: () => this.viewport.zoomBy(1 / ZOOM_STEP),
      },
      {
        keys: '0',
        label: 'Fit the whole room in view',
        scope: 'studio',
        run: () => this.viewport.fit(),
      },
      {
        keys: 'C',
        label: 'Show or hide walkway clearances',
        scope: 'studio',
        run: () => this.floorPlan.setUi({ showClearances: !this.floorPlan.ui().showClearances }),
      },
      {
        keys: 'L',
        label: 'Show or hide fixture labels',
        scope: 'studio',
        run: () => this.floorPlan.setUi({ showLabels: !this.floorPlan.ui().showLabels }),
      },
    ];
    const stops = specs.map((spec) => this.shortcuts.register(spec));
    inject(DestroyRef).onDestroy(() => stops.forEach((stop) => stop()));
  }

  /**
   * A request for the issues (the pill in the HUD) must be visible even while a table is focused, and
   * the inspector takes the panel's place, so the request clears the focus. Requests made before this
   * page existed are ignored.
   */
  private showIssuesWhenRequested(): void {
    let seen = this.floorPlan.issuesPanelRequested();
    effect(() => {
      const requested = this.floorPlan.issuesPanelRequested();
      untracked(() => {
        if (requested === seen) return;
        seen = requested;
        this.floorPlan.focus(null);
      });
    });
  }
}
