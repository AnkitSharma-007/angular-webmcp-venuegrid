import { TestBed } from '@angular/core/testing';
import { FakeClock } from '../../../testing/fake-clock';
import { MemoryStorage } from '../../../testing/memory-storage';
import { provideVgTestingCore, TEST_NOW } from '../../../testing/testing-providers';
import type { TableNode } from '../domain/venue';
import { STORAGE_KEYS } from './app-storage';
import { CLOCK } from './clock';
import { FloorPlanStore, HIGHLIGHT_MS, HISTORY_CAP } from './floor-plan-store';
import { createSeedScenario } from './seed-scenario';

function setup(storage = new MemoryStorage()) {
  TestBed.configureTestingModule({ providers: [provideVgTestingCore({ storage })] });
  return {
    storage,
    clock: TestBed.inject(CLOCK) as FakeClock,
    store: TestBed.inject(FloorPlanStore),
  };
}

const seed = () => createSeedScenario(TEST_NOW);

describe('FloorPlanStore', () => {
  describe('loading and persistence', () => {
    it('starts from the seed floor plan when storage is empty', () => {
      const { store } = setup();
      expect(store.tables().map((t) => t.id)).toEqual([
        'table_1',
        'table_2',
        'table_3',
        'table_4',
        'table_5',
        'table_6',
      ]);
      expect(store.venue()).toEqual(seed().venue);
      expect(store.fixtures()).toHaveLength(4);
      expect(store.focusedTableId()).toBeNull();
      expect(store.ui()).toEqual({ showClearances: false, showLabels: true });
      expect(store.canUndo()).toBe(false);
    });

    it('writes the floor plan and display options after a tick', () => {
      const { store, storage } = setup();
      TestBed.tick();
      expect(JSON.parse(storage.snapshot()[STORAGE_KEYS.floorPlan])).toEqual({
        venue: seed().venue,
        fixtures: seed().fixtures,
        tables: seed().tables,
      });

      store.setTables(store.tables().map((t) => (t.id === 'table_5' ? { ...t, x: 15.2 } : t)));
      store.setUi({ showClearances: true });
      TestBed.tick();

      const saved = JSON.parse(storage.snapshot()[STORAGE_KEYS.floorPlan]);
      expect(saved.tables.find((t: TableNode) => t.id === 'table_5').x).toBe(15.2);
      expect(JSON.parse(storage.snapshot()[STORAGE_KEYS.ui])).toEqual({
        showClearances: true,
        showLabels: true,
      });
    });

    it('reloads a stored floor plan and display options', () => {
      const stored = seed();
      stored.tables[4] = { ...stored.tables[4], x: 15.2 };
      const storage = new MemoryStorage({
        [STORAGE_KEYS.floorPlan]: JSON.stringify({
          venue: stored.venue,
          fixtures: stored.fixtures,
          tables: stored.tables,
        }),
        [STORAGE_KEYS.ui]: JSON.stringify({ showClearances: true, showLabels: false }),
      });
      const { store } = setup(storage);
      expect(store.tableById().get('table_5')?.x).toBe(15.2);
      expect(store.ui()).toEqual({ showClearances: true, showLabels: false });
    });

    describe('with a stored plan that fails its schema', () => {
      let warn: ReturnType<typeof vi.spyOn>;

      beforeEach(() => {
        warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      });

      afterEach(() => {
        warn.mockRestore();
      });

      it('keeps every valid table and backs up the original text', () => {
        const stored = seed();
        stored.tables[4] = { ...stored.tables[4], x: 15.2 };
        stored.tables[2] = { ...stored.tables[2], capacity: 17 };
        const raw = JSON.stringify({
          venue: stored.venue,
          fixtures: stored.fixtures,
          tables: stored.tables,
        });
        const { store, storage } = setup(new MemoryStorage({ [STORAGE_KEYS.floorPlan]: raw }));
        TestBed.tick();

        expect(store.tables().map((t) => t.id)).toEqual([
          'table_1',
          'table_2',
          'table_4',
          'table_5',
          'table_6',
        ]);
        expect(store.tableById().get('table_5')?.x).toBe(15.2);
        expect(store.venue()).toEqual(stored.venue);
        const backup = JSON.parse(storage.snapshot()[STORAGE_KEYS.backup]);
        expect(backup[STORAGE_KEYS.floorPlan]).toEqual({ raw, at: TEST_NOW });
        // What was kept is saved, so the next load is valid.
        expect(JSON.parse(storage.snapshot()[STORAGE_KEYS.floorPlan]).tables).toHaveLength(5);
      });

      it('backs up unreadable JSON before the seed replaces it', () => {
        const { store, storage } = setup(new MemoryStorage({ [STORAGE_KEYS.floorPlan]: '{oops' }));
        TestBed.tick();

        expect(store.tables()).toHaveLength(6);
        expect(JSON.parse(storage.snapshot()[STORAGE_KEYS.backup])).toEqual({
          [STORAGE_KEYS.floorPlan]: { raw: '{oops', at: TEST_NOW },
        });
        expect(JSON.parse(storage.snapshot()[STORAGE_KEYS.floorPlan]).tables).toHaveLength(6);
      });
    });

    it('falls back to the seed when the stored floor plan is invalid', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const storage = new MemoryStorage({ [STORAGE_KEYS.floorPlan]: '{"tables":"nope"}' });
      const { store } = setup(storage);
      expect(store.tables()).toHaveLength(6);
      expect(warn).toHaveBeenCalledTimes(1);
      warn.mockRestore();
    });
  });

  describe('focus', () => {
    it('focuses a known table and exposes it', () => {
      const { store } = setup();
      store.focus('table_3');
      expect(store.focusedTableId()).toBe('table_3');
      expect(store.focusedTable()?.label).toBe('T3 · Platform Eng');
    });

    it('ignores an unknown id and keeps the current focus', () => {
      const { store } = setup();
      store.focus('table_2');
      store.focus('table_99');
      expect(store.focusedTableId()).toBe('table_2');
    });

    it('clears the focus with null', () => {
      const { store } = setup();
      store.focus('table_2');
      store.focus(null);
      expect(store.focusedTable()).toBeNull();
    });

    it('clears the focus when its table disappears, and keeps it when another one does', () => {
      const { store } = setup();
      store.focus('table_6');
      store.setTables(store.tables().filter((t) => t.id !== 'table_1'));
      expect(store.focusedTableId()).toBe('table_6');
      store.setTables(store.tables().filter((t) => t.id !== 'table_6'));
      expect(store.focusedTableId()).toBeNull();
      expect(store.focusedTable()).toBeNull();
    });
  });

  describe('history', () => {
    const snap = (store: FloorPlanStore, seatedAt: string | null) =>
      store.snapshot({ att_01: seatedAt });
    const meta = (label: string) => ({ actor: 'human' as const, label });

    it('snapshots are deep copies', () => {
      const { store } = setup();
      const before = snap(store, 'table_1');
      store.setTables(store.tables().map((t) => ({ ...t, x: t.x + 1 })));
      expect(before.tables[0].x).toBe(seed().tables[0].x);
      expect(before.seating).toEqual({ att_01: 'table_1' });
    });

    it('undo and redo swap the live state with the stored one and keep the label', () => {
      const { store } = setup();
      store.pushHistory(snap(store, 'table_1'), { actor: 'agent', label: 'Moved T5' });
      expect(store.canUndo()).toBe(true);
      expect(store.canRedo()).toBe(false);

      const undone = store.takeUndo(snap(store, 'table_2'));
      expect(undone).toMatchObject({ actor: 'agent', label: 'Moved T5' });
      expect(undone?.snapshot.seating).toEqual({ att_01: 'table_1' });
      expect(store.canUndo()).toBe(false);
      expect(store.canRedo()).toBe(true);

      const redone = store.takeRedo(snap(store, 'table_1'));
      expect(redone).toMatchObject({ actor: 'agent', label: 'Moved T5' });
      expect(redone?.snapshot.seating).toEqual({ att_01: 'table_2' });
      expect(store.canUndo()).toBe(true);
      expect(store.canRedo()).toBe(false);
    });

    it('returns null when there is nothing to undo or redo', () => {
      const { store } = setup();
      expect(store.takeUndo(snap(store, null))).toBeNull();
      expect(store.takeRedo(snap(store, null))).toBeNull();
    });

    it('keeps only the latest 50 steps', () => {
      const { store } = setup();
      for (let i = 1; i <= HISTORY_CAP + 5; i++)
        store.pushHistory(snap(store, null), meta(`step ${i}`));
      expect(store.undoStack()).toHaveLength(HISTORY_CAP);
      expect(store.undoStack()[0].label).toBe('step 6');
      expect(store.undoStack().at(-1)?.label).toBe(`step ${HISTORY_CAP + 5}`);
    });

    it('a new change clears the redo stack', () => {
      const { store } = setup();
      store.pushHistory(snap(store, null), meta('first'));
      store.takeUndo(snap(store, null));
      expect(store.canRedo()).toBe(true);
      store.pushHistory(snap(store, null), meta('second'));
      expect(store.canRedo()).toBe(false);
    });

    it('clearHistory empties both stacks', () => {
      const { store } = setup();
      store.pushHistory(snap(store, null), meta('a'));
      store.pushHistory(snap(store, null), meta('b'));
      store.takeUndo(snap(store, null));
      store.clearHistory();
      expect(store.canUndo()).toBe(false);
      expect(store.canRedo()).toBe(false);
    });
  });

  describe('highlight', () => {
    it('clears itself after 2.4 seconds', () => {
      const { store, clock } = setup();
      store.highlight(['table_5', 'table_4']);
      expect(store.highlightedIds()).toEqual(['table_5', 'table_4']);
      clock.advance(HIGHLIGHT_MS - 1);
      expect(store.highlightedIds()).toEqual(['table_5', 'table_4']);
      clock.advance(1);
      expect(store.highlightedIds()).toEqual([]);
      expect(clock.activeTimerCount).toBe(0);
    });

    it('a newer highlight replaces the old one and restarts the timer', () => {
      const { store, clock } = setup();
      store.highlight(['table_1']);
      clock.advance(2_000);
      store.highlight(['table_2']);
      clock.advance(2_000);
      expect(store.highlightedIds()).toEqual(['table_2']);
      clock.advance(400);
      expect(store.highlightedIds()).toEqual([]);
      expect(clock.activeTimerCount).toBe(0);
    });

    it('an empty highlight clears immediately and leaves no timer behind', () => {
      const { store, clock } = setup();
      store.highlight(['table_1']);
      store.highlight([]);
      expect(store.highlightedIds()).toEqual([]);
      expect(clock.activeTimerCount).toBe(0);
    });

    it('stops its timer when the store is destroyed', () => {
      const { store, clock } = setup();
      store.highlight(['table_1']);
      TestBed.resetTestingModule();
      expect(clock.activeTimerCount).toBe(0);
    });
  });

  it('counts every request for the issues panel', () => {
    const { store } = setup();
    expect(store.issuesPanelRequested()).toBe(0);
    store.requestIssuesPanel();
    store.requestIssuesPanel();
    expect(store.issuesPanelRequested()).toBe(2);
  });
});
