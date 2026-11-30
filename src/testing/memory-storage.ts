import { InMemoryStorage } from '../app/core/state/app-storage';

/** Spec double for `KEY_VALUE_STORAGE`; specs never touch the real `localStorage`. */
export class MemoryStorage extends InMemoryStorage {
  constructor(initial: Readonly<Record<string, string>> = {}) {
    super();
    for (const [key, value] of Object.entries(initial)) this.items.set(key, value);
  }

  /** Raw stored strings, for assertions. */
  snapshot(): Record<string, string> {
    return Object.fromEntries(this.items);
  }
}
