import { TestBed } from '@angular/core/testing';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { provideVgTestingCore } from '../../../../testing/testing-providers';
import type { PairingRule } from '../../../core/domain/attendee';
import { ActivityLog } from '../../../core/state/activity-log';
import { AttendeeStore } from '../../../core/state/attendee-store';
import { PairingRuleDialog } from './pairing-rule-dialog';

describe('PairingRuleDialog', () => {
  let ref: MatDialogRef<PairingRuleDialog, PairingRule>;
  let root: HTMLElement;
  let closed: PairingRule | undefined | 'pending';

  async function settle(): Promise<void> {
    TestBed.tick();
    await TestBed.inject(MatDialog).openDialogs[0]?.componentInstance;
    await Promise.resolve();
    TestBed.tick();
  }

  beforeEach(async () => {
    TestBed.configureTestingModule({ providers: [...provideVgTestingCore()] });
    closed = 'pending';
    ref = TestBed.inject(MatDialog).open(PairingRuleDialog);
    ref.afterClosed().subscribe((result) => (closed = result));
    root = document.querySelector('vg-pairing-rule-dialog')!;
    await settle();
  });

  afterEach(() => {
    TestBed.inject(MatDialog).closeAll();
    document.querySelectorAll('.cdk-overlay-container').forEach((el) => (el.innerHTML = ''));
  });

  const select = (id: string): HTMLSelectElement => root.querySelector<HTMLSelectElement>(id)!;
  const optionValues = (id: string): string[] =>
    [...select(id).options].map((option) => option.value).filter((value) => value !== '');
  const errors = (): string[] =>
    [...root.querySelectorAll('.error')].map((el) => (el.textContent ?? '').trim());

  async function choose(id: string, value: string): Promise<void> {
    const element = select(id);
    element.value = value;
    element.dispatchEvent(new Event('change'));
    await settle();
  }

  async function typeReason(value: string): Promise<void> {
    const input = root.querySelector<HTMLInputElement>('#vg-rule-reason')!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await settle();
  }

  async function submit(): Promise<void> {
    root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
  }

  it('never offers the same person in both selects', async () => {
    expect(optionValues('#vg-rule-first')).toHaveLength(24);

    await choose('#vg-rule-first', 'att_05');
    expect(optionValues('#vg-rule-second')).toHaveLength(23);
    expect(optionValues('#vg-rule-second')).not.toContain('att_05');

    await choose('#vg-rule-second', 'att_06');
    expect(optionValues('#vg-rule-first')).not.toContain('att_06');
    expect(optionValues('#vg-rule-first')).toContain('att_05');
  });

  it('keeps errors quiet until the first submit, then explains what to fix', async () => {
    expect(errors()).toEqual([]);

    await submit();
    expect(errors()).toEqual([
      'Choose the first attendee.',
      'Choose the second attendee.',
      'Give a reason of 3 to 80 characters.',
    ]);
    expect(closed).toBe('pending');
  });

  it('adds a rule as a person: next id, the shared roster, the timeline and a closed dialog', async () => {
    await choose('#vg-rule-type', 'seat_together');
    await choose('#vg-rule-first', 'att_05');
    await choose('#vg-rule-second', 'att_06');
    await typeReason('  Share a research project  ');
    await submit();

    const roster = TestBed.inject(AttendeeStore);
    expect(roster.rules()).toHaveLength(4);
    expect(roster.rules()[3]).toEqual({
      id: 'rule_04',
      type: 'seat_together',
      attendeeIds: ['att_05', 'att_06'],
      reason: 'Share a research project',
    });
    await vi.waitFor(() => expect(closed).toEqual(roster.rules()[3]));

    const entry = TestBed.inject(ActivityLog).entries()[0];
    expect(entry.actor).toBe('human');
    expect(entry.label).toMatch(/^Added a rule: seat together /);
  });

  it('refuses a rule that repeats or contradicts an existing one', async () => {
    // rule_01: keep apart att_04 and att_09
    await choose('#vg-rule-first', 'att_04');
    await choose('#vg-rule-second', 'att_09');
    await typeReason('Another reason');
    await choose('#vg-rule-type', 'keep_apart');
    await submit();
    expect(errors()).toEqual([expect.stringMatching(/^rule_01 already says keep apart for /)]);

    await choose('#vg-rule-type', 'seat_together');
    await submit();
    expect(errors()).toEqual([
      expect.stringMatching(
        /^rule_01 says keep apart for .*Remove it before adding the opposite rule\.$/,
      ),
    ]);
    expect(TestBed.inject(AttendeeStore).rules()).toHaveLength(3);
    expect(closed).toBe('pending');
  });

  it('closes without a rule on Cancel', async () => {
    const cancel = [...root.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => (button.textContent ?? '').trim() === 'Cancel',
    )!;
    cancel.click();
    await settle();
    await vi.waitFor(() => expect(closed).toBeUndefined());
    expect(TestBed.inject(AttendeeStore).rules()).toHaveLength(3);
  });
});
