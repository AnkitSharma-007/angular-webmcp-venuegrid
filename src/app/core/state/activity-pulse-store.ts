import { DestroyRef, Service, inject, signal } from '@angular/core';
import type { CanvasActivityPulse } from '../domain/tool-registry';
import { CLOCK, ID_FACTORY } from './clock';

export const PULSE_VISIBLE_MS = 1_800;
export const TOAST_VISIBLE_MS = 4_000;

export interface PulseToast {
  id: string;
  toolName: string;
  summary: string;
  /** Epoch milliseconds. */
  at: number;
}

export interface PulseRequest {
  toolName: string;
  /** Tables to halo. An empty list shows the toast only. */
  tableIds: readonly string[];
  /** Shown in the toast; defaults to the tool name. */
  summary?: string;
  /** Waits this long before the halo appears (the 250 ms stagger when a plan is applied). */
  delayMs?: number;
}

/**
 * Short-lived markers for agent activity: a halo per table for 1.8 s and a toast for 4 s. Purely
 * visual and never persisted. Each pulse and toast runs its own timers, so overlapping ones on the
 * same table do not interfere.
 */
@Service()
export class ActivityPulseStore {
  private readonly clock = inject(CLOCK);
  private readonly ids = inject(ID_FACTORY);
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly pulsesState = signal<readonly CanvasActivityPulse[]>([]);
  private readonly toastState = signal<PulseToast | null>(null);

  readonly pulses = this.pulsesState.asReadonly();
  readonly latestToast = this.toastState.asReadonly();

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      for (const timer of this.timers) clearTimeout(timer);
      this.timers.clear();
    });
  }

  emit(request: PulseRequest): void {
    const now = this.clock.now();
    const delayMs = Math.max(0, request.delayMs ?? 0);

    const toast: PulseToast = {
      id: this.ids.next('toast'),
      toolName: request.toolName,
      summary: request.summary || request.toolName,
      at: now,
    };
    this.toastState.set(toast);
    this.after(TOAST_VISIBLE_MS, () => {
      // A newer toast has its own timer; only clear the one this timer belongs to.
      if (this.toastState()?.id === toast.id) this.toastState.set(null);
    });

    if (request.tableIds.length === 0) return;
    // The halo's life starts when it becomes visible, so a delayed pulse still shows for 1.8 s.
    const pulse: CanvasActivityPulse = {
      id: this.ids.next('pulse'),
      toolName: request.toolName,
      tableIds: [...request.tableIds],
      summary: toast.summary,
      startedAt: now + delayMs,
      expiresAt: now + delayMs + PULSE_VISIBLE_MS,
    };
    const show = (): void => {
      this.pulsesState.update((all) => [...all, pulse]);
      this.after(PULSE_VISIBLE_MS, () => {
        this.pulsesState.update((all) => all.filter((p) => p.id !== pulse.id));
      });
    };
    if (delayMs === 0) show();
    else this.after(delayMs, show);
  }

  private after(ms: number, action: () => void): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      action();
    }, ms);
    this.timers.add(timer);
  }
}
