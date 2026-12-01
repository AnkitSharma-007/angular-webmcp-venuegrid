import { TestBed } from '@angular/core/testing';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { provideVgTestingCore } from '../../../testing/testing-providers';
import { IS_MAC, ShortcutRegistry } from './shortcut-registry';
import { openShortcutSheet } from './open-shortcut-sheet';
import type { ShortcutSheet } from './shortcut-sheet';

describe('ShortcutSheet', () => {
  let registry: ShortcutRegistry;
  let dialog: MatDialog;

  function setup(): void {
    TestBed.configureTestingModule({
      providers: [...provideVgTestingCore(), { provide: IS_MAC, useValue: false }],
    });
    registry = TestBed.inject(ShortcutRegistry);
    dialog = TestBed.inject(MatDialog);
  }

  const text = (element: Element | null): string =>
    (element?.textContent ?? '').replace(/\s+/g, ' ').trim();

  async function open(): Promise<MatDialogRef<ShortcutSheet>> {
    const ref = await openShortcutSheet(dialog);
    TestBed.tick();
    await ref.afterOpened().toPromise();
    TestBed.tick();
    return ref;
  }

  afterEach(() => {
    dialog.closeAll();
  });

  it('lists every registered shortcut under its scope, with the keys in <kbd> elements', async () => {
    setup();
    registry.register({
      keys: '?',
      label: 'Show keyboard shortcuts',
      scope: 'global',
      run: vi.fn(),
    });
    registry.register({ keys: 'Shift+T', label: 'Switch theme', scope: 'global', run: vi.fn() });
    registry.register({ keys: 'Ctrl+Z', label: 'Undo', scope: 'studio', run: vi.fn() });
    await open();

    const sections = Array.from(document.body.querySelectorAll('.section'));
    expect(sections.map((section) => text(section.querySelector('h3')))).toEqual([
      'Everywhere',
      'Floor Studio',
    ]);
    const rows = (section: Element): [string, string[]][] =>
      Array.from(section.querySelectorAll('.row')).map((row) => [
        text(row.querySelector('.label')),
        Array.from(row.querySelectorAll('kbd')).map((cap) => text(cap)),
      ]);
    expect(rows(sections[0])).toEqual([
      ['Show keyboard shortcuts', ['?']],
      ['Switch theme', ['Shift', 'T']],
    ]);
    expect(rows(sections[1])).toEqual([['Undo', ['Ctrl', 'Z']]]);
    expect(sections[0].querySelectorAll('kbd')).toHaveLength(3);
  });

  it('follows shortcuts that are registered and removed while it is open', async () => {
    setup();
    await open();
    expect(text(document.body.querySelector('.empty'))).toBe(
      'No shortcuts are available right now.',
    );

    const unregister = registry.register({
      keys: 'I',
      label: 'Inspector',
      scope: 'global',
      run: vi.fn(),
    });
    TestBed.tick();
    expect(document.body.querySelectorAll('.row')).toHaveLength(1);

    unregister();
    TestBed.tick();
    expect(document.body.querySelectorAll('.row')).toHaveLength(0);
  });

  it('opens only one sheet at a time and closes with the Close button', async () => {
    setup();
    registry.register({ keys: 'I', label: 'Inspector', scope: 'global', run: vi.fn() });
    const first = await open();
    expect(await openShortcutSheet(dialog)).toBe(first);
    expect(document.body.querySelectorAll('vg-shortcut-sheet')).toHaveLength(1);

    const closed = first.afterClosed().toPromise();
    document.body.querySelector<HTMLButtonElement>('.close')?.click();
    await closed;
    expect(dialog.openDialogs).toHaveLength(0);
  });
});
