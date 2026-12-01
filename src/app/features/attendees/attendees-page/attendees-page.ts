import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatChipListbox, MatChipListboxChange, MatChipOption } from '@angular/material/chips';
import { MatDialog } from '@angular/material/dialog';
import { MatIcon } from '@angular/material/icon';
import { MatSlideToggle } from '@angular/material/slide-toggle';
import {
  MatCell,
  MatCellDef,
  MatColumnDef,
  MatHeaderCell,
  MatHeaderCellDef,
  MatHeaderRow,
  MatHeaderRowDef,
  MatRow,
  MatRowDef,
  MatTable,
} from '@angular/material/table';
import {
  PAIRING_RULE_TYPE_LABEL,
  fullName,
  type Attendee,
  type DietaryOption,
} from '../../../core/domain/attendee';
import { evaluatePairingRule, type PairingStatus } from '../../../core/engine/layout-rules';
import { AttendeeStore } from '../../../core/state/attendee-store';
import { CLOCK } from '../../../core/state/clock';
import { FloorPlanStore } from '../../../core/state/floor-plan-store';
import { StudioCommands } from '../../../core/state/studio-commands';
import { AttendeeForm } from '../attendee-form/attendee-form';

/** How long typing must pause before the roster is filtered. */
export const SEARCH_DEBOUNCE_MS = 150;

export type RosterFilter = 'all' | 'unassigned' | 'vip' | 'pinned' | 'rules';

export const ROSTER_FILTERS: readonly { id: RosterFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'unassigned', label: 'Unassigned' },
  { id: 'vip', label: 'VIP' },
  { id: 'pinned', label: 'Pinned' },
  { id: 'rules', label: 'Has Rules' },
];

const DIETARY_LABEL: Readonly<Record<DietaryOption, string>> = {
  none: 'None',
  vegetarian: 'Vegetarian',
  vegan: 'Vegan',
  'gluten-free': 'Gluten-free',
  halal: 'Halal',
  kosher: 'Kosher',
};

const STATUS_LABEL: Readonly<Record<PairingStatus, string>> = {
  satisfied: 'Satisfied',
  conflict: 'Conflict',
  pending: 'Pending',
};

/** `T2 · Founders VIP` → `T2`. */
const shortLabel = (label: string): string => label.split(' · ')[0];

interface RosterRow {
  attendee: Attendee;
  name: string;
  dietary: string;
  /** `T2`, or `null` while the guest has no table. */
  tableCode: string | null;
  ruleCount: number;
}

interface RuleCard {
  id: string;
  typeLabel: string;
  type: 'seat_together' | 'keep_apart';
  names: [string, string];
  reason: string;
  status: PairingStatus;
  statusLabel: string;
}

/**
 * The roster and its pairing rules. Everything an agent can do here has a human control (D21):
 * search and filters stand in for `query_attendees`, and the Add Rule dialog for
 * `define_pairing_rule`. People are never policy-blocked, so nothing here asks the access policy.
 */
