import type { Provider } from '@angular/core';
import {
  KEY_VALUE_STORAGE,
  STORAGE_KEYS,
  type KeyValueStorage,
} from '../app/core/state/app-storage';
import { CLOCK } from '../app/core/state/clock';
import { FakeClock } from './fake-clock';
import { MemoryStorage } from './memory-storage';

/** A fixed, recognisable "now" for specs (2027-01-15T08:00:00Z). */
export const TEST_NOW = 1_800_000_000_000;

export interface TestingCoreOptions {
  /** Start time of the `FakeClock`. Defaults to `TEST_NOW`. */
  now?: number;
  /**
   * Storage double. Defaults to a fresh `MemoryStorage` that already holds a dismissed Getting
   * Started record. A storage passed in is used exactly as it is.
   */
  storage?: KeyValueStorage;
  /** `'fresh'` leaves the default storage without an onboarding record, so the guide shows. */
  onboarding?: 'dismissed' | 'fresh';
}

/** Specs never see the Getting Started dialog unless they ask for it. */
function defaultStorage(onboarding: 'dismissed' | 'fresh'): KeyValueStorage {
  return new MemoryStorage(
    onboarding === 'fresh'
      ? {}
      : { [STORAGE_KEYS.onboarding]: JSON.stringify({ dismissedAt: TEST_NOW }) },
  );
}

/** Providers every store spec starts from: a fake clock and in-memory storage. */
export function provideVgTestingCore(options: TestingCoreOptions = {}): Provider[] {
  return [
    { provide: CLOCK, useValue: new FakeClock(options.now ?? TEST_NOW) },
    {
      provide: KEY_VALUE_STORAGE,
      useValue: options.storage ?? defaultStorage(options.onboarding ?? 'dismissed'),
    },
  ];
}
