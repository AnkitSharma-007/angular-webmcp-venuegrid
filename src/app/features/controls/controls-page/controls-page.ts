import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  linkedSignal,
  signal,
  viewChildren,
} from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatChipListbox, MatChipListboxChange, MatChipOption } from '@angular/material/chips';
import { MatIcon } from '@angular/material/icon';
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
  POLICY_TIERS,
  TIER_LABEL,
  TIER_RANK,
  type AuditOutcome,
  type InvocationSource,
  type PolicyTier,
  type ToolAuditRecord,
} from '../../../core/domain/access-policy';
import { AccessControlStore } from '../../../core/state/access-control-store';
import { CLOCK } from '../../../core/state/clock';
import { TOOL_CATALOG } from '../../../core/webmcp/tool-catalog';

export type PolicyDurationId = '5m' | '15m' | '30m' | 'none';

export const POLICY_DURATIONS: readonly {
  id: PolicyDurationId;
  label: string;
  ms: number | null;
}[] = [
  { id: '5m', label: '5m', ms: 5 * 60_000 },
  { id: '15m', label: '15m', ms: 15 * 60_000 },
  { id: '30m', label: '30m', ms: 30 * 60_000 },
  { id: 'none', label: 'No Expiry', ms: null },
];

const TIER_BLURB: Readonly<Record<PolicyTier, string>> = {
  observe_only: 'Agents can look at the venue but never change it.',
  attendees_unlocked: 'Agents can also seat guests, enroll them and write pairing rules.',
  floor_and_attendees: 'Agents can also move, add and edit tables.',
  full_supervised: 'Agents can also reset the layout, always with your approval.',
};

export const AUDIT_OUTCOMES: readonly { id: AuditOutcome; label: string }[] = [
  { id: 'SUCCESS', label: 'Success' },
  { id: 'VALIDATION_ERROR', label: 'Validation error' },
  { id: 'POLICY_BLOCKED', label: 'Policy blocked' },
  { id: 'PENDING_APPROVAL', label: 'Pending approval' },
  { id: 'DECLINED_BY_USER', label: 'Declined' },
  { id: 'CANCELLED', label: 'Cancelled' },
  { id: 'RUNTIME_ERROR', label: 'Runtime error' },
];

const OUTCOME_LABEL = Object.fromEntries(AUDIT_OUTCOMES.map((o) => [o.id, o.label])) as Record<
  AuditOutcome,
  string
>;

const SOURCE_LABEL: Readonly<Record<InvocationSource, string>> = {
  external_agent: 'External agent',
  dev_simulator: 'Simulator',
  signal_form: 'Signal Form',
};

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** `14:42:07` in local time. */
export function auditTime(epochMs: number): string {
  const d = new Date(epochMs);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/** Objects as indented JSON, text as it is, nothing as an empty string. */
export function prettyValue(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2) ?? '';
  } catch {
    return String(value);
  }
}

interface AuditRow {
  record: ToolAuditRecord;
  time: string;
  sourceLabel: string;
  outcomeLabel: string;
  args: string;
  result: string;
}

interface Capability {
  name: string;
  /** What still needs the organizer, when the tool is allowed but asks first. */
  note: string | null;
}

interface TierCard {
  tier: PolicyTier;
  label: string;
  blurb: string;
  capabilities: readonly Capability[];
}

/** The tools a tier allows, in plain words. Everything comes from the catalog, never a second list. */
function capabilitiesOf(tier: PolicyTier): Capability[] {
  return TOOL_CATALOG.filter((tool) => TIER_RANK[tool.minTier] <= TIER_RANK[tier]).map((tool) => ({
    name: tool.label,
    note:
      tool.approval === 'always'
        ? 'asks you first'
        : tool.approval === 'conditional'
          ? 'removal asks you first'
          : null,
  }));
}

/**
 * Access Controls: the organizer decides what an agent may do and for how long. Every control here
 * is immediate and human-only; nothing an agent can call can change the policy.
 */
