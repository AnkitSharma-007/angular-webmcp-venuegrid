import { InjectionToken, Service, inject, signal } from '@angular/core';

/** `true` on Apple platforms, where the command key plays the part of Ctrl. Specs override it. */
export const IS_MAC = new InjectionToken<boolean>('IS_MAC', {
  providedIn: 'root',
  factory: () => /mac|iphone|ipad|ipod/i.test(globalThis.navigator?.platform ?? ''),
});

export type ShortcutScope = 'global' | 'studio';

/** Section titles of the shortcut sheet, in display order. */
export const SHORTCUT_SCOPES: readonly { scope: ShortcutScope; label: string }[] = [
  { scope: 'global', label: 'Everywhere' },
  { scope: 'studio', label: 'Floor Studio' },
];

export interface ShortcutSpec {
  /**
   * `Key`, `Shift+Key`, `Ctrl+Key` or `Ctrl+Shift+Key`. `Ctrl` also means the command key on Apple
   * platforms. Key names follow `event.key` (`ArrowLeft`, `Escape`, `?`, `+`); letters are case-free.
   */
  keys: string;
  label: string;
  scope: ShortcutScope;
  run(event: KeyboardEvent): void;
}

export interface ShortcutEntry extends ShortcutSpec {
  id: number;
}

interface ParsedKeys {
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  key: string;
}

function parseKeys(keys: string): ParsedKeys {
  // A trailing "+" is the plus key itself ("Ctrl++"), not a separator.
  const plusKey = keys.endsWith('+');
  const parts = (plusKey ? keys.slice(0, -1) : keys).split('+').filter((part) => part !== '');
  const key = plusKey ? '+' : (parts.pop() ?? '');
  const modifiers = parts.map((part) => part.toLowerCase());
  return {
    ctrl: modifiers.includes('ctrl'),
    shift: modifiers.includes('shift'),
    alt: modifiers.includes('alt'),
    key,
  };
}

const isLetterOrDigit = (key: string): boolean => /^[a-z0-9]$/i.test(key);

/** What a person sees for a key name, for example `←` for `ArrowLeft`. */
const KEY_GLYPH: Readonly<Record<string, string>> = {
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Escape: 'Esc',
};

/** Elements where typing must never trigger a shortcut: text fields, selects and open select panels. */
const EDITABLE =
  'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="textbox"], [role="combobox"], [role="listbox"], [role="option"], .mat-mdc-select-panel';

function isEditable(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(EDITABLE) !== null;
}

/**
 * The one place that listens for keyboard shortcuts. Features register what they need and remove it
 * again when they go away; nothing else in the app adds a key listener of its own.
 */
@Service()
export class ShortcutRegistry {
  private readonly isMac = inject(IS_MAC);
  private readonly entriesState = signal<readonly ShortcutEntry[]>([]);
  private nextId = 1;

  /** Everything registered right now, in registration order. */
  readonly entries = this.entriesState.asReadonly();

  /** Adds a shortcut. Returns the function that removes it. */
  register(spec: ShortcutSpec): () => void {
    const entry: ShortcutEntry = { ...spec, id: this.nextId };
    this.nextId += 1;
    this.entriesState.update((entries) => [...entries, entry]);
    return () => this.entriesState.update((entries) => entries.filter((e) => e.id !== entry.id));
  }

  /**
   * Runs the shortcut that matches `event` and returns `true`, or returns `false` (and does nothing)
   * when none matches or when the key was typed into an editable element. The newest registration
   * wins when two shortcuts share keys.
   */
  handle(event: KeyboardEvent): boolean {
    if (event.defaultPrevented || event.isComposing || isEditable(event.target)) return false;
    const entries = this.entriesState();
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      if (!this.matches(entries[index].keys, event)) continue;
      event.preventDefault();
      entries[index].run(event);
      return true;
    }
    return false;
  }

  /** The key caps of a shortcut, for example `['⌘', 'Shift', 'Z']` on a Mac. */
  keyCaps(keys: string): string[] {
    const parsed = parseKeys(keys);
    const caps: string[] = [];
    if (parsed.ctrl) caps.push(this.isMac ? '⌘' : 'Ctrl');
    if (parsed.alt) caps.push(this.isMac ? '⌥' : 'Alt');
    if (parsed.shift) caps.push('Shift');
    caps.push(
      KEY_GLYPH[parsed.key] ?? (parsed.key.length === 1 ? parsed.key.toUpperCase() : parsed.key),
    );
    return caps;
  }

  private matches(keys: string, event: KeyboardEvent): boolean {
    const wanted = parseKeys(keys);
    if (wanted.key === '' || event.key.toLowerCase() !== wanted.key.toLowerCase()) return false;

    // Ctrl (and ⌘ on a Mac) must be pressed exactly when the shortcut asks for it.
    const ctrlPressed = event.ctrlKey || (this.isMac && event.metaKey);
    if (ctrlPressed !== wanted.ctrl) return false;
    if (!this.isMac && event.metaKey) return false;
    if (event.altKey !== wanted.alt) return false;

    // Symbols such as "?" or "+" need Shift on some layouts and not on others, so Shift only counts
    // for letters, digits and named keys.
    const shiftMatters = isLetterOrDigit(wanted.key) || wanted.key.length > 1;
    return !shiftMatters || event.shiftKey === wanted.shift;
  }
}
