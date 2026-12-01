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
import {
  POLICY_TIERS,
  TIER_LABEL,
  TIER_RANK,
  type PolicyTier,
} from '../../../core/domain/access-policy';
import { AccessControlStore } from '../../../core/state/access-control-store';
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
  imports: [MatButton, MatChipListbox, MatChipOption],
  templateUrl: './controls-page.html',
  styleUrl: './controls-page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ControlsPage {
  protected readonly acl = inject(AccessControlStore);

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
