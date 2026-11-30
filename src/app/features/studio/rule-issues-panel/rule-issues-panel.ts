import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { MatMenu, MatMenuContent, MatMenuItem, MatMenuTrigger } from '@angular/material/menu';
import { MatSlideToggle } from '@angular/material/slide-toggle';
import { MatTab, MatTabGroup } from '@angular/material/tabs';
import { fullName, type Attendee } from '../../../core/domain/attendee';
import type { QuickFix, RuleViolation } from '../../../core/domain/venue';
import { planAutoSeating } from '../../../core/engine/auto-seating';
import { ISSUE_TITLES } from '../../../core/engine/layout-rules';
import { AttendeeStore } from '../../../core/state/attendee-store';
import { FloorPlanStore } from '../../../core/state/floor-plan-store';
import { LayoutAnalysis } from '../../../core/state/layout-analysis';
import { StudioCommands } from '../../../core/state/studio-commands';
import { ActivityTimeline } from '../activity-timeline/activity-timeline';

interface IssueCard {
  id: string;
  code: RuleViolation['code'];
  severity: RuleViolation['severity'];
  title: string;
  message: string;
  suggestedFix: string;
  quickFix: QuickFix | undefined;
  /** Ids of the tables the issue names (attendee ids are left out). */
  tableIds: string[];
}

interface SeatOption {
  id: string;
  label: string;
  open: number;
}

interface PreviewRow {
  attendeeId: string;
  name: string;
  tableLabel: string;
  rationale: string;
}

/**
 * The studio's side panel: rule issues with one-click fixes, the guests who still need a seat with a
 * quick-assign menu and a seating preview. Everything here is a human control (D21); each change goes
 * through `StudioCommands` as `human`, so it never meets the policy check or the approval gate.
 */
@Component({
  selector: 'vg-rule-issues-panel',
  imports: [
    ActivityTimeline,
    MatButton,
    MatIcon,
    MatMenu,
    MatMenuContent,
    MatMenuItem,
    MatMenuTrigger,
    MatSlideToggle,
    MatTab,
    MatTabGroup,
  ],
  templateUrl: './rule-issues-panel.html',
  styleUrl: './rule-issues-panel.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RuleIssuesPanel {
  private readonly floorPlan = inject(FloorPlanStore);
  private readonly roster = inject(AttendeeStore);
  private readonly analysis = inject(LayoutAnalysis);
  private readonly commands = inject(StudioCommands);

  protected readonly selectedTab = signal(0);
  protected readonly previewOpen = signal(false);
  protected readonly groupByDietary = signal(false);

  protected readonly cards = computed<IssueCard[]>(() => {
    const tableById = this.floorPlan.tableById();
    return this.analysis.issues().map((violation) => ({
      id: violation.id,
      code: violation.code,
      severity: violation.severity,
      title: ISSUE_TITLES[violation.code],
      message: violation.message,
      suggestedFix: violation.suggestedFix,
      quickFix: violation.quickFix,
      tableIds: violation.entityIds.filter((entityId) => tableById.has(entityId)),
    }));
  });

  protected readonly unassigned = this.roster.unassigned;
  protected readonly issuesLabel = computed(() => `Rule Issues (${this.cards().length})`);
  protected readonly unassignedLabel = computed(() => `Unassigned (${this.unassigned().length})`);

  /** Unpinned tables with a free seat, in floor order: where the quick-assign menu can seat someone. */
  protected readonly seatOptions = computed<SeatOption[]>(() =>
    this.floorPlan
      .tables()
      .filter((table) => !table.pinned)
      .map((table) => ({
        id: table.id,
        label: table.label,
        open: this.analysis.openSeats(table.id),
      }))
      .filter((option) => option.open > 0),
  );

  /** The plan behind the preview. It follows the floor live, so the list never goes stale. */
  protected readonly plan = computed(() =>
    this.previewOpen() && this.unassigned().length > 0
      ? planAutoSeating(
          {
            tables: this.floorPlan.tables(),
            attendees: this.roster.attendees(),
            rules: this.roster.rules(),
          },
          { groupByDietary: this.groupByDietary() },
        )
      : null,
  );

  protected readonly previewRows = computed<PreviewRow[]>(() => {
    const plan = this.plan();
    if (!plan) return [];
    const byId = this.roster.byId();
    const tableById = this.floorPlan.tableById();
    return plan.assignments.map((assignment) => ({
      attendeeId: assignment.attendeeId,
      name: fullName(byId.get(assignment.attendeeId) as Attendee),
      tableLabel: tableById.get(assignment.tableId)?.label ?? assignment.tableId,
      rationale: assignment.rationale,
    }));
  });

  protected readonly unplaceableRows = computed(() => {
    const byId = this.roster.byId();
    return (this.plan()?.unplaceable ?? []).map((entry) => ({
      attendeeId: entry.attendeeId,
      name: fullName(byId.get(entry.attendeeId) as Attendee),
      reason: entry.reason,
    }));
  });

  constructor() {
    // Every request for the issues (for example the HUD pill) brings the first tab back.
    effect(() => {
      this.floorPlan.issuesPanelRequested();
      this.selectedTab.set(0);
    });
  }

  protected fullNameOf(attendee: Attendee): string {
    return fullName(attendee);
  }

  /** Rings the tables an issue names; a single table is focused as well so it can be edited. */
  protected selectIssue(card: IssueCard): void {
    this.floorPlan.highlight(card.tableIds);
    if (card.tableIds.length === 1) this.floorPlan.focus(card.tableIds[0]);
  }

  protected applyFix(card: IssueCard): void {
    if (!card.quickFix) return;
    const result = this.commands.applyQuickFix(card.quickFix, 'human');
    if (result.ok) this.floorPlan.highlight([card.quickFix.tableId]);
  }

  protected seatAt(attendee: Attendee, tableId: string): void {
    const result = this.commands.seatAttendee(attendee.id, tableId, 'human');
    if (result.ok) this.floorPlan.highlight([tableId]);
  }

  protected suggestSeats(): void {
    this.previewOpen.set(true);
  }

  protected setGroupByDietary(checked: boolean): void {
    this.groupByDietary.set(checked);
  }

  protected seatAll(): void {
    const plan = this.plan();
    if (!plan || plan.assignments.length === 0) return;
    const result = this.commands.applySeatingPlan(plan.assignments, 'human');
    if (result.ok) {
      this.floorPlan.highlight([...new Set(plan.assignments.map((a) => a.tableId))]);
    }
    this.previewOpen.set(false);
  }

  protected dismissPreview(): void {
    this.previewOpen.set(false);
  }
}
