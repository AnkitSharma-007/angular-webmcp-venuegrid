import { Service, computed, inject } from '@angular/core';
import {
  evaluateLayoutRules,
  occupancyMap,
  openSeats,
  summarizeIssues,
} from '../engine/layout-rules';
import type { RuleViolation } from '../domain/venue';
import { AttendeeStore } from './attendee-store';
import { FloorPlanStore } from './floor-plan-store';

/** Read-only view over both stores: the rule engine's verdict for the current layout. */
@Service()
export class LayoutAnalysis {
  private readonly floorPlan = inject(FloorPlanStore);
  private readonly roster = inject(AttendeeStore);

  readonly issues = computed(() =>
    evaluateLayoutRules({
      venue: this.floorPlan.venue(),
      fixtures: this.floorPlan.fixtures(),
      tables: this.floorPlan.tables(),
      attendees: this.roster.attendees(),
      rules: this.roster.rules(),
    }),
  );

  readonly issueCount = computed(() => this.issues().length);
  readonly errorCount = computed(() => this.issues().filter((v) => v.severity === 'error').length);
  readonly warningCount = computed(() => this.issueCount() - this.errorCount());
  readonly isClear = computed(() => this.issueCount() === 0);
  readonly summary = computed(() => summarizeIssues(this.issues()));

  /** Violations keyed by every entity id they mention (tables and attendees alike). */
  readonly issuesByEntity = computed(() => {
    const byEntity = new Map<string, RuleViolation[]>();
    for (const violation of this.issues()) {
      for (const entityId of violation.entityIds) {
        const list = byEntity.get(entityId);
        if (list) list.push(violation);
        else byEntity.set(entityId, [violation]);
      }
    }
    return byEntity;
  });

  private readonly seatCounts = computed(() =>
    occupancyMap(this.floorPlan.tables(), this.roster.attendees()),
  );

  /** Free seats at a table; 0 for an unknown table or one that is full or over capacity. */
  openSeats(tableId: string): number {
    const table = this.floorPlan.tableById().get(tableId);
    return table ? openSeats(table, this.seatCounts()) : 0;
  }
}
