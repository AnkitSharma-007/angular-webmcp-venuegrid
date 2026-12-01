import { ChangeDetectionStrategy, Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { FakeClock } from '../../../../testing/fake-clock';
import { provideVgTestingCore } from '../../../../testing/testing-providers';
import { AttendeeStore } from '../../../core/state/attendee-store';
import { ActivityLog } from '../../../core/state/activity-log';
import { CLOCK } from '../../../core/state/clock';
import { AttendeeForm } from '../attendee-form/attendee-form';
import { AttendeesPage, SEARCH_DEBOUNCE_MS } from './attendees-page';

@Component({
  selector: 'vg-attendee-form',
  template: '<p class="form-stub">form</p>',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class FormStub {}

describe('AttendeesPage', () => {
  let fixture: ComponentFixture<AttendeesPage>;
  let host: HTMLElement;
  let clock: FakeClock;

  async function settle(): Promise<void> {
    TestBed.tick();
    await fixture.whenStable();
    TestBed.tick();
  }

  beforeEach(async () => {
    TestBed.configureTestingModule({ providers: [...provideVgTestingCore()] });
    TestBed.overrideComponent(AttendeesPage, {
      remove: { imports: [AttendeeForm] },
      add: { imports: [FormStub] },
    });
    clock = TestBed.inject(CLOCK) as FakeClock;
    fixture = TestBed.createComponent(AttendeesPage);
    host = fixture.nativeElement as HTMLElement;
    await settle();
  });

  afterEach(() => {
    TestBed.inject(MatDialog).closeAll();
    fixture.destroy();
    document.querySelectorAll('.cdk-overlay-container').forEach((el) => (el.innerHTML = ''));
  });

  const text = (element: Element | null | undefined): string =>
    (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const all = (selector: string): HTMLElement[] => [
    ...host.querySelectorAll<HTMLElement>(selector),
  ];
  const rowIds = (): string[] =>
    all('tr[data-attendee-id]').map((row) => row.dataset['attendeeId']!);
  const chip = (label: string): HTMLElement =>
    all('mat-chip-option').find((option) => text(option).startsWith(label))!;

  async function pickFilter(label: string): Promise<void> {
    chip(label).querySelector<HTMLElement>('.mdc-evolution-chip__action--primary')!.click();
    await settle();
  }

  async function search(value: string): Promise<void> {
    const input = host.querySelector<HTMLInputElement>('#vg-roster-search')!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    clock.advance(SEARCH_DEBOUNCE_MS);
    await settle();
  }

  it('lists all 24 seed attendees with the counts on the chips', () => {
    expect(rowIds()).toHaveLength(24);
    expect(text(host.querySelector('.summary'))).toBe('24 attendees · 3 unassigned');
    expect(all('mat-chip-option').map((option) => text(option))).toEqual([
      'All 24',
      'Unassigned 3',
      'VIP 6',
      'Pinned 3',
      'Has Rules 6',
    ]);
  });

  it.each([
    ['Unassigned', 3],
    ['VIP', 6],
    ['Pinned', 3],
    ['Has Rules', 6],
  ])('the %s filter shows %i attendees', async (label, count) => {
    await pickFilter(label);
    expect(rowIds()).toHaveLength(count);
  });

  it('goes back to everyone when the selected chip is clicked again', async () => {
    await pickFilter('VIP');
    expect(rowIds()).toHaveLength(6);
    await pickFilter('VIP');
    expect(rowIds()).toHaveLength(24);
  });

  it('finds "quill" in company names after the 150 ms pause', async () => {
    const input = host.querySelector<HTMLInputElement>('#vg-roster-search')!;
    input.value = 'quill';
    input.dispatchEvent(new Event('input'));
    clock.advance(SEARCH_DEBOUNCE_MS - 1);
    await settle();
    expect(rowIds()).toHaveLength(24);

    clock.advance(1);
    await settle();
    expect(rowIds()).toEqual(['att_04', 'att_13', 'att_23']);
    expect(clock.activeTimerCount).toBe(0);
  });

  it('restarts the pause with every keystroke', async () => {
    const input = host.querySelector<HTMLInputElement>('#vg-roster-search')!;
    input.value = 'qu';
    input.dispatchEvent(new Event('input'));
    clock.advance(100);
    input.value = 'quill';
    input.dispatchEvent(new Event('input'));
    clock.advance(100);
    await settle();
    expect(rowIds()).toHaveLength(24);

    clock.advance(50);
    await settle();
    expect(rowIds()).toHaveLength(3);
  });

  it('combines the search with a filter', async () => {
    await pickFilter('Unassigned');
    await search('quill');
    expect(rowIds()).toEqual(['att_23']);
  });

  it('shows a helpful empty state with a Clear search button', async () => {
    await search('zzz');
    expect(rowIds()).toEqual([]);
    expect(text(host.querySelector('.empty p'))).toBe('No attendees match "zzz".');

    host.querySelector<HTMLElement>('.empty button')!.click();
    await settle();
    expect(rowIds()).toHaveLength(24);
    expect(host.querySelector<HTMLInputElement>('#vg-roster-search')!.value).toBe('');
  });

  it('renders the VIP badge, the table code and the muted Unassigned pill', () => {
    const row = (id: string): HTMLElement => host.querySelector(`tr[data-attendee-id="${id}"]`)!;
    expect(row('att_01').querySelector('.vip-badge')).not.toBeNull();
    expect(text(row('att_01').querySelector('.pill'))).toBe('T1');
    expect(row('att_16').querySelector('.vip-badge')).toBeNull();
    expect(text(row('att_16').querySelector('.pill'))).toBe('T4');
    expect(text(row('att_22').querySelector('.pill'))).toBe('Unassigned');
    expect(row('att_22').querySelector('.pill-muted')).not.toBeNull();
    expect(text(row('att_04').querySelector('td:last-child'))).toBe('1');
  });

  it('lets a person pin and unpin a guest without any policy check', async () => {
    const roster = TestBed.inject(AttendeeStore);
    const toggle = host.querySelector<HTMLButtonElement>(
      'tr[data-attendee-id="att_16"] mat-slide-toggle button',
    )!;
    expect(roster.byId().get('att_16')?.pinned).toBe(false);

    toggle.click();
    await settle();
    expect(roster.byId().get('att_16')?.pinned).toBe(true);
    expect(TestBed.inject(ActivityLog).entries()[0].actor).toBe('human');

    toggle.click();
    await settle();
    expect(roster.byId().get('att_16')?.pinned).toBe(false);
  });

  it('shows each rule with its type, names, reason and status badge', () => {
    const rule = (id: string): HTMLElement => host.querySelector(`[data-rule-id="${id}"]`)!;
    expect(text(rule('rule_01').querySelector('.type-chip'))).toBe('Keep apart');
    expect(text(rule('rule_01').querySelector('.status'))).toBe('Conflict');
    expect(text(rule('rule_01').querySelector('.rule-names'))).toContain('&');
    expect(text(rule('rule_01').querySelector('.rule-reason'))).toBe('Competing founders');
    expect(text(rule('rule_02').querySelector('.type-chip'))).toBe('Seat together');
    expect(text(rule('rule_02').querySelector('.status'))).toBe('Conflict');
    expect(text(rule('rule_03').querySelector('.status'))).toBe('Satisfied');
  });

  it('shows Pending for a rule whose guests are not both seated', async () => {
    const roster = TestBed.inject(AttendeeStore);
    roster.setAttendees(
      roster.attendees().map((a) => (a.id === 'att_20' ? { ...a, tableId: null } : a)),
    );
    await settle();
    expect(text(host.querySelector('[data-rule-id="rule_03"] .status'))).toBe('Pending');
  });

  it('opens the Add Rule dialog on demand', async () => {
    const dialog = TestBed.inject(MatDialog);
    expect(dialog.openDialogs).toHaveLength(0);

    const button = all('.rules-head button')[0];
    expect(text(button)).toContain('Add Rule');
    button.click();
    await vi.waitFor(() => expect(dialog.openDialogs).toHaveLength(1));
  });
});
