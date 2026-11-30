import { ChangeDetectionStrategy, Component, model } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { App } from './app';
import { ApprovalBar } from './shell/approval-bar/approval-bar';
import { StudioHud } from './shell/studio-hud/studio-hud';
import { WebMcpInspector } from './shell/webmcp-inspector/webmcp-inspector';

@Component({
  selector: 'vg-studio-hud',
  template: '<button type="button" (click)="inspectorOpen.set(!inspectorOpen())">hud</button>',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class StubStudioHud {
  readonly inspectorOpen = model(false);
}

@Component({
  selector: 'vg-approval-bar',
  template: '',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class StubApprovalBar {}

@Component({
  selector: 'vg-webmcp-inspector',
  template: '',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class StubWebMcpInspector {}

describe('App', () => {
  function create() {
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    TestBed.overrideComponent(App, {
      remove: { imports: [StudioHud, ApprovalBar, WebMcpInspector] },
      add: { imports: [StubStudioHud, StubApprovalBar, StubWebMcpInspector] },
    });
    return TestBed.createComponent(App);
  }

  it('renders the HUD, the approval bar and the router outlet inside the shell grid', async () => {
    const fixture = create();
    await fixture.whenStable();
    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('vg-studio-hud')).not.toBeNull();
    expect(host.querySelector('vg-approval-bar')).not.toBeNull();
    expect(host.querySelector('mat-sidenav-container router-outlet')).not.toBeNull();
  });

  it('hosts the WebMCP Inspector in the end sidenav', async () => {
    const fixture = create();
    await fixture.whenStable();
    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('mat-sidenav vg-webmcp-inspector')).not.toBeNull();
  });

  it('opens the inspector sidenav when the HUD asks for it', async () => {
    const fixture = create();
    await fixture.whenStable();
    const host = fixture.nativeElement as HTMLElement;
    const sidenav = host.querySelector('mat-sidenav') as HTMLElement;
    expect(sidenav.classList.contains('mat-drawer-opened')).toBe(false);

    (host.querySelector('vg-studio-hud button') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(sidenav.classList.contains('mat-drawer-opened')).toBe(true);
  });
});
