import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FakeClock } from '../../../testing/fake-clock';
import { provideVgTestingCore } from '../../../testing/testing-providers';
import type { ApprovalDecision } from '../../core/domain/access-policy';
import {
  AccessControlStore,
  type ApprovalRequestInput,
} from '../../core/state/access-control-store';
import { CLOCK } from '../../core/state/clock';
import { APPROVAL_GUARD_MS, ApprovalBar } from './approval-bar';

const MAYA: ApprovalRequestInput = {
  toolName: 'propose_auto_seating',
  traceId: 'trace_1',
  minTier: 'attendees_unlocked',
  headline: 'Seat 3 unassigned attendees',
  items: [
    { label: 'Maya Lin → T2 · Founders VIP', detail: 'VIP zone seat' },
    { label: 'Ben Ortiz → T3 · Table 3' },
  ],
  consequence: 'This moves 3 attendees. You can undo it afterwards.',
};

describe('ApprovalBar', () => {
  let fixture: ComponentFixture<ApprovalBar>;
  let host: HTMLElement;
  let acl: AccessControlStore;
  let clock: FakeClock;

  async function create(): Promise<void> {
    TestBed.configureTestingModule({ providers: provideVgTestingCore() });
    acl = TestBed.inject(AccessControlStore);
    clock = TestBed.inject(CLOCK) as FakeClock;
    fixture = TestBed.createComponent(ApprovalBar);
    host = fixture.nativeElement as HTMLElement;
    await fixture.whenStable();
  }

  async function settle(): Promise<void> {
    TestBed.tick();
    await fixture.whenStable();
  }

  /**
   * Queues a request and lets the bar react to it. The pending decision is wrapped in an object
   * because an async function would otherwise wait for it, and nobody has decided yet.
   */
  async function request(
    input: ApprovalRequestInput = MAYA,
  ): Promise<{ decision: Promise<ApprovalDecision> }> {
    const decision = acl.requestApproval(input);
    await settle();
    return { decision };
  }

  const text = (element: Element | null): string =>
    (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const query = <T extends HTMLElement>(selector: string): T => {
    const found = host.querySelector<T>(selector);
    if (!found) throw new Error(`No element matches ${selector}`);
    return found;
  };

  describe('when nothing is waiting', () => {
    it('is hidden and renders no content', async () => {
      await create();
      expect(host.classList.contains('is-open')).toBe(false);
      expect(host.querySelector('.bar')).toBeNull();
      expect(host.querySelector('button')).toBeNull();
    });
  });

  describe('with a request', () => {
    it('shows the eyebrow, headline, consequence and the PRD example chip with its rationale', async () => {
      await create();
      await request();
      expect(host.classList.contains('is-open')).toBe(true);
      expect(text(query('.eyebrow'))).toBe('Organizer Sign-Off Required');
      expect(text(query('.headline'))).toBe('Seat 3 unassigned attendees');
      expect(text(query('.consequence'))).toBe(
        'This moves 3 attendees. You can undo it afterwards.',
      );

      const chips = Array.from(host.querySelectorAll('.chip'));
      expect(chips).toHaveLength(2);
      expect(text(chips[0].querySelector('.chip-label'))).toBe('Maya Lin → T2 · Founders VIP');
      expect(text(chips[0].querySelector('.chip-detail'))).toBe('VIP zone seat');
      expect(chips[1].querySelector('.chip-detail')).toBeNull();
    });

    it('offers Approve & Commit and Decline, and a reason box limited to 200 characters', async () => {
      await create();
      await request();
      expect(text(query('.button-approve'))).toBe('Approve & Commit');
      expect(text(query('.button-decline'))).toBe('Decline');
      const reason = query<HTMLInputElement>('.reason');
      expect(reason.getAttribute('placeholder')).toBe('Reason if declining...');
      expect(reason.getAttribute('maxlength')).toBe('200');
    });

    it('shows how many requests are waiting', async () => {
      await create();
      await request();
      expect(text(query('.progress'))).toBe('1 of 1 pending');
      await request({ ...MAYA, traceId: 'trace_2', headline: 'Second request' });
      expect(text(query('.progress'))).toBe('1 of 2 pending');
      expect(text(query('.headline'))).toBe('Seat 3 unassigned attendees');
    });
  });

  describe('deciding', () => {
    it('Approve & Commit approves the request on screen', async () => {
      await create();
      const approve = vi.spyOn(acl, 'approve');
      const { decision } = await request();
      const id = acl.approvals()[0].id;

      clock.advance(APPROVAL_GUARD_MS);
      await settle();
      query('.button-approve').click();
      await settle();

      expect(approve).toHaveBeenCalledWith(id);
      await expect(decision).resolves.toEqual({ approved: true });
      expect(acl.approvals()).toHaveLength(0);
    });

    it('Decline passes the trimmed reason', async () => {
      await create();
      const decline = vi.spyOn(acl, 'decline');
      const { decision } = await request();
      const id = acl.approvals()[0].id;
      clock.advance(APPROVAL_GUARD_MS);
      await settle();

      const reason = query<HTMLInputElement>('.reason');
      reason.value = '  Not before the keynote  ';
      reason.dispatchEvent(new Event('input'));
      query('.button-decline').click();
      await settle();

      expect(decline).toHaveBeenCalledWith(id, 'Not before the keynote');
      await expect(decision).resolves.toEqual({
        approved: false,
        cancelled: false,
        reason: 'declined',
        note: 'Not before the keynote',
      });
    });

    it('Enter in the reason box declines', async () => {
      await create();
      const decline = vi.spyOn(acl, 'decline');
      const { decision } = await request();
      clock.advance(APPROVAL_GUARD_MS);
      await settle();

      const reason = query<HTMLInputElement>('.reason');
      reason.value = 'Too soon';
      reason.dispatchEvent(new Event('input'));
      reason.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await settle();

      expect(decline).toHaveBeenCalledTimes(1);
      await expect(decision).resolves.toMatchObject({ reason: 'declined', note: 'Too soon' });
    });

    it('moves to the next request with an empty reason box', async () => {
      await create();
      await request();
      await request({ ...MAYA, traceId: 'trace_2', headline: 'Second request' });
      clock.advance(APPROVAL_GUARD_MS);
      await settle();

      const reason = query<HTMLInputElement>('.reason');
      reason.value = 'First reason';
      reason.dispatchEvent(new Event('input'));
      await settle();
      query('.button-approve').click();
      await settle();

      expect(text(query('.headline'))).toBe('Second request');
      expect(text(query('.progress'))).toBe('1 of 1 pending');
      expect(query<HTMLInputElement>('.reason').value).toBe('');
    });

    it('collapses and hides its content from assistive technology once nothing is left', async () => {
      await create();
      await request();
      clock.advance(APPROVAL_GUARD_MS);
      await settle();
      query('.button-approve').click();
      await settle();

      expect(host.classList.contains('is-open')).toBe(false);
      const bar = query('.bar');
      expect(bar.getAttribute('aria-hidden')).toBe('true');
      expect(bar.hasAttribute('inert')).toBe(true);
    });

    it('closes when the policy is revoked while the request is waiting', async () => {
      await create();
      const { decision } = await request();
      acl.revoke();
      await settle();
      await expect(decision).resolves.toMatchObject({ reason: 'policy_revoked' });
      expect(host.classList.contains('is-open')).toBe(false);
    });
  });

  describe('accidental click guard', () => {
    it('keeps both buttons disabled for 400 ms after a request appears', async () => {
      await create();
      const approve = vi.spyOn(acl, 'approve');
      await request();
      expect(query<HTMLButtonElement>('.button-approve').disabled).toBe(true);
      expect(query<HTMLButtonElement>('.button-decline').disabled).toBe(true);

      clock.advance(APPROVAL_GUARD_MS - 1);
      await settle();
      expect(query<HTMLButtonElement>('.button-approve').disabled).toBe(true);
      query('.button-approve').click();
      expect(approve).not.toHaveBeenCalled();

      clock.advance(1);
      await settle();
      expect(query<HTMLButtonElement>('.button-approve').disabled).toBe(false);
      expect(query<HTMLButtonElement>('.button-decline').disabled).toBe(false);
    });

    it('guards Enter in the reason box too', async () => {
      await create();
      const decline = vi.spyOn(acl, 'decline');
      await request();
      query('.reason').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      expect(decline).not.toHaveBeenCalled();
    });

    it('starts again for the next request in the queue', async () => {
      await create();
      await request();
      await request({ ...MAYA, traceId: 'trace_2', headline: 'Second request' });
      clock.advance(APPROVAL_GUARD_MS);
      await settle();
      query('.button-approve').click();
      await settle();

      expect(query<HTMLButtonElement>('.button-approve').disabled).toBe(true);
      clock.advance(APPROVAL_GUARD_MS);
      await settle();
      expect(query<HTMLButtonElement>('.button-approve').disabled).toBe(false);
    });

    it('leaves no timer running once the request is settled', async () => {
      await create();
      await request();
      clock.advance(APPROVAL_GUARD_MS);
      await settle();
      query('.button-approve').click();
      await settle();
      // The policy ticker is the only timer left.
      expect(clock.activeTimerCount).toBe(1);
    });
  });

  describe('focus', () => {
    it('moves focus to the bar when it is revealed', async () => {
      await create();
      await request();
      expect(document.activeElement).toBe(query('.bar'));
    });

    it('leaves focus alone while the organizer is typing in a text field', async () => {
      await create();
      const field = document.createElement('input');
      document.body.appendChild(field);
      field.focus();

      await request();
      expect(document.activeElement).toBe(field);
      field.remove();
    });
  });
});
