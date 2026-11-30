import { Service, computed, inject, signal } from '@angular/core';
import { OnboardingSchema } from '../../core/domain/persisted-state';
import { AppStorage, STORAGE_KEYS } from '../../core/state/app-storage';
import { CLOCK } from '../../core/state/clock';

/**
 * Whether the Getting Started guide still has to be shown on launch. Dismissing it records the time
 * under `venuegrid.v1.onboarding`; reopening it (by choosing to see it again) forgets that record.
 */
@Service()
export class OnboardingProgress {
  private readonly storage = inject(AppStorage);
  private readonly clock = inject(CLOCK);
  private readonly dismissedAt = signal(
    this.storage.read(STORAGE_KEYS.onboarding, OnboardingSchema, { dismissedAt: null }).dismissedAt,
  );

  /** `true` until the guide is dismissed (and again after `reopen()`). */
  readonly shouldShow = computed(() => this.dismissedAt() === null);

  dismiss(): void {
    const dismissedAt = this.clock.now();
    this.dismissedAt.set(dismissedAt);
    this.storage.write(STORAGE_KEYS.onboarding, { dismissedAt });
  }

  reopen(): void {
    this.dismissedAt.set(null);
    this.storage.remove(STORAGE_KEYS.onboarding);
  }
}
