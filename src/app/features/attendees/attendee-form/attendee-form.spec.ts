import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideExperimentalWebMcpForms } from '@angular/forms/signals';
import type { FakeModelContext } from '../../../../testing/fake-model-context';
import { provideVgTestingCore } from '../../../../testing/testing-providers';
import type { RegisteredToolMeta } from '../../../core/domain/tool-registry';
import { AccessControlStore } from '../../../core/state/access-control-store';
import { ActivityLog } from '../../../core/state/activity-log';
import { ActivityPulseStore } from '../../../core/state/activity-pulse-store';
import { AttendeeStore } from '../../../core/state/attendee-store';
import { WebMcpBridge } from '../../../core/webmcp/webmcp-bridge';
import {
  AttendeeForm,
  ENROLL_ATTENDEE_DESCRIPTION,
  KEEP_ONE_TAG_HINT,
  POLICY_BLOCKED_MESSAGE,
} from './attendee-form';

interface ToolText {
  content: { type: string; text: string }[];
}

const VALID = {
  firstName: 'Priya',
  lastName: 'Nair',
  company: 'Northwind Labs',
  role: 'Product Lead',
  dietaryOption: 'vegetarian',
  isVip: true,
  tags: ['Speaker', 'Sponsor'],
};

describe('AttendeeForm', () => {
  let fixture: ComponentFixture<AttendeeForm>;
  let host: HTMLElement;
  let context: FakeModelContext;
  let roster: AttendeeStore;
  let acl: AccessControlStore;
  const tools = signal<readonly RegisteredToolMeta[]>([]);

  beforeEach(async () => {
    tools.set([]);
    TestBed.configureTestingModule({
      providers: [
        ...provideVgTestingCore(),
        provideExperimentalWebMcpForms(),
        { provide: WebMcpBridge, useValue: { tools: tools.asReadonly() } },
      ],
    });
    context = globalThis.__vgFakeModelContext as FakeModelContext;
    roster = TestBed.inject(AttendeeStore);
    acl = TestBed.inject(AccessControlStore);
    fixture = TestBed.createComponent(AttendeeForm);
    host = fixture.nativeElement as HTMLElement;
    await settle();
  });

  afterEach(() => {
    vi.useRealTimers();
    fixture.destroy();
  });

  async function settle(): Promise<void> {
    TestBed.tick();
    await fixture.whenStable();
    TestBed.tick();
  }

  const text = (element: Element | null | undefined): string =>
    (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const input = (id: string): HTMLInputElement => host.querySelector<HTMLInputElement>(`#${id}`)!;
  const run = async (args: unknown): Promise<string> => {
    const result = (await context.invoke('enroll_attendee', args)) as ToolText;
    TestBed.tick();
    return result.content[0].text;
  };

  function type(id: string, value: string): void {
    const element = input(id);
    element.value = value;
    element.dispatchEvent(new Event('input'));
  }

  async function submitAsPerson(): Promise<void> {
    host.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
  }

  async function fillPerson(): Promise<void> {
    type('vg-enroll-first', 'Priya');
    type('vg-enroll-last', 'Nair');
    type('vg-enroll-company', 'Northwind Labs');
    await settle();
  }

  it('registers enroll_attendee with a schema inferred from the model', () => {
    const tool = context.tool('enroll_attendee');
    expect(tool).toBeDefined();
    expect(tool?.description).toBe(ENROLL_ATTENDEE_DESCRIPTION);

    const schema = tool?.inputSchema as {
      properties: Record<string, { type?: string; items?: { type?: string } }>;
      required?: string[];
    };
    expect(Object.keys(schema.properties)).toEqual([
      'firstName',
      'lastName',
      'company',
      'role',
      'dietaryOption',
      'isVip',
      'tags',
    ]);
    expect(schema.properties['tags'].items?.type).toBe('string');
    expect(schema.properties['isVip'].type).toBe('boolean');
    expect(schema.required).toEqual(expect.arrayContaining(['firstName', 'lastName', 'company']));
    expect(tool?.annotations).toMatchObject({ consequentialHint: false });
  });

  it('refuses a payload with no firstName, says why, and inserts nobody', async () => {
    vi.useFakeTimers();
    const { firstName: _omitted, ...withoutFirst } = VALID;

    const answer = await run(withoutFirst);

    expect(answer).toContain('firstName: First name is required.');
    expect(roster.attendees()).toHaveLength(24);
    const audit = acl.audit()[0];
    expect(audit).toMatchObject({
      toolName: 'enroll_attendee',
      source: 'signal_form',
      outcome: 'VALIDATION_ERROR',
    });
    expect(audit.summary).toContain('firstName: First name is required.');
  });

  it('enrolls a valid payload as att_25, resets the model and audits SUCCESS from the signal form', async () => {
    const answer = await run(VALID);

    expect(answer).toBe('Form submitted successfully.');
    expect(roster.attendees()).toHaveLength(25);
    expect(roster.byId().get('att_25')).toEqual({
      id: 'att_25',
      ...VALID,
      tableId: null,
      pinned: false,
    });
    expect(input('vg-enroll-first').value).toBe('');
    expect(input('vg-enroll-role').value).toBe('Attendee');
    expect(acl.audit()[0]).toMatchObject({
      toolName: 'enroll_attendee',
      source: 'signal_form',
      outcome: 'SUCCESS',
      summary: 'Enrolled Priya Nair as att_25.',
    });
    expect(TestBed.inject(ActivityLog).entries()[0]).toMatchObject({
      actor: 'agent',
      label: 'Enrolled Priya Nair',
    });
    expect(TestBed.inject(ActivityPulseStore).latestToast()?.summary).toBe(
      'Agent · enroll_attendee → Priya Nair',
    );
    expect(text(host.querySelector('.notice'))).toBe('Enrolled Priya Nair as att_25.');
  });

  it('does not show required errors on the fresh form after a successful enrollment', async () => {
    await run(VALID);
    await settle();

    expect(host.querySelectorAll('.error')).toHaveLength(0);
  });

  it('refuses a guest who is already enrolled, ignoring case and spaces', async () => {
    vi.useFakeTimers();

    const answer = await run({
      ...VALID,
      firstName: '  amara ',
      lastName: 'OKAFOR',
      company: 'lumen labs',
    });

    // The message echoes the trimmed payload and names the guest who is already on the roster.
    expect(answer).toContain('amara OKAFOR (lumen labs) is already enrolled as att_01.');
    expect(roster.attendees()).toHaveLength(24);
    expect(acl.audit()[0].summary).toMatch(/^Refused: /);
  });

  it('blocks an agent under the observe_only policy and audits POLICY_BLOCKED', async () => {
    vi.useFakeTimers();
    acl.revoke();

    const answer = await run(VALID);

    expect(answer).toContain(POLICY_BLOCKED_MESSAGE);
    expect(roster.attendees()).toHaveLength(24);
    expect(acl.audit()[0]).toMatchObject({
      source: 'signal_form',
      outcome: 'POLICY_BLOCKED',
      toolName: 'enroll_attendee',
    });
  });

  describe.each([
    ['an empty string', ''],
    ['null', null],
  ])('an agent call with %s in a required field', (_label, blank) => {
    const expectReset = (): void => {
      vi.advanceTimersByTime(0);
      TestBed.tick();
      expect(input('vg-enroll-first').value).toBe('');
      expect(input('vg-enroll-last').value).toBe('');
      expect(input('vg-enroll-company').value).toBe('');
      expect(input('vg-enroll-role').value).toBe('Attendee');
    };

    it('is policy-blocked under observe_only, audited once and reset', async () => {
      vi.useFakeTimers();
      acl.revoke();
      const auditBefore = acl.audit().length;

      const answer = await run({ ...VALID, firstName: blank, company: 'Evil' });

      expect(answer).toContain(POLICY_BLOCKED_MESSAGE);
      expect(roster.attendees()).toHaveLength(24);
      expect(acl.audit()).toHaveLength(auditBefore + 1);
      expect(acl.audit()[0]).toMatchObject({
        toolName: 'enroll_attendee',
        source: 'signal_form',
        outcome: 'POLICY_BLOCKED',
      });
      expectReset();
    });

    it('is a validation error under attendees_unlocked, audited once and reset', async () => {
      vi.useFakeTimers();
      acl.grant('attendees_unlocked', null);
      const auditBefore = acl.audit().length;

      const answer = await run({ ...VALID, firstName: blank });

      expect(answer).toMatch(/^Form submission failed:/);
      expect(answer).toContain('firstName: First name is required.');
      expect(answer.match(/First name is required/g)).toHaveLength(1);
      expect(roster.attendees()).toHaveLength(24);
      expect(acl.audit()).toHaveLength(auditBefore + 1);
      expect(acl.audit()[0]).toMatchObject({
        toolName: 'enroll_attendee',
        source: 'signal_form',
        outcome: 'VALIDATION_ERROR',
      });
      expect(acl.audit()[0].summary).toContain('firstName: First name is required.');
      expectReset();
    });
  });

  it('never blocks a person: the human submit still enrolls under observe_only, with no audit line', async () => {
    acl.revoke();
    const auditBefore = acl.audit().length;
    await fillPerson();

    await submitAsPerson();

    expect(roster.attendees()).toHaveLength(25);
    expect(roster.byId().get('att_25')).toMatchObject({ firstName: 'Priya', role: 'Attendee' });
    expect(acl.audit()).toHaveLength(auditBefore);
    expect(TestBed.inject(ActivityLog).entries()[0]).toMatchObject({ actor: 'human' });
    expect(input('vg-enroll-first').value).toBe('');
  });

  it('goes back to checking the policy for agents right after a person submitted', async () => {
    await fillPerson();
    await submitAsPerson();
    vi.useFakeTimers();
    acl.revoke();

    expect(await run({ ...VALID, firstName: 'Second' })).toContain(POLICY_BLOCKED_MESSAGE);
  });

  it('shows what a person must fix and keeps what they typed', async () => {
    type('vg-enroll-first', 'Priya');
    await settle();

    await submitAsPerson();

    expect(roster.attendees()).toHaveLength(24);
    expect([...host.querySelectorAll('.error')].map((el) => text(el))).toEqual([
      'Last name is required.',
      'Company is required.',
    ]);
    expect(input('vg-enroll-first').value).toBe('Priya');
  });

  it('rejects an injected extra key and puts the model back after the macrotask', async () => {
    vi.useFakeTimers();

    const answer = await run({ ...VALID, injected: true });

    expect(answer).toContain('Form submission failed:');
    expect(answer).toContain('injected: unknown property');
    expect(roster.attendees()).toHaveLength(24);
    expect(acl.audit()[0].outcome).toBe('VALIDATION_ERROR');
    // The agent's payload is still in the model while Angular reads the errors.
    expect(input('vg-enroll-first').value).toBe('Priya');

    vi.advanceTimersByTime(0);
    TestBed.tick();

    expect(input('vg-enroll-first').value).toBe('');
    expect(input('vg-enroll-role').value).toBe('Attendee');
  });

  it('survives a corrupt payload such as tags: "x"', async () => {
    vi.useFakeTimers();

    const answer = await run({ ...VALID, tags: 'x' });
    expect(answer).toContain('tags: Tags must be a list.');
    expect(host.querySelectorAll('mat-chip-row')).toHaveLength(0);

    vi.advanceTimersByTime(0);
    TestBed.tick();
    expect(text(host.querySelector('mat-chip-row'))).toContain('General');
  });

  it('keeps at least one tag and accepts new ones', async () => {
    const remove = host.querySelector<HTMLElement>('mat-chip-row button')!;
    remove.click();
    await settle();
    expect(host.querySelectorAll('mat-chip-row')).toHaveLength(1);
    expect(text(host.querySelector('.hint'))).toBe(KEEP_ONE_TAG_HINT);

    const tagInput = input('vg-enroll-tags');
    tagInput.value = 'Press';
    tagInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13 }));
    await settle();

    expect([...host.querySelectorAll('mat-chip-row')].map((chip) => text(chip))).toEqual([
      expect.stringContaining('General'),
      expect.stringContaining('Press'),
    ]);
    expect(text(host.querySelector('.hint'))).toBe('2/8 tags');
  });

  it('shows the inferred schema on request', async () => {
    tools.set([
      {
        name: 'enroll_attendee',
        description: ENROLL_ATTENDEE_DESCRIPTION,
        scope: 'SIGNAL_FORM',
        inputSchema: { type: 'object', properties: { firstName: { type: 'string' } } },
        outputSchema: null,
        annotations: {},
        tags: ['signalForm'],
        registeredAt: 0,
      },
    ]);
    expect(host.querySelector('.schema')).toBeNull();

    host.querySelector<HTMLElement>('.schema-toggle')!.click();
    await settle();

    expect(text(host.querySelector('.schema-name'))).toBe('enroll_attendee');
    expect(text(host.querySelector('.schema-body'))).toContain('"firstName"');
  });

  it('says why the schema is missing when the tool is not registered', async () => {
    host.querySelector<HTMLElement>('.schema-toggle')!.click();
    await settle();

    expect(text(host.querySelector('.schema-empty'))).toContain('secure context');
  });

  it('unregisters the tool when the component is destroyed', async () => {
    expect(context.names()).toContain('enroll_attendee');

    fixture.destroy();
    await Promise.resolve();

    expect(context.names()).not.toContain('enroll_attendee');
  });
});
