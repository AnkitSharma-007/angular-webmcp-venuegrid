import { ChangeDetectionStrategy, Component, model } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { App } from './app';
import { StudioHud } from './shell/studio-hud/studio-hud';

@Component({
  selector: 'vg-studio-hud',
  template: '<button type="button" (click)="inspectorOpen.set(!inspectorOpen())">hud</button>',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class StubStudioHud {
  readonly inspectorOpen = model(false);
}

describe('App', () => {
  function create() {
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    TestBed.overrideComponent(App, {
      remove: { imports: [StudioHud] },
      add: { imports: [StubStudioHud] },
    });
    return TestBed.createComponent(App);
  }

  it('renders the HUD, the approval row and the router outlet inside the shell grid', async () => {
    const fixture = create();
    await fixture.whenStable();
    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('vg-studio-hud')).not.toBeNull();
    expect(host.querySelector('.approval-row')).not.toBeNull();
    expect(host.querySelector('mat-sidenav-container router-outlet')).not.toBeNull();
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
