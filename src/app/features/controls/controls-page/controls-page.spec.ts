import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FakeClock } from '../../../../testing/fake-clock';
import { TEST_NOW, provideVgTestingCore } from '../../../../testing/testing-providers';
import type { AuditOutcome, ToolAuditRecord } from '../../../core/domain/access-policy';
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
    all('button').find((el) => text(el).includes(label)) as HTMLButtonElement;
  const durationChip = (label: string): HTMLElement =>
    all('.duration mat-chip-option').find((chip) => text(chip) === label)!;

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
    expect(all('.duration mat-chip-option').map((chip) => text(chip))).toEqual([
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
  describe('telemetry and audit history', () => {
    type Seed = Pick<ToolAuditRecord, 'toolName' | 'outcome' | 'summary'> &
      Partial<Pick<ToolAuditRecord, 'approval' | 'args' | 'resultPreview' | 'source'>>;

    const SEEDS: readonly Seed[] = [
      { toolName: 'inspect_venue_state', outcome: 'SUCCESS', summary: 'Read the floor.' },
      {
        toolName: 'seat_attendee',
        outcome: 'VALIDATION_ERROR',
        summary: 'Rejected: x: expected number, received string.',
        args: { x: 'twelve' },
      },
      {
        toolName: 'reposition_table',
        outcome: 'POLICY_BLOCKED',
        summary: '"reposition_table" requires the Floor & Attendees session policy.',
      },
      {
        toolName: 'propose_auto_seating',
        outcome: 'SUCCESS',
        summary: 'Seated 3 guests.',
        approval: 'approved',
        args: { groupByDietary: true },
        resultPreview: '{"success":true}',
      },
      {
        toolName: 'reset_venue_layout',
        outcome: 'DECLINED_BY_USER',
        summary: 'Organizer declined: "not now".',
        approval: 'declined',
      },
      {
        toolName: 'enroll_attendee',
        outcome: 'VALIDATION_ERROR',
        summary: 'Rejected: injected: unknown property.',
        source: 'signal_form',
      },
    ];

    async function seed(): Promise<void> {
      for (const entry of SEEDS) {
        acl.recordAudit({ source: 'external_agent', ...entry });
        clock.advance(1_000);
      }
      await settle();
    }

    const rows = (): HTMLElement[] => all('tr.audit-row');
    const tools = (): string[] => rows().map((row) => text(row.querySelector('td:nth-child(2)')));
    const tile = (id: string): string => text(host.querySelector(`[data-tile="${id}"] dd`));
    const outcomeChip = (label: string): HTMLElement =>
      all('.audit-outcomes mat-chip-option').find((chip) => text(chip) === label)!;

    async function pickOutcome(label: string): Promise<void> {
      outcomeChip(label)
        .querySelector<HTMLElement>('.mdc-evolution-chip__action--primary')!
        .click();
      await settle();
    }

    async function searchAudit(value: string): Promise<void> {
      const box = host.querySelector<HTMLInputElement>('.audit-search input')!;
      box.value = value;
      box.dispatchEvent(new Event('input'));
      await settle();
    }

    it('starts with zeros and an empty-state message', () => {
      expect(
        all('.tile').map(
          (el) => `${text(el.querySelector('dt'))}: ${text(el.querySelector('dd'))}`,
        ),
      ).toEqual([
        'Total Calls: 0',
        'Blocked by Policy: 0',
        'Blocked by Zod Validation: 0',
        'Approved by Organizer: 0',
        'Declined by Organizer: 0',
      ]);
      expect(rows()).toHaveLength(0);
      expect(text(host.querySelector('.audit .empty p'))).toBe(
        'No tool calls yet. Try the Simulator in the WebMCP Inspector.',
      );
      expect(button('Export Audit JSON').disabled).toBe(true);
    });

    it('counts the telemetry from the audit records', async () => {
      await seed();

      expect(tile('total')).toBe('6');
      expect(tile('policy')).toBe('1');
      expect(tile('zod')).toBe('2');
      expect(tile('approved')).toBe('1');
      expect(tile('declined')).toBe('1');
      expect(host.querySelector('[data-tile="total"] dd')?.classList).toContain('vg-mono');
    });

    it('lists the newest call first, with its time, source, outcome and duration', async () => {
      await seed();

      expect(tools()[0]).toBe('enroll_attendee');
      expect(tools().at(-1)).toBe('inspect_venue_state');
      const newest = rows()[0];
      expect(text(newest.querySelector('td:nth-child(3)'))).toBe('Signal Form');
      expect(text(newest.querySelector('.outcome'))).toBe('Validation error');
      expect(text(newest.querySelector('td:nth-child(5)'))).toBe('0 ms');
      expect(text(newest.querySelector('td:nth-child(1)'))).toMatch(/^\d{2}:\d{2}:\d{2}$/);
    });

    it('filters by VALIDATION_ERROR', async () => {
      await seed();

      await pickOutcome('Validation error');

      expect(tools()).toEqual(['enroll_attendee', 'seat_attendee']);
      expect(
        rows().every(
          (row) =>
            row.querySelector('.outcome')?.getAttribute('data-outcome') ===
            ('VALIDATION_ERROR' satisfies AuditOutcome),
        ),
      ).toBe(true);
    });

    it('combines several outcomes, and shows everything again when none is chosen', async () => {
      await seed();

      await pickOutcome('Validation error');
      await pickOutcome('Policy blocked');
      expect(tools()).toEqual(['enroll_attendee', 'reposition_table', 'seat_attendee']);

      await pickOutcome('Validation error');
      await pickOutcome('Policy blocked');
      expect(rows()).toHaveLength(6);
    });

    it('searches the tool name and the summary', async () => {
      await seed();

      await searchAudit('SEAT');
      expect(tools()).toEqual(['propose_auto_seating', 'seat_attendee']);

      await searchAudit('not now');
      expect(tools()).toEqual(['reset_venue_layout']);
    });

    it('explains an empty filter result and clears the filters', async () => {
      await seed();
      await pickOutcome('Success');
      await searchAudit('zzz');

      expect(rows()).toHaveLength(0);
      expect(text(host.querySelector('.audit .empty p'))).toBe(
        'No tool calls match these filters.',
      );

      button('Clear filters').click();
      await settle();
      expect(rows()).toHaveLength(6);
      expect(host.querySelector<HTMLInputElement>('.audit-search input')!.value).toBe('');
    });

    it('expands a row to show pretty JSON for the arguments and the result preview', async () => {
      await seed();
      const row = rows().find((el) => text(el).includes('propose_auto_seating'))!;
      const toggle = row.querySelector<HTMLButtonElement>('.expand')!;
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(host.querySelector('.detail')).toBeNull();

      toggle.click();
      await settle();

      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      const [args, result] = all('.detail .json');
      expect(args.textContent).toBe('{\n  "groupByDietary": true\n}');
      expect(result.textContent).toBe('{"success":true}');

      toggle.click();
      await settle();
      expect(host.querySelector('.detail')).toBeNull();
    });

    it('says when a call has no recorded result, and keeps one row open at a time', async () => {
      await seed();
      rows()[0].click();
      await settle();
      expect(text(all('.detail .json')[1])).toBe('No result was recorded.');

      rows()[1].click();
      await settle();
      expect(all('.detail')).toHaveLength(1);
    });

    describe('export', () => {
      const created: Blob[] = [];
      const clicked: HTMLAnchorElement[] = [];
      let revoke: ReturnType<typeof vi.fn>;
      let originalCreate: typeof URL.createObjectURL | undefined;
      let originalRevoke: typeof URL.revokeObjectURL | undefined;

      beforeEach(() => {
        created.length = 0;
        clicked.length = 0;
        originalCreate = URL.createObjectURL;
        originalRevoke = URL.revokeObjectURL;
        revoke = vi.fn();
        URL.createObjectURL = (blob: Blob | MediaSource): string => {
          created.push(blob as Blob);
          return 'blob:venuegrid-test';
        };
        URL.revokeObjectURL = revoke as unknown as typeof URL.revokeObjectURL;
        // jsdom cannot navigate, so a click on the download link is recorded instead.
        vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
          this: HTMLAnchorElement,
        ) {
          clicked.push(this);
        });
      });

      afterEach(() => {
        vi.restoreAllMocks();
        URL.createObjectURL = originalCreate as typeof URL.createObjectURL;
        URL.revokeObjectURL = originalRevoke as typeof URL.revokeObjectURL;
      });

      const readText = (blob: Blob): Promise<string> =>
        new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = (): void => resolve(String(reader.result));
          reader.onerror = (): void => reject(reader.error);
          reader.readAsText(blob);
        });

      it('saves the whole log as venuegrid-audit-{yyyyMMdd-HHmmss}.json and releases the URL', async () => {
        await seed();
        await pickOutcome('Success'); // a filter does not narrow the export

        button('Export Audit JSON').click();
        await vi.waitFor(() => expect(clicked).toHaveLength(1));

        const d = new Date(clock.now());
        const p = (n: number): string => String(n).padStart(2, '0');
        expect(clicked[0].download).toBe(
          `venuegrid-audit-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.json`,
        );
        expect(clicked[0].href).toBe('blob:venuegrid-test');
        expect(created).toHaveLength(1);
        expect(created[0].type).toBe('application/json');

        const exported = JSON.parse(await readText(created[0])) as ToolAuditRecord[];
        expect(exported).toEqual(acl.audit());
        expect(exported).toHaveLength(6);
        expect(exported[0].toolName).toBe('enroll_attendee');

        await vi.waitFor(() => expect(revoke).toHaveBeenCalledWith('blob:venuegrid-test'));
        expect(document.querySelector('a[download]')).toBeNull();
      });
    });
  });
});
