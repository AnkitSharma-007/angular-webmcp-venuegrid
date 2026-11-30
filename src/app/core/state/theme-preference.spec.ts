import { DOCUMENT } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { FakeClock } from '../../../testing/fake-clock';
import { MemoryStorage } from '../../../testing/memory-storage';
import { provideVgTestingCore } from '../../../testing/testing-providers';
import { CLOCK } from './clock';
import { STORAGE_KEYS } from './app-storage';
import { THEME_SWITCHING_CLASS, ThemePreference } from './theme-preference';

describe('ThemePreference', () => {
  let storage: MemoryStorage;
  let root: HTMLElement;

  function create(initial: Record<string, string> = {}): ThemePreference {
    storage = new MemoryStorage(initial);
    TestBed.configureTestingModule({ providers: provideVgTestingCore({ storage }) });
    root = TestBed.inject(DOCUMENT).documentElement;
    return TestBed.inject(ThemePreference);
  }

  afterEach(() => {
    root.removeAttribute('data-theme');
    root.style.removeProperty('color-scheme');
    root.classList.remove(THEME_SWITCHING_CLASS);
  });

  it('starts light and writes the attribute and color scheme without persisting anything', () => {
    const prefs = create();
    expect(prefs.theme()).toBe('light');
    expect(root.dataset['theme']).toBe('light');
    expect(root.style.colorScheme).toBe('light');
    expect(storage.snapshot()[STORAGE_KEYS.theme]).toBeUndefined();
  });

  it('restores a stored dark theme', () => {
    const prefs = create({ [STORAGE_KEYS.theme]: '"dark"' });
    expect(prefs.theme()).toBe('dark');
    expect(root.dataset['theme']).toBe('dark');
    expect(root.classList.contains(THEME_SWITCHING_CLASS)).toBe(false);
  });

  it('ignores an invalid stored value and falls back to light', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const prefs = create({ [STORAGE_KEYS.theme]: '"sepia"' });
    expect(prefs.theme()).toBe('light');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('toggle writes the attribute, the color scheme and storage', () => {
    const prefs = create();
    prefs.toggle();
    expect(prefs.theme()).toBe('dark');
    expect(root.dataset['theme']).toBe('dark');
    expect(root.style.colorScheme).toBe('dark');
    expect(storage.snapshot()[STORAGE_KEYS.theme]).toBe('"dark"');

    prefs.toggle();
    expect(root.dataset['theme']).toBe('light');
    expect(root.style.colorScheme).toBe('light');
    expect(storage.snapshot()[STORAGE_KEYS.theme]).toBe('"light"');
  });

  it('adds the crossfade class for 340 ms around a toggle only', () => {
    const prefs = create();
    const clock = TestBed.inject(CLOCK) as FakeClock;
    expect(root.classList.contains(THEME_SWITCHING_CLASS)).toBe(false);

    prefs.toggle();
    expect(root.classList.contains(THEME_SWITCHING_CLASS)).toBe(true);
    clock.advance(339);
    expect(root.classList.contains(THEME_SWITCHING_CLASS)).toBe(true);
    clock.advance(1);
    expect(root.classList.contains(THEME_SWITCHING_CLASS)).toBe(false);
    expect(clock.activeTimerCount).toBe(0);
  });

  it('restarts the window on a second toggle and leaves no timer behind', () => {
    const prefs = create();
    const clock = TestBed.inject(CLOCK) as FakeClock;
    prefs.toggle();
    clock.advance(200);
    prefs.toggle();
    clock.advance(200);
    expect(root.classList.contains(THEME_SWITCHING_CLASS)).toBe(true);
    clock.advance(140);
    expect(root.classList.contains(THEME_SWITCHING_CLASS)).toBe(false);
    expect(clock.activeTimerCount).toBe(0);
  });

  it('set to the current theme does nothing', () => {
    const prefs = create();
    prefs.set('light');
    expect(root.classList.contains(THEME_SWITCHING_CLASS)).toBe(false);
    expect(storage.snapshot()[STORAGE_KEYS.theme]).toBeUndefined();
  });
});
