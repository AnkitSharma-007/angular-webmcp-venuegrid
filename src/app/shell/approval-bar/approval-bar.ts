import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import type { ApprovalRequest } from '../../core/domain/access-policy';
import { APPROVAL_NOTE_MAX, AccessControlStore } from '../../core/state/access-control-store';
import { CLOCK } from '../../core/state/clock';

/** Buttons stay disabled this long after a request appears, so a stray double click cannot approve it. */
export const APPROVAL_GUARD_MS = 400;

/**
 * The organizer's sign-off bar. It shows the oldest waiting approval request (what the agent wants
 * to do, why, and what it will change) and lets the organizer approve it or decline with a reason.
 * The row collapses to nothing while the queue is empty.
 */
@Component({
  selector: 'vg-approval-bar',
  templateUrl: './approval-bar.html',
  styleUrl: './approval-bar.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.is-open]': 'isOpen()' },
})
export class ApprovalBar {
  private readonly acl = inject(AccessControlStore);
  private readonly clock = inject(CLOCK);
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private readonly bar = viewChild<ElementRef<HTMLElement>>('bar');

  protected readonly maxNote = APPROVAL_NOTE_MAX;
  protected readonly pendingCount = computed(() => this.acl.approvals().length);
  protected readonly isOpen = computed(() => this.acl.currentApproval() !== null);

  /** The request on screen. It stays put while the row collapses, so the content does not vanish first. */
  protected readonly request = linkedSignal<ApprovalRequest | null, ApprovalRequest | null>({
    source: () => this.acl.currentApproval(),
    computation: (current, previous) => current ?? previous?.value ?? null,
  });

  /** The decline reason, cleared whenever another request comes to the front. */
  protected readonly note = linkedSignal({
    source: () => this.acl.currentApproval()?.id ?? null,
    computation: () => '',
  });

  /** False for the first 400 ms of every request. */
  private readonly armed = signal(false);
  protected readonly canDecide = computed(() => this.isOpen() && this.armed());

  constructor() {
    effect((onCleanup) => {
      const id = this.acl.currentApproval()?.id;
      untracked(() => this.armed.set(false));
      if (id === undefined) return;

      const stop = this.clock.every(APPROVAL_GUARD_MS, () => {
        stop();
        this.armed.set(true);
      });
      onCleanup(stop);
      afterNextRender(() => this.focusBarUnlessTyping(), { injector: this.injector });
    });
  }

  protected approve(request: ApprovalRequest): void {
    if (!this.canDecide()) return;
    this.acl.approve(request.id);
  }

  protected decline(request: ApprovalRequest): void {
    if (!this.canDecide()) return;
    this.acl.decline(request.id, this.note().trim());
  }

  /** Moves focus to the bar so keyboard and screen reader users notice it, unless they are typing. */
  private focusBarUnlessTyping(): void {
    const active = this.document.activeElement;
    const typing =
      active instanceof HTMLElement &&
      (active.matches('input, textarea, select') || active.isContentEditable);
    if (!typing) this.bar()?.nativeElement.focus();
  }
}
