import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import type { MockInstance } from 'vitest';
import { FakeClock } from '../../../testing/fake-clock';
import { provideVgTestingCore } from '../../../testing/testing-providers';
import type { InvocationSource } from '../../core/domain/access-policy';
import { AccessControlStore } from '../../core/state/access-control-store';
import { ActivityPulseStore, TOAST_VISIBLE_MS } from '../../core/state/activity-pulse-store';
import { CLOCK } from '../../core/state/clock';
import { AgentToast } from './agent-toast';

const MOVE_SUMMARY = 'Agent · reposition_table → T5 (15.20m, 7.80m)';

describe('AgentToast', () => {
  let fixture: ComponentFixture<AgentToast>;
  let host: HTMLElement;
  let pulses: ActivityPulseStore;
  let acl: AccessControlStore;
  let clock: FakeClock;
  let navigate: MockInstance<Router['navigateByUrl']>;

  /** Timers are faked, so the fixture is driven with `TestBed.tick()` and never `whenStable()`. */
  function create(configure?: () => void): void {
    vi.useFakeTimers();
    TestBed.configureTestingModule({ providers: [...provideVgTestingCore(), provideRouter([])] });
    configure?.();
    pulses = TestBed.inject(ActivityPulseStore);
    acl = TestBed.inject(AccessControlStore);
    clock = TestBed.inject(CLOCK) as FakeClock;
    navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    fixture = TestBed.createComponent(AgentToast);
    host = fixture.nativeElement as HTMLElement;
    TestBed.tick();
  }

  const toast = (): HTMLElement | null => host.querySelector('.toast');
  const liveRegion = (): HTMLElement => host.querySelector('.visually-hidden') as HTMLElement;
  const text = (element: Element | null): string =>
    (element?.textContent ?? '').replace(/\s+/g, ' ').trim();

  function emitMove(): void {
    pulses.emit({ toolName: 'reposition_table', tableIds: ['table_5'], summary: MOVE_SUMMARY });
    TestBed.tick();
  }

  function blockedCall(
    source: InvocationSource = 'external_agent',
    outcome: 'POLICY_BLOCKED' | 'SUCCESS' = 'POLICY_BLOCKED',
    toolName = 'reset_venue_layout',
  ): void {
    acl.recordAudit({ toolName, source, outcome, summary: 'Refused' });
    TestBed.tick();
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('agent activity', () => {
    it('shows nothing until an agent does something', () => {
      create();
      expect(toast()).toBeNull();
      expect(text(liveRegion())).toBe('');
    });

    it('renders the latest summary as a polite status', () => {
      create();
      emitMove();
      expect(text(toast())).toBe(MOVE_SUMMARY);
      expect(toast()?.getAttribute('role')).toBe('status');
      expect(toast()?.getAttribute('aria-live')).toBe('polite');
      expect(toast()?.classList.contains('is-blocked')).toBe(false);
      expect(toast()?.querySelector('button')).toBeNull();
    });

    it('repeats the summary in a hidden live region that stays in the page', () => {
      create();
      emitMove();
      expect(liveRegion().getAttribute('aria-live')).toBe('polite');
      expect(text(liveRegion())).toBe(MOVE_SUMMARY);
    });

    it('disappears when the store clears it', () => {
      create();
      emitMove();
      expect(toast()).not.toBeNull();

      vi.advanceTimersByTime(TOAST_VISIBLE_MS);
      TestBed.tick();
      expect(toast()).toBeNull();
      expect(text(liveRegion())).toBe('');
    });

    it('shows the newest summary when a second action follows', () => {
      create();
      emitMove();
      pulses.emit({ toolName: 'seat_attendee', tableIds: [], summary: 'Agent · seat_attendee' });
      TestBed.tick();
      expect(text(toast())).toBe('Agent · seat_attendee');
    });
  });

  describe('policy-blocked variant', () => {
    it('names the tool and the tier it needs, with an action', () => {
      create();
      blockedCall();
      expect(text(toast())).toBe(
        'Agent was blocked: reset_venue_layout needs Full Supervised. Open Access Controls',
      );
      expect(toast()?.classList.contains('is-blocked')).toBe(true);
      expect(text(toast()?.querySelector('button') ?? null)).toBe('Open Access Controls');
      expect(text(liveRegion())).toBe(
        'Agent was blocked: reset_venue_layout needs Full Supervised.',
      );
    });

    it('opens Access Controls and dismisses itself when the action is used', () => {
      create();
      blockedCall();
      (toast()?.querySelector('button') as HTMLButtonElement).click();
      TestBed.tick();
      expect(navigate).toHaveBeenCalledWith('/controls');
      expect(toast()).toBeNull();
    });

    it('goes away after four seconds', () => {
      create();
      blockedCall();
      clock.advance(TOAST_VISIBLE_MS - 1);
      TestBed.tick();
      expect(toast()).not.toBeNull();

      clock.advance(1);
      TestBed.tick();
      expect(toast()).toBeNull();
      expect(clock.activeTimerCount).toBe(1); // only the policy ticker is left
    });

    it('ignores blocked calls from the simulator and calls that succeeded', () => {
      create();
      blockedCall('dev_simulator');
      expect(toast()).toBeNull();
      blockedCall('external_agent', 'SUCCESS', 'reposition_table');
      expect(toast()).toBeNull();
    });

    it('ignores a blocked call that was already in the log when the page loaded', () => {
      create(() => {
        TestBed.inject(AccessControlStore).recordAudit({
          toolName: 'reset_venue_layout',
          source: 'external_agent',
          outcome: 'POLICY_BLOCKED',
          summary: 'Refused earlier',
        });
      });
      expect(toast()).toBeNull();
    });

    it('shows the block when a pending request is later refused by the policy', () => {
      create();
      const id = acl.recordAudit({
        toolName: 'propose_auto_seating',
        source: 'external_agent',
        outcome: 'PENDING_APPROVAL',
        summary: 'Waiting',
      });
      TestBed.tick();
      expect(toast()).toBeNull();

      acl.updateAudit(id, { outcome: 'POLICY_BLOCKED' });
      TestBed.tick();
      expect(text(toast())).toContain('Agent was blocked: propose_auto_seating needs');
    });

    it('yields to a newer activity toast', () => {
      create();
      blockedCall();
      clock.advance(10);
      emitMove();
      expect(text(toast())).toBe(MOVE_SUMMARY);
    });
  });
});
