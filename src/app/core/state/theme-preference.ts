import { DOCUMENT } from '@angular/common';
import { DestroyRef, Service, inject, signal } from '@angular/core';
import type { z } from 'zod';
import { ThemeSchema } from '../domain/persisted-state';
import { AppStorage, STORAGE_KEYS } from './app-storage';
import { CLOCK } from './clock';

export type VgTheme = z.infer<typeof ThemeSchema>;

/** How long `html.vg-theme-switching` stays on, so the color crossfade runs for a toggle only. */
export const THEME_SWITCH_MS = 340;
export const THEME_SWITCHING_CLASS = 'vg-theme-switching';

/**
 * Light (Drafting Vellum) or dark (Graphite Blueprint). One `data-theme` attribute on `<html>`
 * switches the `--vg-*` tokens, and `color-scheme` switches Material's `light-dark()` values.
 * `index.html` applies the stored choice before the first paint; this service keeps it in step.
 */
@Service()
export class ThemePreference {
  private readonly storage = inject(AppStorage);
  private readonly clock = inject(CLOCK);
  private readonly root = inject(DOCUMENT).documentElement;
  private readonly themeState = signal<VgTheme>(
    this.storage.read(STORAGE_KEYS.theme, ThemeSchema, 'light'),
  );
  private stopSwitching: (() => void) | null = null;

  readonly theme = this.themeState.asReadonly();

  constructor() {
    this.apply(this.themeState());
    inject(DestroyRef).onDestroy(() => this.endSwitching());
  }

  toggle(): void {
    this.set(this.themeState() === 'light' ? 'dark' : 'light');
  }

  set(theme: VgTheme): void {
    if (theme === this.themeState()) return;
    this.themeState.set(theme);
    this.storage.write(STORAGE_KEYS.theme, theme);
    this.startSwitching();
    this.apply(theme);
  }

  private apply(theme: VgTheme): void {
    this.root.dataset['theme'] = theme;
    this.root.style.colorScheme = theme;
  }

  /** Adds the crossfade class now and removes it 340 ms later; a second toggle restarts the timer. */
  private startSwitching(): void {
    this.endSwitching();
    this.root.classList.add(THEME_SWITCHING_CLASS);
    const stop = this.clock.every(THEME_SWITCH_MS, () => this.endSwitching());
    this.stopSwitching = stop;
  }

  private endSwitching(): void {
    this.stopSwitching?.();
    this.stopSwitching = null;
    this.root.classList.remove(THEME_SWITCHING_CLASS);
  }
}
