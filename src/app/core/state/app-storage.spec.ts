import { TestBed } from '@angular/core/testing';
import * as z from 'zod';
import { MemoryStorage } from '../../../testing/memory-storage';
import { provideVgTestingCore, TEST_NOW } from '../../../testing/testing-providers';
import { AppStorage, KEY_VALUE_STORAGE, STORAGE_KEYS, type KeyValueStorage } from './app-storage';

const ThemeSchema = z.enum(['light', 'dark']);
const UiSchema = z.strictObject({ showClearances: z.boolean(), showLabels: z.boolean() });
const UI_DEFAULT = { showClearances: false, showLabels: true };

function setup(storage = new MemoryStorage()) {
  TestBed.configureTestingModule({ providers: [provideVgTestingCore({ storage })] });
  return { storage, appStorage: TestBed.inject(AppStorage) };
}

describe('AppStorage', () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('round-trips a valid value through JSON', () => {
    const { appStorage, storage } = setup();
    appStorage.write(STORAGE_KEYS.ui, { showClearances: true, showLabels: false });
    expect(storage.snapshot()[STORAGE_KEYS.ui]).toBe('{"showClearances":true,"showLabels":false}');
    expect(appStorage.read(STORAGE_KEYS.ui, UiSchema, UI_DEFAULT)).toEqual({
      showClearances: true,
      showLabels: false,
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('returns the fallback quietly when nothing is stored', () => {
    const { appStorage } = setup();
    expect(appStorage.read(STORAGE_KEYS.theme, ThemeSchema, 'light')).toBe('light');
    expect(warn).not.toHaveBeenCalled();
  });

  it('falls back with a warning on corrupt JSON and keeps the stored text until the next write', () => {
    const { appStorage, storage } = setup(new MemoryStorage({ [STORAGE_KEYS.theme]: '{not json' }));
    expect(appStorage.read(STORAGE_KEYS.theme, ThemeSchema, 'light')).toBe('light');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(storage.snapshot()[STORAGE_KEYS.theme]).toBe('{not json');

    appStorage.write(STORAGE_KEYS.theme, 'dark');
    expect(appStorage.read(STORAGE_KEYS.theme, ThemeSchema, 'light')).toBe('dark');
  });

  it('falls back with a warning on a schema mismatch and keeps the stored text', () => {
    const stored = JSON.stringify({ showClearances: 'yes', showLabels: true });
    const { appStorage, storage } = setup(new MemoryStorage({ [STORAGE_KEYS.ui]: stored }));
    expect(appStorage.read(STORAGE_KEYS.ui, UiSchema, UI_DEFAULT)).toEqual(UI_DEFAULT);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(storage.snapshot()[STORAGE_KEYS.ui]).toBe(stored);
  });

  it('passes an invalid value to onInvalid and uses what it returns', () => {
    const stored = JSON.stringify({ showClearances: 'yes', showLabels: true });
    const { appStorage } = setup(new MemoryStorage({ [STORAGE_KEYS.ui]: stored }));
    const onInvalid = vi.fn(() => ({ showClearances: true, showLabels: true }));

    expect(appStorage.read(STORAGE_KEYS.ui, UiSchema, UI_DEFAULT, onInvalid)).toEqual({
      showClearances: true,
      showLabels: true,
    });
    expect(onInvalid).toHaveBeenCalledWith({ showClearances: 'yes', showLabels: true });
  });

  it('gives onInvalid undefined for unreadable JSON and uses the fallback when it returns null', () => {
    const { appStorage } = setup(new MemoryStorage({ [STORAGE_KEYS.ui]: '{not json' }));
    const onInvalid = vi.fn(() => null);

    expect(appStorage.read(STORAGE_KEYS.ui, UiSchema, UI_DEFAULT, onInvalid)).toEqual(UI_DEFAULT);
    expect(onInvalid).toHaveBeenCalledWith(undefined);
  });

  it('never calls onInvalid when nothing is stored', () => {
    const { appStorage } = setup();
    const onInvalid = vi.fn(() => null);

    expect(appStorage.read(STORAGE_KEYS.ui, UiSchema, UI_DEFAULT, onInvalid)).toEqual(UI_DEFAULT);
    expect(onInvalid).not.toHaveBeenCalled();
  });

  it('copies an invalid value to the backup key before anyone can overwrite it', () => {
    const stored = JSON.stringify({ showClearances: 'yes', showLabels: true });
    const { appStorage, storage } = setup(
      new MemoryStorage({ [STORAGE_KEYS.ui]: stored, [STORAGE_KEYS.theme]: '{not json' }),
    );

    appStorage.read(STORAGE_KEYS.ui, UiSchema, UI_DEFAULT);
    appStorage.read(STORAGE_KEYS.theme, ThemeSchema, 'light');
    appStorage.write(STORAGE_KEYS.ui, UI_DEFAULT);

    expect(JSON.parse(storage.snapshot()[STORAGE_KEYS.backup])).toEqual({
      [STORAGE_KEYS.ui]: { raw: stored, at: TEST_NOW },
      [STORAGE_KEYS.theme]: { raw: '{not json', at: TEST_NOW },
    });
  });

  it('writes no backup for a valid or missing value', () => {
    const { appStorage, storage } = setup(new MemoryStorage({ [STORAGE_KEYS.theme]: '"dark"' }));
    appStorage.read(STORAGE_KEYS.theme, ThemeSchema, 'light');
    appStorage.read(STORAGE_KEYS.ui, UiSchema, UI_DEFAULT);
    expect(storage.snapshot()[STORAGE_KEYS.backup]).toBeUndefined();
  });

  it('rejects unknown extra fields from strict schemas', () => {
    const stored = JSON.stringify({ showClearances: true, showLabels: true, extra: 1 });
    const { appStorage } = setup(new MemoryStorage({ [STORAGE_KEYS.ui]: stored }));
    expect(appStorage.read(STORAGE_KEYS.ui, UiSchema, UI_DEFAULT)).toEqual(UI_DEFAULT);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('remove deletes the stored value', () => {
    const { appStorage, storage } = setup();
    appStorage.write(STORAGE_KEYS.theme, 'dark');
    appStorage.remove(STORAGE_KEYS.theme);
    expect(storage.snapshot()).toEqual({});
    expect(appStorage.read(STORAGE_KEYS.theme, ThemeSchema, 'light')).toBe('light');
  });

  it('never throws when the storage itself throws', () => {
    const exploding: KeyValueStorage = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
      removeItem: () => {
        throw new Error('denied');
      },
    };
    TestBed.configureTestingModule({
      providers: [{ provide: KEY_VALUE_STORAGE, useValue: exploding }],
    });
    const appStorage = TestBed.inject(AppStorage);
    expect(appStorage.read(STORAGE_KEYS.theme, ThemeSchema, 'light')).toBe('light');
    expect(appStorage.write(STORAGE_KEYS.theme, 'dark')).toBe(false);
    expect(() => appStorage.remove(STORAGE_KEYS.theme)).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  describe('default KEY_VALUE_STORAGE factory', () => {
    /** A Storage-like double, so the real localStorage is never touched. */
    function fakeLocalStorage(overrides: Partial<KeyValueStorage> = {}): KeyValueStorage {
      const items = new Map<string, string>();
      return {
        getItem: (key) => items.get(key) ?? null,
        setItem: (key, value) => void items.set(key, value),
        removeItem: (key) => void items.delete(key),
        ...overrides,
      };
    }

    it('uses localStorage when it works', () => {
      const backing = fakeLocalStorage();
      vi.spyOn(window, 'localStorage', 'get').mockReturnValue(backing as Storage);
      const appStorage = TestBed.inject(AppStorage);
      appStorage.write(STORAGE_KEYS.theme, 'dark');
      expect(backing.getItem(STORAGE_KEYS.theme)).toBe('"dark"');
      expect(appStorage.read(STORAGE_KEYS.theme, ThemeSchema, 'light')).toBe('dark');
    });

    it('falls back to memory when localStorage access throws', () => {
      vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
        throw new DOMException('denied', 'SecurityError');
      });
      const appStorage = TestBed.inject(AppStorage);
      appStorage.write(STORAGE_KEYS.theme, 'dark');
      expect(appStorage.read(STORAGE_KEYS.theme, ThemeSchema, 'light')).toBe('dark');
      expect(warn).not.toHaveBeenCalled();
    });

    it('falls back to memory when localStorage throws on first use', () => {
      const failing = fakeLocalStorage({
        setItem: () => {
          throw new DOMException('quota', 'QuotaExceededError');
        },
      });
      vi.spyOn(window, 'localStorage', 'get').mockReturnValue(failing as Storage);
      const appStorage = TestBed.inject(AppStorage);
      appStorage.write(STORAGE_KEYS.theme, 'dark');
      expect(appStorage.read(STORAGE_KEYS.theme, ThemeSchema, 'light')).toBe('dark');
    });

    it('keeps writes in memory when quota runs out after startup', () => {
      let full = false;
      const backing = fakeLocalStorage();
      const realSet = backing.setItem.bind(backing);
      backing.setItem = (key, value) => {
        if (full) throw new DOMException('quota', 'QuotaExceededError');
        realSet(key, value);
      };
      vi.spyOn(window, 'localStorage', 'get').mockReturnValue(backing as Storage);
      const appStorage = TestBed.inject(AppStorage);

      expect(appStorage.write(STORAGE_KEYS.theme, 'light')).toBe(true);
      full = true;
      expect(appStorage.write(STORAGE_KEYS.theme, 'dark')).toBe(false);
      expect(appStorage.read(STORAGE_KEYS.theme, ThemeSchema, 'light')).toBe('dark');
      expect(backing.getItem(STORAGE_KEYS.theme)).toBe('"light"');

      appStorage.remove(STORAGE_KEYS.theme);
      expect(backing.getItem(STORAGE_KEYS.theme)).toBeNull();
    });
  });

  describe('STORAGE_KEYS', () => {
    it('lists the eight keys, all under venuegrid.v1.', () => {
      const keys = Object.values(STORAGE_KEYS);
      expect(keys).toHaveLength(8);
      expect(new Set(keys).size).toBe(8);
      for (const key of keys) expect(key.startsWith('venuegrid.v1.')).toBe(true);
    });
  });
});