@Component({
  selector: 'vg-attendees-page',
  imports: [
    AttendeeForm,
    MatButton,
    MatCell,
    MatCellDef,
    MatChipListbox,
    MatChipOption,
    MatColumnDef,
    MatHeaderCell,
    MatHeaderCellDef,
    MatHeaderRow,
    MatHeaderRowDef,
    MatIcon,
    MatRow,
    MatRowDef,
    MatSlideToggle,
    MatTable,
  ],
  templateUrl: './attendees-page.html',
  styleUrl: './attendees-page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AttendeesPage {
  private readonly roster = inject(AttendeeStore);
  private readonly floorPlan = inject(FloorPlanStore);
  private readonly commands = inject(StudioCommands);
  private readonly dialog = inject(MatDialog);
  private readonly clock = inject(CLOCK);

  protected readonly filters = ROSTER_FILTERS;
  protected readonly columns = ['name', 'company', 'dietary', 'table', 'pinned', 'rules'] as const;
  /** Rows follow the attendee, so a change updates a row in place and keeps keyboard focus on it. */
  protected readonly trackRow = (_index: number, row: RosterRow): string => row.attendee.id;

  /** What the search box shows right now. */
  protected readonly searchText = signal('');
  /** What the roster is filtered by: `searchText` after a 150 ms pause. */
  private readonly appliedSearch = signal('');
  protected readonly filter = signal<RosterFilter>('all');
  private stopDebounce: (() => void) | null = null;

  private readonly ruleCounts = computed(() => {
    const counts = new Map<string, number>();
    for (const rule of this.roster.rules()) {
      for (const id of rule.attendeeIds) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  });

  private readonly allRows = computed<readonly RosterRow[]>(() => {
    const tables = this.floorPlan.tableById();
    const counts = this.ruleCounts();
    return this.roster.attendees().map((attendee) => ({
      attendee,
      name: fullName(attendee),
      dietary: DIETARY_LABEL[attendee.dietaryOption],
      tableCode:
        attendee.tableId === null
          ? null
          : shortLabel(tables.get(attendee.tableId)?.label ?? attendee.tableId),
      ruleCount: counts.get(attendee.id) ?? 0,
    }));
  });

  private static matchesFilter(row: RosterRow, filter: RosterFilter): boolean {
    switch (filter) {
      case 'all':
        return true;
      case 'unassigned':
        return row.attendee.tableId === null;
      case 'vip':
        return row.attendee.isVip;
      case 'pinned':
        return row.attendee.pinned;
      case 'rules':
        return row.ruleCount > 0;
    }
  }

  /** How many attendees each chip would show; the chips display them. */
  protected readonly filterCounts = computed(() => {
    const rows = this.allRows();
    return Object.fromEntries(
      ROSTER_FILTERS.map(({ id }) => [
        id,
        rows.filter((row) => AttendeesPage.matchesFilter(row, id)).length,
      ]),
    ) as Record<RosterFilter, number>;
  });

  protected readonly rows = computed(() => {
    const filter = this.filter();
    const needle = this.appliedSearch().trim().toLowerCase();
    return this.allRows().filter(
      (row) =>
        AttendeesPage.matchesFilter(row, filter) &&
        (needle === '' ||
          [row.name, row.attendee.company, row.attendee.role].some((text) =>
            text.toLowerCase().includes(needle),
          )),
    );
  });

  protected readonly searchActive = computed(() => this.appliedSearch().trim() !== '');
  protected readonly unassignedCount = computed(() => this.filterCounts().unassigned);
  protected readonly totalCount = computed(() => this.allRows().length);

  protected readonly rules = computed<readonly RuleCard[]>(() => {
    const attendees = this.roster.attendees();
    const byId = this.roster.byId();
    const nameOf = (id: string): string => {
      const attendee = byId.get(id);
      return attendee ? fullName(attendee) : id;
    };
    return this.roster.rules().map((rule) => {
      const status = evaluatePairingRule(rule, attendees);
      return {
        id: rule.id,
        type: rule.type,
        typeLabel: PAIRING_RULE_TYPE_LABEL[rule.type],
        names: [nameOf(rule.attendeeIds[0]), nameOf(rule.attendeeIds[1])],
        reason: rule.reason,
        status,
        statusLabel: STATUS_LABEL[status],
      };
    });
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopDebounce?.());
  }

  /** Shows the typed text at once and filters by it after a 150 ms pause. */
  protected updateSearch(value: string): void {
    this.searchText.set(value);
    this.stopDebounce?.();
    this.stopDebounce = this.clock.every(SEARCH_DEBOUNCE_MS, () => {
      this.stopDebounce?.();
      this.stopDebounce = null;
      this.appliedSearch.set(this.searchText());
    });
  }

  protected clearSearch(): void {
    this.stopDebounce?.();
    this.stopDebounce = null;
    this.searchText.set('');
    this.appliedSearch.set('');
  }

  /** The chip list is single-select; clicking the selected chip again goes back to All. */
  protected selectFilter(event: MatChipListboxChange): void {
    const next = ROSTER_FILTERS.find((entry) => entry.id === event.value);
    this.filter.set(next ? next.id : 'all');
  }

  protected setPinned(attendee: Attendee, pinned: boolean): void {
    this.commands.setAttendeePinned(attendee.id, pinned, 'human');
  }

  /** The dialog is only needed on demand, so it loads when the button is pressed. */
  protected async addRule(): Promise<void> {
    const { PairingRuleDialog } = await import('../pairing-rule-dialog/pairing-rule-dialog');
    this.dialog.open(PairingRuleDialog, {
      width: '460px',
      maxWidth: '92vw',
      autoFocus: 'first-tabbable',
    });
  }
}