@Component({
  selector: 'vg-controls-page',
  imports: [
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
    MatTable,
  ],
  templateUrl: './controls-page.html',
  styleUrl: './controls-page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ControlsPage {
  protected readonly acl = inject(AccessControlStore);
  private readonly clock = inject(CLOCK);

  protected readonly cards: readonly TierCard[] = POLICY_TIERS.map((tier) => ({
    tier,
    label: TIER_LABEL[tier],
    blurb: TIER_BLURB[tier],
    capabilities: capabilitiesOf(tier),
  }));
  protected readonly durations = POLICY_DURATIONS;

  /** Starts as the tier in the current grant and follows it when the grant changes elsewhere. */
  protected readonly selectedTier = linkedSignal<PolicyTier>(() => this.acl.policy().tier);
  protected readonly selectedDuration = signal<PolicyDurationId>('15m');

  private readonly cardElements = viewChildren<ElementRef<HTMLElement>>('tierCard');

  protected readonly statusKind = computed<'active' | 'revoked' | 'expired'>(() =>
    this.acl.policy().revoked ? 'revoked' : this.acl.isActive() ? 'active' : 'expired',
  );
  protected readonly statusText = computed(() => {
    switch (this.statusKind()) {
      case 'revoked':
        return 'Agent access revoked';
      case 'expired':
        return 'Policy expired';
      case 'active':
        return `${TIER_LABEL[this.acl.policy().tier]} is active`;
    }
  });

  // Telemetry and audit history ----------------------------------------------------------------

  protected readonly tiles = computed(() => {
    const t = this.acl.telemetry();
    return [
      { id: 'total', label: 'Total Calls', value: t.total },
      { id: 'policy', label: 'Blocked by Policy', value: t.policyBlocked },
      { id: 'zod', label: 'Blocked by Zod Validation', value: t.validationBlocked },
      { id: 'approved', label: 'Approved by Organizer', value: t.approved },
      { id: 'declined', label: 'Declined by Organizer', value: t.declined },
    ];
  });

  protected readonly outcomes = AUDIT_OUTCOMES;
  protected readonly auditColumns = [
    'time',
    'tool',
    'source',
    'outcome',
    'duration',
    'summary',
    'expand',
  ] as const;
  protected readonly detailColumns = ['detail'] as const;

  protected readonly auditSearch = signal('');
  protected readonly outcomeFilter = signal<readonly AuditOutcome[]>([]);
  protected readonly expandedId = signal<string | null>(null);

  private readonly allAuditRows = computed<readonly AuditRow[]>(() =>
    this.acl.audit().map((record) => ({
      record,
      time: auditTime(record.timestamp),
      sourceLabel: SOURCE_LABEL[record.source],
      outcomeLabel: OUTCOME_LABEL[record.outcome],
      args: prettyValue(record.args),
      result: prettyValue(record.resultPreview),
    })),
  );

  protected readonly auditRows = computed(() => {
    const needle = this.auditSearch().trim().toLowerCase();
    const outcomes = this.outcomeFilter();
    return this.allAuditRows().filter(
      ({ record }) =>
        (outcomes.length === 0 || outcomes.includes(record.outcome)) &&
        (needle === '' ||
          record.toolName.toLowerCase().includes(needle) ||
          record.summary.toLowerCase().includes(needle)),
    );
  });

  protected readonly auditFiltered = computed(
    () => this.auditSearch().trim() !== '' || this.outcomeFilter().length > 0,
  );

  /** Rows follow the record, so a new line does not rebuild (or collapse) the rows already shown. */
  protected readonly trackAudit = (_index: number, row: AuditRow): string => row.record.id;

  protected searchAudit(value: string): void {
    this.auditSearch.set(value);
  }

  protected selectOutcomes(event: MatChipListboxChange): void {
    const picked: unknown = event.value;
    this.outcomeFilter.set(
      Array.isArray(picked)
        ? AUDIT_OUTCOMES.filter((o) => picked.includes(o.id)).map((o) => o.id)
        : [],
    );
  }

  protected clearAuditFilters(): void {
    this.auditSearch.set('');
    this.outcomeFilter.set([]);
  }

  protected toggleAuditRow(row: AuditRow): void {
    this.expandedId.update((open) => (open === row.record.id ? null : row.record.id));
  }

  /** The whole log, whatever the filters show, because an export is evidence. */
  protected async exportAudit(): Promise<void> {
    const { downloadAuditJson } = await import('../audit-export');
    downloadAuditJson(this.acl.exportAuditJson(), this.clock.now());
  }

  // Policy --------------------------------------------------------------------------------------

  protected selectTier(tier: PolicyTier): void {
    this.selectedTier.set(tier);
  }

  /** Arrow keys move between the cards like a radio group; the card that gets focus is selected. */
  protected stepTier(event: KeyboardEvent, index: number): void {
    const last = this.cards.length - 1;
    let target: number;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        target = index === last ? 0 : index + 1;
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        target = index === 0 ? last : index - 1;
        break;
      case 'Home':
        target = 0;
        break;
      case 'End':
        target = last;
        break;
      case ' ':
      case 'Enter':
        event.preventDefault();
        this.selectTier(this.cards[index].tier);
        return;
      default:
        return;
    }
    event.preventDefault();
    this.selectTier(this.cards[target].tier);
    this.cardElements()[target]?.nativeElement.focus();
  }

  /** A single-select chip list reports `undefined` when the chosen chip is clicked again; keep it. */
  protected selectDuration(event: MatChipListboxChange): void {
    const next = POLICY_DURATIONS.find((entry) => entry.id === event.value);
    if (next) this.selectedDuration.set(next.id);
  }

  protected activatePolicy(): void {
    const duration = POLICY_DURATIONS.find((entry) => entry.id === this.selectedDuration());
    this.acl.grant(this.selectedTier(), duration?.ms ?? null);
  }

  /** Instant on purpose: stopping an agent must never wait behind a confirmation. */
  protected revokeAccess(): void {
    this.acl.revoke();
  }
}
