import { ChangeDetectionStrategy, Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideVgTestingCore } from '../../../../testing/testing-providers';
import { AttendeeStore } from '../../../core/state/attendee-store';
import { FloorPlanStore } from '../../../core/state/floor-plan-store';
import { LayoutAnalysis } from '../../../core/state/layout-analysis';
import { StudioCommands } from '../../../core/state/studio-commands';
import { ActivityTimeline } from '../activity-timeline/activity-timeline';
import { RuleIssuesPanel } from './rule-issues-panel';

@Component({
  selector: 'vg-activity-timeline',
  template: '<p class="timeline-stub">timeline</p>',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class TimelineStub {}

describe('RuleIssuesPanel', () => {
  let fixture: ComponentFixture<RuleIssuesPanel>;
  let host: HTMLElement;
  let floorPlan: FloorPlanStore;
  let roster: AttendeeStore;
  let commands: StudioCommands;
  let analysis: LayoutAnalysis;

  async function settle(): Promise<void> {
    TestBed.tick();
    await fixture.whenStable();
    TestBed.tick();
  }

  beforeEach(async () => {
    TestBed.configureTestingModule({ providers: [...provideVgTestingCore()] });
    TestBed.overrideComponent(RuleIssuesPanel, {
      remove: { imports: [ActivityTimeline] },
      add: { imports: [TimelineStub] },
    });
    floorPlan = TestBed.inject(FloorPlanStore);
    roster = TestBed.inject(AttendeeStore);
    commands = TestBed.inject(StudioCommands);
    analysis = TestBed.inject(LayoutAnalysis);
    fixture = TestBed.createComponent(RuleIssuesPanel);
    host = fixture.nativeElement as HTMLElement;
    await settle();
  });

  afterEach(() => {
    fixture.destroy();
    document.querySelectorAll('.cdk-overlay-container').forEach((el) => (el.innerHTML = ''));
  });

  const text = (element: Element | null): string =>
    (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const all = (selector: string, root: ParentNode = host): HTMLElement[] => [
    ...root.querySelectorAll<HTMLElement>(selector),
  ];
  const tabLabels = (): string[] => all('.mat-mdc-tab').map((tab) => text(tab));
  const cards = (): HTMLElement[] => all('.card');
  const card = (code: string): HTMLElement => host.querySelector(`.card[data-code="${code}"]`)!;

  async function openTab(index: number): Promise<void> {
    all('.mat-mdc-tab')[index].click();
    await settle();
  }

  describe('Rule Issues tab', () => {
    it('shows the four seed issues in rule order with their plain-language titles', () => {
      expect(tabLabels()[0]).toBe('Rule Issues (4)');
      expect(cards().map((c) => c.dataset['code'])).toEqual([
        'INSUFFICIENT_WALKWAY',
        'OVER_CAPACITY',
        'KEEP_APART_BROKEN',
        'SEAT_TOGETHER_BROKEN',
      ]);
      expect(cards().map((c) => text(c.querySelector('.title')))).toEqual([
        'Walkway too narrow',
        'Too many guests',
        'Pair seated together',
        'Pair split up',
      ]);
    });

    it('shows the code chip, the message and the suggested fix on a card', () => {
      const walkway = card('INSUFFICIENT_WALKWAY');
      expect(text(walkway.querySelector('.code'))).toBe('INSUFFICIENT_WALKWAY');
      expect(text(walkway.querySelector('.message'))).toBe(
        'Walkway too narrow: "table_5" is 0.65m from "table_4" (minimum clearance is 1.20m).',
      );
      expect(text(walkway.querySelector('.fix'))).toBe(
        'Move unpinned "table_5" at least 0.55m farther away (e.g., x >= 15.20m).',
      );
      expect(walkway.querySelector('.dot')?.getAttribute('aria-label')).toBe('Error');
    });

    it('rings both tables of the walkway issue without focusing either', () => {
      card('INSUFFICIENT_WALKWAY').querySelector<HTMLElement>('.card-main')!.click();
      expect(floorPlan.highlightedIds()).toEqual(['table_5', 'table_4']);
      expect(floorPlan.focusedTableId()).toBeNull();
    });

    it('focuses the one table that OVER_CAPACITY names', () => {
      card('OVER_CAPACITY').querySelector<HTMLElement>('.card-main')!.click();
      expect(floorPlan.highlightedIds()).toEqual(['table_1']);
      expect(floorPlan.focusedTableId()).toBe('table_1');
    });

    it('leaves attendee ids out of the highlight', () => {
      card('SEAT_TOGETHER_BROKEN').querySelector<HTMLElement>('.card-main')!.click();
      expect(floorPlan.highlightedIds()).toEqual(['table_3', 'table_4']);
      expect(floorPlan.focusedTableId()).toBeNull();
    });

    it('offers Apply fix on every seed card', () => {
      expect(all('.apply').map((b) => text(b))).toEqual([
        'Apply fix',
        'Apply fix',
        'Apply fix',
        'Apply fix',
      ]);
    });

    it('moves T5 to x 15.20 when Apply fix is pressed on the walkway card', async () => {
      card('INSUFFICIENT_WALKWAY').querySelector<HTMLElement>('.apply')!.click();
      await settle();

      expect(floorPlan.tableById().get('table_5')).toMatchObject({ x: 15.2, y: 7.8 });
      expect(analysis.issueCount()).toBe(3);
      expect(tabLabels()[0]).toBe('Rule Issues (3)');
      expect(cards()).toHaveLength(3);
    });

    it('applies the fix as the human, in the shared history', () => {
      card('INSUFFICIENT_WALKWAY').querySelector<HTMLElement>('.apply')!.click();
      expect(floorPlan.undoStack().at(-1)).toMatchObject({ actor: 'human' });
    });

    it('shows the clear state once every issue is resolved', async () => {
      for (let i = 0; i < 4; i += 1) {
        const fix = analysis.issues()[0].quickFix;
        expect(fix).toBeDefined();
        commands.applyQuickFix(fix!, 'human');
      }
      await settle();

      expect(tabLabels()[0]).toBe('Rule Issues (0)');
      expect(cards()).toHaveLength(0);
      expect(text(host.querySelector('.empty.is-clear'))).toContain(
        'Layout clear. Every walkway, seat and pairing rule checks out.',
      );
    });

    it('returns to the first tab when the issues are requested', async () => {
      await openTab(1);
      expect(host.querySelector('.suggest')).not.toBeNull();

      floorPlan.requestIssuesPanel();
      await settle();

      expect(all('.mat-mdc-tab')[0].getAttribute('aria-selected')).toBe('true');
      expect(cards()).toHaveLength(4);
    });
  });

  describe('Unassigned tab', () => {
    it('lists att_22 to att_24, with a brass ring for the VIP guest', async () => {
      expect(tabLabels()[1]).toBe('Unassigned (3)');
      await openTab(1);

      expect(all('.chip').map((c) => c.dataset['attendeeId'])).toEqual([
        'att_22',
        'att_23',
        'att_24',
      ]);
      expect(all('.chip').map((c) => c.classList.contains('is-vip'))).toEqual([true, false, false]);
      expect(text(all('.chip')[0])).toContain('Maya Lin');
    });

    it('seats a guest from the quick-assign menu and updates the counts', async () => {
      await openTab(1);
      all('.chip')[1].click();
      await settle();

      const items = all('.mat-mdc-menu-item', document.body);
      expect(items.map((item) => item.getAttribute('aria-label'))).toEqual([
        'T2 · Founders VIP, 2 open',
        'T3 · Platform Eng, 3 open',
        'T4 · Product Craft, 3 open',
        'T5 · Partner Showcase, 4 open',
        'T6 · Press & Community, 4 open',
      ]);

      items[3].click();
      await settle();

      expect(roster.byId().get('att_23')?.tableId).toBe('table_5');
      expect(tabLabels()[1]).toBe('Unassigned (2)');
      expect(all('.chip')).toHaveLength(2);
      expect(floorPlan.undoStack().at(-1)).toMatchObject({ actor: 'human' });
    });

    it('says everyone has a seat when nobody is left', async () => {
      for (const id of ['att_22', 'att_23', 'att_24']) commands.seatAttendee(id, 'table_6');
      await settle();
      await openTab(1);

      expect(tabLabels()[1]).toBe('Unassigned (0)');
      expect(text(host.querySelector('.empty'))).toBe('Everyone has a seat.');
    });
  });

  describe('Activity tab', () => {
    it('hosts the shared activity timeline as the third tab', async () => {
      expect(tabLabels()).toEqual(['Rule Issues (4)', 'Unassigned (3)', 'Activity']);
      expect(host.querySelector('.timeline-stub')).toBeNull();

      await openTab(2);

      expect(host.querySelector('.timeline-stub')).not.toBeNull();
    });
  });

  describe('Suggest seats', () => {
    beforeEach(async () => {
      await openTab(1);
    });

    const suggest = async (): Promise<void> => {
      host.querySelector<HTMLElement>('.suggest')!.click();
      await settle();
    };

    it('previews the seed plan with its rationale', async () => {
      await suggest();

      const rows = all('.preview-row');
      expect(rows.map((row) => text(row.querySelector('.who')))).toEqual([
        'Maya Lin → T2 · Founders VIP',
        'Lucas Silva → T5 · Partner Showcase',
        'Zara Ahmed → T6 · Press & Community',
      ]);
      expect(rows.map((row) => text(row.querySelector('.why')))).toEqual([
        'VIP zone seat',
        'Most open seats',
        'Most open seats',
      ]);
      // Previewing never changes the floor.
      expect(roster.unassigned()).toHaveLength(3);
      expect(floorPlan.undoStack()).toHaveLength(0);
    });

    it('re-plans when Group by dietary option is switched on', async () => {
      await suggest();
      commands.moveTable('table_5', 15.2, 7.8);
      commands.seatAttendee('att_08', 'table_6');
      commands.seatAttendee('att_09', 'table_6');
      commands.seatAttendee('att_15', 'table_3');
      await settle();

      expect(all('.preview-row .who').map((row) => text(row))).toContain(
        'Lucas Silva → T4 · Product Craft',
      );

      host.querySelector<HTMLElement>('.dietary button')!.click();
      await settle();

      const rows = all('.preview-row');
      const lucas = rows.find((row) => text(row.querySelector('.who')).startsWith('Lucas'))!;
      expect(text(lucas.querySelector('.who'))).toBe('Lucas Silva → T5 · Partner Showcase');
      expect(text(lucas.querySelector('.why'))).toBe('Dietary group (gluten-free)');
    });

    it('seats all three guests in a single undo step', async () => {
      await suggest();
      host.querySelector<HTMLElement>('.seat-all')!.click();
      await settle();

      expect(roster.unassigned()).toHaveLength(0);
      expect(floorPlan.undoStack()).toHaveLength(1);
      expect(floorPlan.undoStack()[0]).toMatchObject({ actor: 'human' });
      expect(host.querySelector('.preview')).toBeNull();
      expect(text(host.querySelector('.empty'))).toBe('Everyone has a seat.');

      commands.undo();
      expect(roster.unassigned()).toHaveLength(3);
    });

    it('closes the preview without changing anything on Dismiss', async () => {
      await suggest();
      host.querySelector<HTMLElement>('.dismiss')!.click();
      await settle();

      expect(host.querySelector('.preview')).toBeNull();
      expect(roster.unassigned()).toHaveLength(3);
      expect(floorPlan.undoStack()).toHaveLength(0);
    });
  });
});
