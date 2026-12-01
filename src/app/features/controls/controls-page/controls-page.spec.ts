import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FakeClock } from '../../../../testing/fake-clock';
import { TEST_NOW, provideVgTestingCore } from '../../../../testing/testing-providers';
import { AccessControlStore } from '../../../core/state/access-control-store';
import { CLOCK } from '../../../core/state/clock';
import { ControlsPage } from './controls-page';

describe('ControlsPage', () => {
  let fixture: ComponentFixture<ControlsPage>;
  let host: HTMLElement;
  let acl: AccessControlStore;
  let clock: FakeClock;

  async function settle(): Promise<void> {
    TestBed.tick();
    await fixture.whenStable();
    TestBed.tick();
  }

  beforeEach(async () => {
    TestBed.configureTestingModule({ providers: [...provideVgTestingCore()] });
    acl = TestBed.inject(AccessControlStore);
    clock = TestBed.inject(CLOCK) as FakeClock;
    fixture = TestBed.createComponent(ControlsPage);
    host = fixture.nativeElement as HTMLElement;
    await settle();
  });

  afterEach(() => fixture.destroy());

  const text = (element: Element | null | undefined): string =>
    (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const all = (selector: string): HTMLElement[] => [
    ...host.querySelectorAll<HTMLElement>(selector),
  ];
  const card = (tier: string): HTMLElement => host.querySelector(`.tier[data-tier="${tier}"]`)!;
  const capabilityNames = (tier: string): string[] =>
    [...card(tier).querySelectorAll('.cap-name')].map((el) => text(el));
  const button = (label: string): HTMLButtonElement =>
    all('button').find((el) => text(el) === label) as HTMLButtonElement;
  const durationChip = (label: string): HTMLElement =>
    all('mat-chip-option').find((chip) => text(chip) === label)!;

  async function pickDuration(label: string): Promise<void> {
    durationChip(label).querySelector<HTMLElement>('.mdc-evolution-chip__action--primary')!.click();
    await settle();
  }

  it('shows four tier cards in a radio group, with the current tier selected', () => {
    expect(host.querySelector('[role="radiogroup"]')).not.toBeNull();
    expect(all('.tier').map((el) => el.dataset['tier'])).toEqual([
      'observe_only',
      'attendees_unlocked',
      'floor_and_attendees',
      'full_supervised',
    ]);
    expect(all('.tier').map((el) => el.getAttribute('aria-checked'))).toEqual([
      'false',
      'false',
      'true',
      'false',
    ]);
    expect(card('floor_and_attendees').classList).toContain('selected');
    expect(all('.tier').map((el) => el.getAttribute('tabindex'))).toEqual(['-1', '-1', '0', '-1']);
  });

  it('lists only the read-only tools, view switching and attendee search for Observe Only', () => {
    expect(capabilityNames('observe_only')).toEqual([
      'Read the floor plan',
      'Check layout rules',
      'Switch views',
      'Search attendees',
    ]);
  });

  it('adds capabilities tier by tier, derived from the catalog', () => {
    expect(capabilityNames('attendees_unlocked')).toEqual([
      'Read the floor plan',
      'Check layout rules',
      'Switch views',
      'Seat attendees',
      'Auto-seat attendees',
      'Search attendees',
      'Create pairing rules',
      'Enroll attendees',
    ]);
    expect(capabilityNames('floor_and_attendees')).toHaveLength(11);
    expect(capabilityNames('floor_and_attendees')).not.toContain('Reset the layout');
    expect(capabilityNames('full_supervised')).toHaveLength(12);
    expect(capabilityNames('full_supervised')).toContain('Reset the layout');
  });

  it('says which allowed tools still ask first', () => {
    const notes = (tier: string): Record<string, string> =>
      Object.fromEntries(
        [...card(tier).querySelectorAll('.cap')]
          .filter((el) => el.querySelector('.cap-note'))
          .map((el) => [text(el.querySelector('.cap-name')), text(el.querySelector('.cap-note'))]),
      );

    expect(notes('observe_only')).toEqual({});
    expect(notes('full_supervised')).toMatchObject({
      'Auto-seat attendees': 'asks you first',
      'Reset the layout': 'asks you first',
      'Edit the focused table': 'removal asks you first',
    });
  });

  it('moves the selection with the arrow keys, wrapping around', async () => {
    const press = async (tier: string, key: string): Promise<void> => {
      card(tier).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      await settle();
    };

    await press('floor_and_attendees', 'ArrowRight');
    expect(card('full_supervised').getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(card('full_supervised'));

    await press('full_supervised', 'ArrowDown');
    expect(card('observe_only').getAttribute('aria-checked')).toBe('true');

    await press('observe_only', 'ArrowLeft');
    expect(card('full_supervised').getAttribute('aria-checked')).toBe('true');

    await press('full_supervised', 'Home');
    expect(card('observe_only').getAttribute('aria-checked')).toBe('true');

    await press('observe_only', 'End');
    expect(card('full_supervised').getAttribute('aria-checked')).toBe('true');
  });

  it('selects a card on click and on Space', async () => {
    card('attendees_unlocked').click();
    await settle();
    expect(card('attendees_unlocked').getAttribute('aria-checked')).toBe('true');

    card('observe_only').dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    await settle();
    expect(card('observe_only').getAttribute('aria-checked')).toBe('true');
  });

  it('offers 5m, 15m, 30m and No Expiry, with 15m chosen', () => {
    expect(all('mat-chip-option').map((chip) => text(chip))).toEqual([
      '5m',
      '15m',
      '30m',
      'No Expiry',
    ]);
    expect(durationChip('15m').classList).toContain('mat-mdc-chip-selected');
    expect(durationChip('5m').classList).not.toContain('mat-mdc-chip-selected');
  });

  it('grants Full Supervised for 30 minutes on Activate', async () => {
    card('full_supervised').click();
    await pickDuration('30m');

    button('Renew Policy').click();
    await settle();

    expect(acl.policy()).toEqual({
      tier: 'full_supervised',
      grantedAt: TEST_NOW,
      expiresAt: TEST_NOW + 1_800_000,
      revoked: false,
    });
    expect(acl.effectiveTier()).toBe('full_supervised');
    expect(text(host.querySelector('.status-text'))).toBe('Full Supervised is active');
    expect(text(host.querySelector('.status-time'))).toBe('30:00');
  });

  it('grants without an expiry for No Expiry', async () => {
    await pickDuration('No Expiry');

    button('Renew Policy').click();
    await settle();

    expect(acl.policy().expiresAt).toBeNull();
    expect(text(host.querySelector('.status-time'))).toBe('No expiry');
  });

  it('keeps the chosen duration when the chosen chip is clicked again', async () => {
    await pickDuration('5m');
    await pickDuration('5m');

    button('Renew Policy').click();
    await settle();

    expect(acl.policy().expiresAt).toBe(TEST_NOW + 300_000);
  });

  it('revokes at once, without a confirmation', async () => {
    button('Revoke Agent Access').click();
    await settle();

    expect(acl.effectiveTier()).toBe('observe_only');
    expect(acl.policy().revoked).toBe(true);
    expect(host.querySelector('.status')?.getAttribute('data-status')).toBe('revoked');
    expect(text(host.querySelector('.status-text'))).toBe('Agent access revoked');
    expect(text(host.querySelector('.status-time'))).toBe('Revoked');
    expect(button('Revoke Agent Access').disabled).toBe(true);
    expect(document.querySelector('.cdk-overlay-pane')).toBeNull();
  });

  it('turns Activate Policy back on after a revoke, which starts a fresh grant', async () => {
    button('Revoke Agent Access').click();
    await settle();
    expect(button('Activate Policy')).toBeDefined();

    button('Activate Policy').click();
    await settle();

    expect(acl.policy().revoked).toBe(false);
    expect(acl.effectiveTier()).toBe('floor_and_attendees');
    expect(host.querySelector('.status')?.getAttribute('data-status')).toBe('active');
  });

  it('shows the countdown ticking and the expired state', async () => {
    expect(text(host.querySelector('.status-time'))).toBe('15:00');

    clock.advance(60_000);
    await settle();
    expect(text(host.querySelector('.status-time'))).toBe('14:00');

    clock.advance(14 * 60_000);
    await settle();
    expect(host.querySelector('.status')?.getAttribute('data-status')).toBe('expired');
    expect(text(host.querySelector('.status-text'))).toBe('Policy expired');
    expect(text(host.querySelector('.status-time'))).toBe('Expired');
    expect(button('Activate Policy')).toBeDefined();
  });
});
