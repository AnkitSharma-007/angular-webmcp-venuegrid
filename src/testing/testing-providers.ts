import type { Provider } from '@angular/core';
import { KEY_VALUE_STORAGE, type KeyValueStorage } from '../app/core/state/app-storage';
import { CLOCK } from '../app/core/state/clock';
import { FakeClock } from './fake-clock';
import { MemoryStorage } from './memory-storage';

/** A fixed, recognisable "now" for specs (2027-01-15T08:00:00Z). */
export const TEST_NOW = 1_800_000_000_000;

export interface TestingCoreOptions {
  /** Start time of the `FakeClock`. Defaults to `TEST_NOW`. */
  now?: number;
  /** Storage double. Defaults to a fresh, empty `MemoryStorage`. */
  storage?: KeyValueStorage;
}

/** Providers every store spec starts from: a fake clock and in-memory storage. */
export function provideVgTestingCore(options: TestingCoreOptions = {}): Provider[] {
  return [
    { provide: CLOCK, useValue: new FakeClock(options.now ?? TEST_NOW) },
    { provide: KEY_VALUE_STORAGE, useValue: options.storage ?? new MemoryStorage() },
  ];
}
