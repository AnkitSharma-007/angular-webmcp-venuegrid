import {
  DestroyRef,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { Router } from '@angular/router';
import { TIER_LABEL, type ToolAuditRecord } from '../../core/domain/access-policy';
import { AccessControlStore } from '../../core/state/access-control-store';
import { ActivityPulseStore, TOAST_VISIBLE_MS } from '../../core/state/activity-pulse-store';
import { CLOCK } from '../../core/state/clock';
import { TOOL_CATALOG } from '../../core/webmcp/tool-catalog';

interface BlockedNotice {
  /** Epoch ms of the audit line, used to decide whether it is newer than the activity toast. */
  at: number;
  text: string;
}

interface ToastMessage {
  kind: 'activity' | 'blocked';
  text: string;
}

/**
 * A calm, short-lived pill that says what an agent just did (or that it was blocked). It never moves
 * the canvas; the studio page decides where it sits. The same text is repeated in a visually hidden
 * live region, which stays in the page, so screen readers hear every message (D22).
 */
@Component({
  selector: 'vg-agent-toast',
  templateUrl: './agent-toast.html',
  styleUrl: './agent-toast.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AgentToast {
  private readonly pulses = inject(ActivityPulseStore);
  private readonly acl = inject(AccessControlStore);
  private readonly router = inject(Router);
  private readonly clock = inject(CLOCK);

  private readonly blockedNotice = signal<BlockedNotice | null>(null);
  private stopDismissTimer: (() => void) | null = null;
  /** The audit line already handled, so old history and later edits of other lines are ignored. */
  private handledAuditKey: string | null = auditKey(this.acl.audit()[0]);

  protected readonly message = computed<ToastMessage | null>(() => {
    const blocked = this.blockedNotice();
    const activity = this.pulses.latestToast();
    if (blocked && (!activity || blocked.at >= activity.at)) {
      return { kind: 'blocked', text: blocked.text };
    }
    return activity ? { kind: 'activity', text: activity.summary } : null;
  });

  /** What the hidden live region says: the current message, or nothing between messages. */
  protected readonly announcement = computed(() => this.message()?.text ?? '');

  constructor() {
    effect(() => {
      const latest = this.acl.audit()[0];
      untracked(() => this.noticeBlockedCall(latest));
    });
    inject(DestroyRef).onDestroy(() => this.stopDismissTimer?.());
  }

  protected openAccessControls(): void {
    this.dismissBlockedNotice();
    void this.router.navigateByUrl('/controls');
  }

  /** Shows the policy-blocked variant for a fresh `POLICY_BLOCKED` call made by an outside agent. */
  private noticeBlockedCall(record: ToolAuditRecord | undefined): void {
    const key = auditKey(record);
    if (record === undefined || key === this.handledAuditKey) return;
    this.handledAuditKey = key;
    if (record.outcome !== 'POLICY_BLOCKED' || record.source !== 'external_agent') return;

    const tool = TOOL_CATALOG.find((entry) => entry.name === record.toolName);
    if (!tool) return;
    this.blockedNotice.set({
      at: record.timestamp,
      text: `Agent was blocked: ${tool.name} needs ${TIER_LABEL[tool.minTier]}.`,
    });
    this.stopDismissTimer?.();
    const stop = this.clock.every(TOAST_VISIBLE_MS, () => this.dismissBlockedNotice());
    this.stopDismissTimer = stop;
  }

  private dismissBlockedNotice(): void {
    this.stopDismissTimer?.();
    this.stopDismissTimer = null;
    this.blockedNotice.set(null);
  }
}

/** A line changes outcome in place (pending to blocked), so the key covers both id and outcome. */
function auditKey(record: ToolAuditRecord | undefined): string | null {
  return record ? `${record.id}:${record.outcome}` : null;
}
