import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { MatTooltip } from '@angular/material/tooltip';
import { By } from '@angular/platform-browser';
import { Router, provideRouter } from '@angular/router';
import type { MockInstance } from 'vitest';
import { FakeClock } from '../../../testing/fake-clock';
import { provideVgTestingCore } from '../../../testing/testing-providers';
import { AccessControlStore } from '../../core/state/access-control-store';
import { AppStorage, KEY_VALUE_STORAGE, STORAGE_KEYS } from '../../core/state/app-storage';
import { CLOCK } from '../../core/state/clock';
import { FloorPlanStore } from '../../core/state/floor-plan-store';
import { LayoutAnalysis } from '../../core/state/layout-analysis';
import { StudioCommands } from '../../core/state/studio-commands';
import { WebMcpBridge } from '../../core/webmcp/webmcp-bridge';
import type { WebMcpMode } from '../../core/webmcp/webmcp-runtime';
import { RESET_CONFIRM_TEXT } from './reset-confirm/reset-confirm';
import { StudioHud } from './studio-hud';

describe('StudioHud', () => {
  const toolCount = signal(8);
  const runtimeMode = signal<WebMcpMode>('polyfill');
  let fixture: ComponentFixture<StudioHud>;
  let host: HTMLElement;
  let navigate: MockInstance<Router['navigateByUrl']>;

  async function setup(options: { issueCount?: number } = {}): Promise<void> {
    toolCount.set(8);
    runtimeMode.set('polyfill');
    TestBed.configureTestingModule({
      providers: [...provideVgTestingCore(), provideRouter([])],
    });
    TestBed.overrideProvider(WebMcpBridge, { useValue: { toolCount, runtimeMode } });
    if (options.issueCount !== undefined) {
      TestBed.overrideProvider(LayoutAnalysis, {
        useValue: {
          issueCount: signal(options.issueCount),
          isClear: signal(options.issueCount === 0),
        },
      });
    }
    navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    fixture = TestBed.createComponent(StudioHud);
    host = fixture.nativeElement as HTMLElement;
    await fixture.whenStable();
  }

  const text = (element: Element | null): string =>
    (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const button = (selector: string): HTMLButtonElement => {
    const found = document.body.querySelector<HTMLButtonElement>(selector);
    if (!found) throw new Error(`No element matches ${selector}`);
    return found;
  };
  const listOf = (id: string): string[] =>
    Array.from(document.body.querySelectorAll(`#${id} ~ ul li`)).map((li) => text(li));

  async function openPopover(): Promise<void> {
    button('.policy-pill').click();
    await fixture.whenStable();
  }

  afterEach(() => {
    TestBed.inject(MatDialog).closeAll();
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.style.removeProperty('color-scheme');
    document.documentElement.classList.remove('vg-theme-switching');
  });

  describe('storage notice', () => {
    const notice = (): Element | null => host.querySelector('.storage-notice');

    it('stays hidden while saving works', async () => {
      await setup();
      expect(notice()).toBeNull();
    });

    it('says when changes are not being saved', async () => {
      await setup();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const storage = TestBed.inject(KEY_VALUE_STORAGE);
      storage.setItem = () => {
        throw new DOMException('quota', 'QuotaExceededError');
      };
      TestBed.inject(AppStorage).write(STORAGE_KEYS.ui, { showClearances: true });
      await fixture.whenStable();

      expect(notice()?.getAttribute('role')).toBe('status');
      expect(text(notice())).toContain('Not saving');
      expect(text(notice())).toContain('last only until you reload');
      warn.mockRestore();
    });

    it('says when another tab changed the data', async () => {
      await setup();
      window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEYS.floorPlan }));
      await fixture.whenStable();

      expect(text(notice())).toContain('Changed in another tab');
      expect(text(notice())).toContain('Reload to see it');
    });
  });

  describe('layout health pill', () => {
    it('shows 4 Rule Issues for the seed scenario', async () => {
      await setup();
      const pill = button('.health-pill');
      expect(text(pill)).toBe('4 Rule Issues');
      expect(pill.getAttribute('aria-label')).toBe('4 rule issues. Open Floor Studio issues');
      expect(pill.classList.contains('is-clear')).toBe(false);
    });

    it('shows Layout Clear · 0 Issues once the analysis reports none', async () => {
      await setup({ issueCount: 0 });
      const pill = button('.health-pill');
      expect(text(pill)).toBe('Layout Clear · 0 Issues');
      expect(pill.classList.contains('is-clear')).toBe(true);
      expect(pill.getAttribute('aria-label')).toBe(
        'Layout clear, 0 rule issues. Open Floor Studio',
      );
    });

    it('uses the singular for one issue', async () => {
      await setup({ issueCount: 1 });
      expect(text(button('.health-pill'))).toBe('1 Rule Issue');
      expect(button('.health-pill').getAttribute('aria-label')).toBe(
        '1 rule issue. Open Floor Studio issues',
      );
    });

    it('opens the studio and asks for the Rule Issues tab when clicked', async () => {
      await setup();
      const floorPlan = TestBed.inject(FloorPlanStore);
      const before = floorPlan.issuesPanelRequested();
      button('.health-pill').click();
      expect(navigate).toHaveBeenCalledWith('/studio');
      expect(floorPlan.issuesPanelRequested()).toBe(before + 1);
    });
  });

  describe('navigation', () => {
    it('links to the three views', async () => {
      await setup();
      const links = Array.from(host.querySelectorAll<HTMLAnchorElement>('.nav-pill'));
      expect(links.map((link) => text(link))).toEqual([
        'Floor Studio',
        'Attendees',
        'Access Controls',
      ]);
      expect(links.map((link) => link.getAttribute('href'))).toEqual([
        '/studio',
        '/attendees',
        '/controls',
      ]);
    });
  });

  describe('session policy pill', () => {
    it('shows the tier and a countdown that ticks every second', async () => {
      await setup();
      expect(text(button('.policy-pill'))).toBe('Floor & Attendees · 15:00');

      (TestBed.inject(CLOCK) as FakeClock).advance(1000);
      TestBed.tick();
      expect(text(button('.policy-pill'))).toBe('Floor & Attendees · 14:59');
    });

    it('uses a monospaced countdown and a green dot while active', async () => {
      await setup();
      expect(host.querySelector('.policy-time')?.classList.contains('vg-mono')).toBe(true);
      expect(button('.policy-pill').classList.contains('is-active')).toBe(true);
    });

    it('announces the time left once a minute, not every second', async () => {
      await setup();
      const live = host.querySelector('[aria-live="polite"]');
      expect(text(live)).toBe('15 minutes of agent access remaining');

      const clock = TestBed.inject(CLOCK) as FakeClock;
      clock.advance(1000);
      TestBed.tick();
      expect(text(live)).toBe('15 minutes of agent access remaining');

      clock.advance(60_000);
      TestBed.tick();
      expect(text(live)).toBe('14 minutes of agent access remaining');
    });

    it('turns red and says Expired after the grant ends', async () => {
      await setup();
      (TestBed.inject(CLOCK) as FakeClock).advance(15 * 60_000);
      TestBed.tick();
      expect(text(button('.policy-pill'))).toBe('Floor & Attendees · Expired');
      expect(button('.policy-pill').classList.contains('is-active')).toBe(false);
      expect(text(host.querySelector('[aria-live="polite"]'))).toBe('Agent access expired');
    });
  });

  describe('policy popover', () => {
    it('is closed until the pill is clicked, then lists what the agent may do', async () => {
      await setup();
      expect(document.body.querySelector('.popover')).toBeNull();
      expect(button('.policy-pill').getAttribute('aria-expanded')).toBe('false');

      await openPopover();
      expect(document.body.querySelector('.popover')).not.toBeNull();
      expect(button('.policy-pill').getAttribute('aria-expanded')).toBe('true');

      expect(listOf('vg-policy-can')).toEqual([
        'Read the floor plan',
        'Check layout rules',
        'Switch views',
        'Move tables',
        'Add tables',
        'Seat attendees',
        'Search attendees',
        'Create pairing rules',
        'Enroll attendees',
      ]);
      expect(listOf('vg-policy-ask')).toEqual([
        'Auto-seat attendees',
        'Edit the focused table (removal only)',
      ]);
      expect(listOf('vg-policy-blocked')).toEqual(['Reset the layout']);
    });

    it('moves every write tool to Blocked once the grant is revoked', async () => {
      await setup();
      TestBed.inject(AccessControlStore).revoke();
      await openPopover();
      expect(listOf('vg-policy-can')).toEqual([
        'Read the floor plan',
        'Check layout rules',
        'Switch views',
        'Search attendees',
      ]);
      expect(listOf('vg-policy-ask')).toEqual(['Nothing right now']);
      expect(listOf('vg-policy-blocked')).toHaveLength(8);
    });

    it('Extend 15 min starts a fresh 15 minute grant at the same tier', async () => {
      await setup();
      const acl = TestBed.inject(AccessControlStore);
      const grant = vi.spyOn(acl, 'grant');
      (TestBed.inject(CLOCK) as FakeClock).advance(5 * 60_000);
      await openPopover();

      button('.action-primary').click();
      expect(grant).toHaveBeenCalledWith('floor_and_attendees', 900_000);
      TestBed.tick();
      expect(text(button('.policy-pill'))).toBe('Floor & Attendees · 15:00');
    });

    it('Revoke now ends the grant', async () => {
      await setup();
      const acl = TestBed.inject(AccessControlStore);
      const revoke = vi.spyOn(acl, 'revoke');
      await openPopover();

      button('.action-danger').click();
      expect(revoke).toHaveBeenCalledTimes(1);
      TestBed.tick();
      expect(acl.policy().revoked).toBe(true);
      expect(text(button('.policy-pill'))).toBe('Floor & Attendees · Revoked');
      expect(button('.action-danger').disabled).toBe(true);
    });

    it('Open Access Controls navigates to /controls and closes the popover', async () => {
      await setup();
      await openPopover();
      button('.action-link').click();
      await fixture.whenStable();
      expect(navigate).toHaveBeenCalledWith('/controls');
      expect(document.body.querySelector('.popover')).toBeNull();
    });

    it('closes on Escape and gives focus back to the pill', async () => {
      await setup();
      await openPopover();
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await fixture.whenStable();
      expect(document.body.querySelector('.popover')).toBeNull();
      expect(document.activeElement).toBe(button('.policy-pill'));
    });
  });

  describe('WebMCP button', () => {
    it('shows the tool count from the bridge', async () => {
      await setup();
      expect(text(button('.webmcp-pill'))).toBe('WebMCP · 8');

      toolCount.set(9);
      await fixture.whenStable();
      expect(text(button('.webmcp-pill'))).toBe('WebMCP · 9');
    });

    it.each<[WebMcpMode, string, string]>([
      ['native', 'Native Chrome WebMCP', 'is-native'],
      ['polyfill', 'Polyfill Runtime', 'is-polyfill'],
      ['unavailable', 'WebMCP unavailable (insecure context)', 'is-unavailable'],
    ])('explains the %s runtime in its tooltip and dot', async (mode, tooltip, dotClass) => {
      await setup();
      runtimeMode.set(mode);
      await fixture.whenStable();
      const pill = fixture.debugElement.query(By.css('.webmcp-pill'));
      expect(pill.injector.get(MatTooltip).message).toBe(tooltip);
      expect(host.querySelector('.webmcp-pill .dot')?.classList.contains(dotClass)).toBe(true);
    });

    it('toggles the inspector', async () => {
      await setup();
      const pill = button('.webmcp-pill');
      expect(fixture.componentInstance.inspectorOpen()).toBe(false);
      expect(pill.getAttribute('aria-pressed')).toBe('false');

      pill.click();
      await fixture.whenStable();
      expect(fixture.componentInstance.inspectorOpen()).toBe(true);
      expect(pill.getAttribute('aria-pressed')).toBe('true');

      pill.click();
      expect(fixture.componentInstance.inspectorOpen()).toBe(false);
    });
  });

  describe('theme button', () => {
    it('switches the theme and its own label', async () => {
      await setup();
      const toggle = button('.theme-button');
      expect(toggle.getAttribute('aria-label')).toBe('Switch to dark theme');

      toggle.click();
      await fixture.whenStable();
      expect(document.documentElement.dataset['theme']).toBe('dark');
      expect(toggle.getAttribute('aria-label')).toBe('Switch to light theme');
    });
  });

  describe('help menu', () => {
    const items = (): HTMLButtonElement[] =>
      Array.from(document.body.querySelectorAll<HTMLButtonElement>('.mat-mdc-menu-item'));
    const item = (label: string): HTMLButtonElement => {
      const found = items().find((candidate) => text(candidate).startsWith(label));
      if (!found) throw new Error(`No menu item starts with ${label}`);
      return found;
    };

    async function openMenu(): Promise<void> {
      button('.help-button').click();
      TestBed.tick();
      await fixture.whenStable();
    }

    async function settleDialog(): Promise<void> {
      await vi.dynamicImportSettled();
      TestBed.tick();
      await fixture.whenStable();
      TestBed.tick();
    }

    it('offers getting started, keyboard shortcuts and reset', async () => {
      await setup();
      expect(button('.help-button').getAttribute('aria-label')).toBe('Help');
      await openMenu();
      expect(items().map((entry) => text(entry))).toEqual([
        'Getting started',
        'Keyboard shortcuts ?',
        'Reset scenario…',
      ]);
    });

    it('opens the Getting Started guide again, even after it was dismissed', async () => {
      await setup();
      await openMenu();
      item('Getting started').click();
      await settleDialog();

      expect(document.body.querySelectorAll('vg-getting-started')).toHaveLength(1);
      expect(text(document.body.querySelector('.title'))).toBe('Welcome to VenueGrid Studio');
    });

    it('opens the shortcut sheet', async () => {
      await setup();
      await openMenu();
      item('Keyboard shortcuts').click();
      await settleDialog();

      expect(document.body.querySelectorAll('vg-shortcut-sheet')).toHaveLength(1);
    });

    describe('Reset scenario…', () => {
      /** Applies the seed's first quick fix, so the layout differs from the seed. */
      function changeLayout(): { analysis: LayoutAnalysis; commands: StudioCommands } {
        const analysis = TestBed.inject(LayoutAnalysis);
        const commands = TestBed.inject(StudioCommands);
        const fix = analysis.issues().find((issue) => issue.quickFix)?.quickFix;
        if (!fix) throw new Error('The seed has no quick fix');
        commands.applyQuickFix(fix, 'human');
        TestBed.tick();
        return { analysis, commands };
      }

      async function askToReset(): Promise<void> {
        await openMenu();
        item('Reset scenario').click();
        await settleDialog();
      }

      it('asks first, with the exact warning text', async () => {
        await setup();
        const { analysis } = changeLayout();
        const changed = analysis.issueCount();

        await askToReset();
        expect(text(document.body.querySelector('vg-reset-confirm .text'))).toBe(
          'Restore Summit Gala 2026? This replaces the floor plan and seating. Your access policy and audit log are kept.',
        );
        expect(RESET_CONFIRM_TEXT).toBe(text(document.body.querySelector('.text')));
        expect(analysis.issueCount()).toBe(changed);
      });

      it('restores the seed when confirmed', async () => {
        await setup();
        const { analysis } = changeLayout();
        expect(analysis.issueCount()).toBeLessThan(4);

        await askToReset();
        const closed = TestBed.inject(MatDialog).openDialogs[0].afterClosed().toPromise();
        const confirm = Array.from(
          document.body.querySelectorAll<HTMLButtonElement>('.action'),
        ).find((entry) => text(entry) === 'Restore scenario');
        confirm?.click();
        await closed;
        TestBed.tick();

        expect(analysis.issueCount()).toBe(4);
        expect(text(button('.health-pill'))).toBe('4 Rule Issues');
      });

      it('changes nothing when cancelled', async () => {
        await setup();
        const { analysis } = changeLayout();
        const changed = analysis.issueCount();

        await askToReset();
        const closed = TestBed.inject(MatDialog).openDialogs[0].afterClosed().toPromise();
        const cancel = Array.from(
          document.body.querySelectorAll<HTMLButtonElement>('.action'),
        ).find((entry) => text(entry) === 'Cancel');
        cancel?.click();
        await closed;
        TestBed.tick();

        expect(analysis.issueCount()).toBe(changed);
      });
    });
  });
});
