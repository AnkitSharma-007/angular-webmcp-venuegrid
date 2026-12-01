import { InjectionToken, Service, inject } from '@angular/core';
import type { z } from 'zod';

/** Every persisted key. Reference keys only through this object. */
export const STORAGE_KEYS = {
  floorPlan: 'venuegrid.v1.floorPlan',
  attendees: 'venuegrid.v1.attendees',
  policy: 'venuegrid.v1.policy',
  audit: 'venuegrid.v1.audit',
  theme: 'venuegrid.v1.theme',
  ui: 'venuegrid.v1.ui',
  onboarding: 'venuegrid.v1.onboarding',
} as const;

export type StorageKey = (typeof STORAGE_KEYS)[keyof typeof STORAGE_KEYS];

/** The slice of the Web Storage API the app uses. */
export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Map-backed storage; the fallback when `localStorage` is unavailable (and the base of the spec double). */
export class InMemoryStorage implements KeyValueStorage {
  protected readonly items = new Map<string, string>();

  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }

  removeItem(key: string): void {
    this.items.delete(key);
  }
}

/**
 * `localStorage` with an in-memory shadow. A failing write (quota, private mode) lands in the shadow
 * so the session keeps working, and reads see the shadow first. The write still throws, so
 * `AppStorage.write` can report that the value will not survive a reload.
 */
class SafeLocalStorage implements KeyValueStorage {
  private readonly shadow = new InMemoryStorage();

  constructor(private readonly backing: Storage) {}

  getItem(key: string): string | null {
    const shadowed = this.shadow.getItem(key);
    if (shadowed !== null) return shadowed;
    try {
      return this.backing.getItem(key);
    } catch {
      return null;
    }
  }

  setItem(key: string, value: string): void {
    try {
      this.backing.setItem(key, value);
      this.shadow.removeItem(key);
    } catch (error) {
      this.shadow.setItem(key, value);
      throw error;
    }
  }

  removeItem(key: string): void {
    this.shadow.removeItem(key);
    try {
      this.backing.removeItem(key);
    } catch {
      // Nothing to clean up when storage is unavailable.
    }
  }
}

function createDefaultStorage(): KeyValueStorage {
  try {
    const backing = window.localStorage;
    // Some browsers expose the object but throw on first use (private mode, blocked site data).
    const probe = 'venuegrid.v1.__probe__';
    backing.setItem(probe, '1');
    backing.removeItem(probe);
    return new SafeLocalStorage(backing);
  } catch {
    return new InMemoryStorage();
  }
}

export const KEY_VALUE_STORAGE = new InjectionToken<KeyValueStorage>('KEY_VALUE_STORAGE', {
  providedIn: 'root',
  factory: createDefaultStorage,
});

/** Zod-validated JSON persistence over `KEY_VALUE_STORAGE`. */
@Service()
export class AppStorage {
  private readonly storage = inject(KEY_VALUE_STORAGE);

  /**
   * Returns the stored value when it parses and passes `schema`, and `fallback` when nothing is
   * stored. A stored value that is unreadable or fails `schema` logs `console.warn` and goes to
   * `onInvalid` (with the parsed JSON, or `undefined` when it is not JSON); `fallback` is used when
   * there is no `onInvalid` or it returns `null`. Reading never changes what is stored.
   */
  read<T>(
    key: StorageKey,
    schema: z.ZodType<T>,
    fallback: T,
    onInvalid?: (stored: unknown) => T | null,
  ): T {
    let raw: string | null;
    try {
      raw = this.storage.getItem(key);
    } catch {
      return fallback;
    }
    if (raw === null) return fallback;

    const invalid = (stored: unknown): T => onInvalid?.(stored) ?? fallback;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      console.warn(`[VenueGrid] Ignoring unreadable stored value for "${key}".`);
      return invalid(undefined);
    }
    const result = schema.safeParse(parsed);
    if (!result.success) {
      console.warn(
        `[VenueGrid] Ignoring stored value for "${key}" that no longer matches its schema.`,
      );
      return invalid(parsed);
    }
    return result.data;
  }

  /** Saves `value` as JSON. Returns `false` when it could not be saved and will not survive a reload. */
  write(key: StorageKey, value: unknown): boolean {
    const serialized = JSON.stringify(value);
    try {
      if (serialized === undefined) {
        this.storage.removeItem(key);
      } else {
        this.storage.setItem(key, serialized);
      }
      return true;
    } catch {
      console.warn(`[VenueGrid] Could not save "${key}"; changes stay in memory for this session.`);
      return false;
    }
  }

  remove(key: StorageKey): void {
    try {
      this.storage.removeItem(key);
    } catch {
      // Storage unavailable: nothing persisted, nothing to remove.
    }
  }
}
