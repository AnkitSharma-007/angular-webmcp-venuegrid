import { Service, computed, inject } from '@angular/core';
import {
  evaluateSeatingRules,
  evaluateSpatialRules,
  occupancyMap,
  openSeats,
  summarizeIssues,
} from '../engine/layout-rules';
import { AttendeeStore } from './attendee-store';
import { FloorPlanStore } from './floor-plan-store';

/** Read-only view over both stores: the rule engine's verdict for the current layout. */
@Service()
export class LayoutAnalysis {
  private readonly floorPlan = inject(FloorPlanStore);
  private readonly roster = inject(AttendeeStore);

  // Two parts, so a seating change does not re-run the geometry. Spatial issues come first, as in
  // `evaluateLayoutRules`.
  private readonly spatialIssues = computed(() =>
    evaluateSpatialRules({
      venue: this.floorPlan.venue(),
      fixtures: this.floorPlan.fixtures(),
      tables: this.floorPlan.tables(),
    }),
  );
  private readonly seatingIssues = computed(() =>
    evaluateSeatingRules({
      tables: this.floorPlan.tables(),
      attendees: this.roster.attendees(),
      rules: this.roster.rules(),
    }),
  );

  readonly issues = computed(() => [...this.spatialIssues(), ...this.seatingIssues()]);

  readonly issueCount = computed(() => this.issues().length);
  readonly errorCount = computed(() => this.issues().filter((v) => v.severity === 'error').length);
  readonly isClear = computed(() => this.issueCount() === 0);
  readonly summary = computed(() => summarizeIssues(this.issues()));

  private readonly seatCounts = computed(() =>
    occupancyMap(this.floorPlan.tables(), this.roster.attendees()),
  );

  /** Free seats at a table; 0 for an unknown table or one that is full or over capacity. */
  openSeats(tableId: string): number {
    const table = this.floorPlan.tableById().get(tableId);
    return table ? openSeats(table, this.seatCounts()) : 0;
  }
}
