import { ChangeDetectionStrategy, Component, model } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideRouter } from '@angular/router';
import { MemoryStorage } from '../testing/memory-storage';
import { provideVgTestingCore } from '../testing/testing-providers';
import { App } from './app';
import { ThemePreference } from './core/state/theme-preference';
import { ShortcutRegistry } from './shell/shortcut-sheet/shortcut-registry';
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
  async function create(
    options: { onboarding?: 'dismissed' | 'fresh'; storage?: MemoryStorage } = {},
  ) {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), ...provideVgTestingCore(options)],
    });
    TestBed.overrideComponent(App, {
      remove: { imports: [StudioHud, ApprovalBar, WebMcpInspector] },
      add: { imports: [StubStudioHud, StubApprovalBar, StubWebMcpInspector] },
    });
    await TestBed.compileComponents();
    return TestBed.createComponent(App);
  }

  it('renders the HUD, the approval bar and the router outlet inside the shell grid', async () => {
    const fixture = await create();
    await fixture.whenStable();
    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('vg-studio-hud')).not.toBeNull();
    expect(host.querySelector('vg-approval-bar')).not.toBeNull();
    expect(host.querySelector('mat-sidenav-container router-outlet')).not.toBeNull();
  });

  it('hosts the WebMCP Inspector in the end sidenav, loaded once it is first opened', async () => {
    const fixture = await create();
    await fixture.whenStable();
    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('vg-webmcp-inspector')).toBeNull();

    (host.querySelector('vg-studio-hud button') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(host.querySelector('mat-sidenav vg-webmcp-inspector')).not.toBeNull();

    // Closing the drawer keeps the loaded inspector in place.
    (host.querySelector('vg-studio-hud button') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(host.querySelector('mat-sidenav vg-webmcp-inspector')).not.toBeNull();
  });

  it('opens the inspector sidenav when the HUD asks for it', async () => {
    const fixture = await create();
    await fixture.whenStable();
    const host = fixture.nativeElement as HTMLElement;
    const sidenav = host.querySelector('mat-sidenav') as HTMLElement;
    expect(sidenav.classList.contains('mat-drawer-opened')).toBe(false);

    (host.querySelector('vg-studio-hud button') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(sidenav.classList.contains('mat-drawer-opened')).toBe(true);
  });

  describe('Getting Started', () => {
    const openGuides = (): number => document.body.querySelectorAll('vg-getting-started').length;

    afterEach(() => {
      TestBed.inject(MatDialog).closeAll();
    });

    it('opens once on empty storage', async () => {
      const fixture = await create({ onboarding: 'fresh' });
      await fixture.whenStable();
      await vi.dynamicImportSettled();
      TestBed.tick();
      expect(openGuides()).toBe(1);
      expect(TestBed.inject(MatDialog).openDialogs).toHaveLength(1);
    });

    it('stays closed once it was dismissed', async () => {
      const fixture = await create();
      await fixture.whenStable();
      TestBed.tick();
      expect(openGuides()).toBe(0);
      expect(TestBed.inject(MatDialog).openDialogs).toHaveLength(0);
    });

    it('does not come back after "Start designing" with the box checked', async () => {
      const storage = new MemoryStorage();
      const first = await create({ storage });
      await first.whenStable();
      await vi.dynamicImportSettled();
      TestBed.tick();
      const closed = TestBed.inject(MatDialog).openDialogs[0].afterClosed().toPromise();
      document.body.querySelector<HTMLButtonElement>('.start')?.click();
      await closed;
      TestBed.tick();
      first.destroy();

      // A reload: a new app on the same storage.
      TestBed.resetTestingModule();
      const second = await create({ storage });
      await second.whenStable();
      TestBed.tick();
      expect(TestBed.inject(MatDialog).openDialogs).toHaveLength(0);
      expect(openGuides()).toBe(0);
    });
  });

  describe('global shortcuts', () => {
    const press = (
      key: string,
      init: KeyboardEventInit = {},
      from: EventTarget = document,
    ): void => {
      from.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
      );
    };

    afterEach(() => {
      TestBed.inject(MatDialog).closeAll();
      document.body.replaceChildren();
      document.documentElement.removeAttribute('data-theme');
      document.documentElement.style.removeProperty('color-scheme');
      document.documentElement.classList.remove('vg-theme-switching');
    });

    it('registers "?", "I" and "Shift+T" with plain-language labels', async () => {
      const fixture = await create();
      await fixture.whenStable();
      expect(
        TestBed.inject(ShortcutRegistry)
          .entries()
          .map((entry) => [entry.keys, entry.label, entry.scope]),
      ).toEqual([
        ['?', 'Show keyboard shortcuts', 'global'],
        ['I', 'Toggle the WebMCP Inspector', 'global'],
        ['Shift+T', 'Switch between light and dark theme', 'global'],
      ]);
    });

    it('opens the shortcut sheet on "?" and lists the shortcuts', async () => {
      const fixture = await create();
      await fixture.whenStable();
      press('?', { shiftKey: true });
      await vi.dynamicImportSettled();
      TestBed.tick();
      await fixture.whenStable();

      expect(document.body.querySelectorAll('vg-shortcut-sheet')).toHaveLength(1);
      expect(document.body.querySelectorAll('vg-shortcut-sheet .row')).toHaveLength(3);

      press('?', { shiftKey: true });
      await vi.dynamicImportSettled();
      TestBed.tick();
      expect(document.body.querySelectorAll('vg-shortcut-sheet')).toHaveLength(1);
    });

    it('toggles the inspector on "I"', async () => {
      const fixture = await create();
      await fixture.whenStable();
      const sidenav = (fixture.nativeElement as HTMLElement).querySelector('mat-sidenav');
      expect(sidenav?.classList.contains('mat-drawer-opened')).toBe(false);

      press('i');
      await fixture.whenStable();
      expect(sidenav?.classList.contains('mat-drawer-opened')).toBe(true);

      press('I');
      await fixture.whenStable();
      expect(sidenav?.classList.contains('mat-drawer-opened')).toBe(false);
    });

    it('switches the theme on Shift+T only', async () => {
      const fixture = await create();
      await fixture.whenStable();
      const theme = TestBed.inject(ThemePreference);
      expect(theme.theme()).toBe('light');

      press('t');
      expect(theme.theme()).toBe('light');
      press('T', { shiftKey: true });
      expect(theme.theme()).toBe('dark');
    });

    it('ignores keys typed into a text field', async () => {
      const fixture = await create();
      await fixture.whenStable();
      const input = document.createElement('input');
      document.body.appendChild(input);

      press('?', { shiftKey: true }, input);
      press('i', {}, input);
      press('T', { shiftKey: true }, input);
      await vi.dynamicImportSettled();
      TestBed.tick();

      expect(document.body.querySelectorAll('vg-shortcut-sheet')).toHaveLength(0);
      expect(TestBed.inject(ThemePreference).theme()).toBe('light');
      const sidenav = (fixture.nativeElement as HTMLElement).querySelector('mat-sidenav');
      expect(sidenav?.classList.contains('mat-drawer-opened')).toBe(false);
    });

    it('removes its shortcuts when the shell is destroyed', async () => {
      const fixture = await create();
      await fixture.whenStable();
      const registry = TestBed.inject(ShortcutRegistry);
      expect(registry.entries()).toHaveLength(3);
      fixture.destroy();
      expect(registry.entries()).toHaveLength(0);
    });
  });
});
