import { TestBed } from '@angular/core/testing';
import { IS_MAC, ShortcutRegistry } from './shortcut-registry';

function press(
  key: string,
  init: KeyboardEventInit = {},
  target: EventTarget | null = null,
): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  if (target) Object.defineProperty(event, 'target', { value: target });
  return event;
}

describe('ShortcutRegistry', () => {
  function create(isMac = false): ShortcutRegistry {
    TestBed.configureTestingModule({ providers: [{ provide: IS_MAC, useValue: isMac }] });
    return TestBed.inject(ShortcutRegistry);
  }

  it('runs the matching shortcut, prevents the default action and reports it', () => {
    const registry = create();
    const run = vi.fn();
    registry.register({ keys: 'I', label: 'Inspector', scope: 'global', run });

    const event = press('i');
    expect(registry.handle(event)).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it('does nothing and returns false when no shortcut matches', () => {
    const registry = create();
    const run = vi.fn();
    registry.register({ keys: 'I', label: 'Inspector', scope: 'global', run });

    const event = press('x');
    expect(registry.handle(event)).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it('stops running a shortcut once it is unregistered and updates the entries', () => {
    const registry = create();
    const run = vi.fn();
    const unregister = registry.register({ keys: 'C', label: 'Clearances', scope: 'studio', run });
    expect(registry.entries().map((entry) => entry.label)).toEqual(['Clearances']);

    unregister();
    expect(registry.entries()).toEqual([]);
    expect(registry.handle(press('c'))).toBe(false);
    expect(run).not.toHaveBeenCalled();
    unregister();
    expect(registry.entries()).toEqual([]);
  });

  it('lets the newest registration win when two share keys', () => {
    const registry = create();
    const first = vi.fn();
    const second = vi.fn();
    registry.register({ keys: 'Escape', label: 'Close', scope: 'global', run: first });
    const unregister = registry.register({
      keys: 'Escape',
      label: 'Clear focus',
      scope: 'studio',
      run: second,
    });

    registry.handle(press('Escape'));
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();

    unregister();
    registry.handle(press('Escape'));
    expect(first).toHaveBeenCalledTimes(1);
  });

  describe('editable targets', () => {
    function attach(element: HTMLElement): HTMLElement {
      document.body.appendChild(element);
      return element;
    }

    afterEach(() => {
      document.body.replaceChildren();
    });

    it.each([
      ['an input', () => document.createElement('input')],
      ['a textarea', () => document.createElement('textarea')],
      ['a select', () => document.createElement('select')],
      [
        'a contenteditable element',
        () => {
          const element = document.createElement('div');
          element.setAttribute('contenteditable', 'true');
          return element;
        },
      ],
      [
        'an option inside an open select panel',
        () => {
          const panel = document.createElement('div');
          panel.className = 'mat-mdc-select-panel';
          const option = document.createElement('div');
          option.setAttribute('role', 'option');
          panel.appendChild(option);
          return panel;
        },
      ],
      [
        'a combobox',
        () => {
          const element = document.createElement('div');
          element.setAttribute('role', 'combobox');
          return element;
        },
      ],
    ])('ignores keys typed in %s', (_name, build) => {
      const registry = create();
      const run = vi.fn();
      registry.register({ keys: 'I', label: 'Inspector', scope: 'global', run });
      registry.register({ keys: 'Ctrl+Z', label: 'Undo', scope: 'studio', run });

      const host = attach(build());
      const target = host.firstElementChild ?? host;
      expect(registry.handle(press('i', {}, target))).toBe(false);
      expect(registry.handle(press('z', { ctrlKey: true }, target))).toBe(false);
      expect(run).not.toHaveBeenCalled();
    });

    it('still reacts to a plain element such as a button', () => {
      const registry = create();
      const run = vi.fn();
      registry.register({ keys: 'I', label: 'Inspector', scope: 'global', run });
      const target = attach(document.createElement('button'));
      expect(registry.handle(press('i', {}, target))).toBe(true);
      expect(run).toHaveBeenCalledTimes(1);
    });

    it('ignores an event another handler already used and text composition', () => {
      const registry = create();
      const run = vi.fn();
      registry.register({ keys: 'I', label: 'Inspector', scope: 'global', run });

      const used = press('i');
      used.preventDefault();
      expect(registry.handle(used)).toBe(false);
      expect(registry.handle(press('i', { isComposing: true }))).toBe(false);
      expect(run).not.toHaveBeenCalled();
    });
  });

  describe('modifiers', () => {
    it('treats Ctrl and Meta alike on a Mac', () => {
      const registry = create(true);
      const run = vi.fn();
      registry.register({ keys: 'Ctrl+Z', label: 'Undo', scope: 'studio', run });

      expect(registry.handle(press('z', { metaKey: true }))).toBe(true);
      expect(registry.handle(press('z', { ctrlKey: true }))).toBe(true);
      expect(run).toHaveBeenCalledTimes(2);
    });

    it('does not let Meta stand in for Ctrl elsewhere', () => {
      const registry = create(false);
      const run = vi.fn();
      registry.register({ keys: 'Ctrl+Z', label: 'Undo', scope: 'studio', run });

      expect(registry.handle(press('z', { metaKey: true }))).toBe(false);
      expect(registry.handle(press('z', { ctrlKey: true }))).toBe(true);
      expect(run).toHaveBeenCalledTimes(1);
    });

    it('keeps plain and modified shortcuts apart', () => {
      const registry = create();
      const undo = vi.fn();
      const redo = vi.fn();
      const zoom = vi.fn();
      registry.register({ keys: 'Ctrl+Z', label: 'Undo', scope: 'studio', run: undo });
      registry.register({ keys: 'Ctrl+Shift+Z', label: 'Redo', scope: 'studio', run: redo });
      registry.register({ keys: 'Z', label: 'Zoom', scope: 'studio', run: zoom });

      registry.handle(press('z', { ctrlKey: true }));
      registry.handle(press('Z', { ctrlKey: true, shiftKey: true }));
      registry.handle(press('z'));
      registry.handle(press('z', { ctrlKey: true, altKey: true }));
      expect(undo).toHaveBeenCalledTimes(1);
      expect(redo).toHaveBeenCalledTimes(1);
      expect(zoom).toHaveBeenCalledTimes(1);
    });

    it('needs Shift for Shift+T and ignores letter case from Caps Lock', () => {
      const registry = create();
      const theme = vi.fn();
      const inspector = vi.fn();
      registry.register({ keys: 'Shift+T', label: 'Theme', scope: 'global', run: theme });
      registry.register({ keys: 'I', label: 'Inspector', scope: 'global', run: inspector });

      expect(registry.handle(press('t'))).toBe(false);
      expect(registry.handle(press('T', { shiftKey: true }))).toBe(true);
      expect(registry.handle(press('I'))).toBe(true);
      expect(theme).toHaveBeenCalledTimes(1);
      expect(inspector).toHaveBeenCalledTimes(1);
    });

    it('matches "?" on the key it produces, with or without Shift', () => {
      const registry = create();
      const help = vi.fn();
      registry.register({ keys: '?', label: 'Help', scope: 'global', run: help });

      expect(registry.handle(press('?', { shiftKey: true }))).toBe(true);
      expect(registry.handle(press('?'))).toBe(true);
      expect(registry.handle(press('/', { shiftKey: true }))).toBe(false);
      expect(help).toHaveBeenCalledTimes(2);
    });

    it('treats a trailing plus as the plus key and matches arrows with Shift', () => {
      const registry = create();
      const zoomIn = vi.fn();
      const nudge = vi.fn();
      const fineNudge = vi.fn();
      registry.register({ keys: '+', label: 'Zoom in', scope: 'studio', run: zoomIn });
      registry.register({ keys: 'ArrowLeft', label: 'Nudge', scope: 'studio', run: nudge });
      registry.register({
        keys: 'Shift+ArrowLeft',
        label: 'Fine',
        scope: 'studio',
        run: fineNudge,
      });

      registry.handle(press('+', { shiftKey: true }));
      registry.handle(press('ArrowLeft'));
      registry.handle(press('ArrowLeft', { shiftKey: true }));
      expect(zoomIn).toHaveBeenCalledTimes(1);
      expect(nudge).toHaveBeenCalledTimes(1);
      expect(fineNudge).toHaveBeenCalledTimes(1);
    });
  });

  describe('key caps', () => {
    it('shows Ctrl and plain names on other platforms', () => {
      const registry = create(false);
      expect(registry.keyCaps('Ctrl+Shift+Z')).toEqual(['Ctrl', 'Shift', 'Z']);
      expect(registry.keyCaps('Escape')).toEqual(['Esc']);
      expect(registry.keyCaps('Shift+ArrowLeft')).toEqual(['Shift', '←']);
      expect(registry.keyCaps('?')).toEqual(['?']);
    });

    it('shows the command key on a Mac', () => {
      expect(create(true).keyCaps('Ctrl+Z')).toEqual(['⌘', 'Z']);
    });
  });
});
