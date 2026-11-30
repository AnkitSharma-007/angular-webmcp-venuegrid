import { BreakpointObserver } from '@angular/cdk/layout';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatSidenav, MatSidenavContainer, MatSidenavContent } from '@angular/material/sidenav';
import { RouterOutlet } from '@angular/router';
import { map } from 'rxjs';
import { ApprovalBar } from './shell/approval-bar/approval-bar';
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
})
export class App {
  protected readonly inspectorOpen = signal(false);

  private readonly wide = toSignal(
    inject(BreakpointObserver)
      .observe(WIDE_VIEWPORT)
      .pipe(map((state) => state.matches)),
    { initialValue: false },
  );
  protected readonly sidenavMode = computed(() => (this.wide() ? 'side' : 'over'));
}
