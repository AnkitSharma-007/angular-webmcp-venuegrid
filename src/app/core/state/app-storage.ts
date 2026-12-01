import { DestroyRef, InjectionToken, Service, computed, inject, signal } from '@angular/core';
import type { z } from 'zod';
import { CLOCK } from './clock';

/** Every persisted key. Reference keys only through this object. */
export const STORAGE_KEYS = {
  floorPlan: 'venuegrid.v1.floorPlan',
  attendees: 'venuegrid.v1.attendees',
  policy: 'venuegrid.v1.policy',
  audit: 'venuegrid.v1.audit',
  theme: 'venuegrid.v1.theme',
  ui: 'venuegrid.v1.ui',
  onboarding: 'venuegrid.v1.onboarding',
  /** The raw text of stored values that failed to load, by key, so no data is lost for good. */
  backup: 'venuegrid.v1.backup',
} as const;

export type StorageKey = (typeof STORAGE_KEYS)[keyof typeof STORAGE_KEYS];

/** The keys whose change in another tab means this tab shows, and saves over, old data. */
const SHARED_DATA_KEYS: ReadonlySet<string> = new Set([
  STORAGE_KEYS.floorPlan,
  STORAGE_KEYS.attendees,
  STORAGE_KEYS.policy,
  STORAGE_KEYS.audit,
]);

/** The slice of the Web Storage API the app uses. */
export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  /** True when nothing written survives a reload. */
  readonly volatile?: boolean;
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

/** The fallback when `localStorage` cannot be used: it works, but keeps nothing across a reload. */
export class VolatileStorage extends InMemoryStorage {
  readonly volatile = true;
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
    return new VolatileStorage();
  }
}

export const KEY_VALUE_STORAGE = new InjectionToken<KeyValueStorage>('KEY_VALUE_STORAGE', {
  providedIn: 'root',
  factory: createDefaultStorage,
});

/**
 * Zod-validated JSON persistence over `KEY_VALUE_STORAGE`. It also tells the HUD when saving is not
 * working (`degraded`) and when another tab changed the same data (`changedElsewhere`).
 */
@Service()
export class AppStorage {
  private readonly storage = inject(KEY_VALUE_STORAGE);
  private readonly clock = inject(CLOCK);
  /** Keys whose latest save failed. A later successful save of the same key clears it. */
  private readonly unsavedKeys = signal<ReadonlySet<StorageKey>>(new Set());
  private readonly changedElsewhereState = signal(false);

  /** True while some change will not survive a reload: no usable storage, or a save failed. */
  readonly degraded = computed(() => this.storage.volatile === true || this.unsavedKeys().size > 0);
  /** True once another tab saved VenueGrid data. Saving here replaces what that tab saved. */
  readonly changedElsewhere = this.changedElsewhereState.asReadonly();

  constructor() {
    if (typeof window === 'undefined') return;
    // `storage` events fire only for changes made by other tabs of the same origin.
    const onStorage = (event: StorageEvent): void => {
      if (event.key !== null && SHARED_DATA_KEYS.has(event.key)) {
        this.changedElsewhereState.set(true);
      }
    };
    window.addEventListener('storage', onStorage);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('storage', onStorage));
  }

  /**
   * Returns the stored value when it parses and passes `schema`, and `fallback` when nothing is
   * stored. A stored value that is unreadable or fails `schema` logs `console.warn` and goes to
   * `onInvalid` (with the parsed JSON, or `undefined` when it is not JSON); `fallback` is used when
   * there is no `onInvalid` or it returns `null`.
   *
   * Reading never changes `key`. Stores save what they loaded straight away, so before an invalid
   * value is replaced its raw text is copied to `venuegrid.v1.backup`.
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
      this.backUp(key, raw);
      console.warn(
        `[VenueGrid] Ignoring unreadable stored value for "${key}"; a copy is kept in "${STORAGE_KEYS.backup}".`,
      );
      return invalid(undefined);
    }
    const result = schema.safeParse(parsed);
    if (!result.success) {
      this.backUp(key, raw);
      console.warn(
        `[VenueGrid] Ignoring stored value for "${key}" that no longer matches its schema; a copy is kept in "${STORAGE_KEYS.backup}".`,
      );
      return invalid(parsed);
    }
    return result.data;
  }

  /** Saves `value` as JSON. Returns `false` when it could not be saved and will not survive a reload. */
  write(key: StorageKey, value: unknown): boolean {
    try {
      // Inside the `try`: a value JSON cannot represent (a cycle, a BigInt) is a failed save too.
      const serialized = JSON.stringify(value);
      if (serialized === undefined) {
        this.storage.removeItem(key);
      } else {
        this.storage.setItem(key, serialized);
      }
      this.markSaved(key, true);
      return true;
    } catch {
      console.warn(`[VenueGrid] Could not save "${key}"; changes stay in memory for this session.`);
      this.markSaved(key, false);
      return false;
    }
  }

  private markSaved(key: StorageKey, saved: boolean): void {
    const current = this.unsavedKeys();
    if (current.has(key) !== saved) return;
    const next = new Set(current);
    if (saved) next.delete(key);
    else next.add(key);
    this.unsavedKeys.set(next);
  }

  /** Keeps the newest invalid text per key, so a second broken key never overwrites the first copy. */
  private backUp(key: StorageKey, raw: string): void {
    if (key === STORAGE_KEYS.backup) return;
    let backups: Record<string, unknown> = {};
    try {
      const current: unknown = JSON.parse(this.storage.getItem(STORAGE_KEYS.backup) ?? '{}');
      if (typeof current === 'object' && current !== null && !Array.isArray(current)) {
        backups = current as Record<string, unknown>;
      }
    } catch {
      // An unreadable backup is replaced.
    }
    this.write(STORAGE_KEYS.backup, { ...backups, [key]: { raw, at: this.clock.now() } });
  }

  remove(key: StorageKey): void {
    try {
      this.storage.removeItem(key);
    } catch {
      // Storage unavailable: nothing persisted, nothing to remove.
    }
  }
}
