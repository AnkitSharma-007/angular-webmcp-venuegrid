import { BreakpointObserver } from '@angular/cdk/layout';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  afterNextRender,
  computed,
  inject,
  signal,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatDialog } from '@angular/material/dialog';
import { MatSidenav, MatSidenavContainer, MatSidenavContent } from '@angular/material/sidenav';
import { RouterOutlet } from '@angular/router';
import { map } from 'rxjs';
import { ThemePreference } from './core/state/theme-preference';
import { ApprovalBar } from './shell/approval-bar/approval-bar';
import { openGettingStarted } from './shell/getting-started/open-getting-started';
import { OnboardingProgress } from './shell/getting-started/onboarding-progress';
import { ShortcutRegistry } from './shell/shortcut-sheet/shortcut-registry';
import { openShortcutSheet } from './shell/shortcut-sheet/open-shortcut-sheet';
import { StudioHud } from './shell/studio-hud/studio-hud';
import { WebMcpInspector } from './shell/webmcp-inspector/webmcp-inspector';

/** Viewports at least this wide keep the inspector beside the page instead of over it. */
const WIDE_VIEWPORT = '(min-width: 1440px)';

/** The shell grid: HUD, approval row, and the page next to the WebMCP Inspector sidenav. */
@Component({
  selector: 'vg-root',
  imports: [
    ApprovalBar,
    MatSidenav,
    MatSidenavContainer,
    MatSidenavContent,
    RouterOutlet,
    StudioHud,
    WebMcpInspector,
  ],
  templateUrl: './app.html',
  styleUrl: './app.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'runShortcut($event)' },
})
export class App {
  private readonly dialog = inject(MatDialog);
  private readonly onboarding = inject(OnboardingProgress);
  private readonly shortcuts = inject(ShortcutRegistry);
  private readonly themePreference = inject(ThemePreference);

  protected readonly inspectorOpen = signal(false);

  private readonly wide = toSignal(
    inject(BreakpointObserver)
      .observe(WIDE_VIEWPORT)
      .pipe(map((state) => state.matches)),
    { initialValue: false },
  );
  protected readonly sidenavMode = computed(() => (this.wide() ? 'side' : 'over'));

  constructor() {
    const stops = [
      this.shortcuts.register({
        keys: '?',
        label: 'Show keyboard shortcuts',
        scope: 'global',
        run: () => void openShortcutSheet(this.dialog),
      }),
      this.shortcuts.register({
        keys: 'I',
        label: 'Toggle the WebMCP Inspector',
        scope: 'global',
        run: () => this.inspectorOpen.update((open) => !open),
      }),
      this.shortcuts.register({
        keys: 'Shift+T',
        label: 'Switch between light and dark theme',
        scope: 'global',
        run: () => this.themePreference.toggle(),
      }),
    ];
    inject(DestroyRef).onDestroy(() => stops.forEach((stop) => stop()));

    // The guide opens once, after the first render, until it has been dismissed.
    afterNextRender(() => {
      if (this.onboarding.shouldShow()) void openGettingStarted(this.dialog);
    });
  }

  protected runShortcut(event: KeyboardEvent): void {
    this.shortcuts.handle(event);
  }
}
