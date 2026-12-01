import { DestroyRef, Service, computed, effect, inject, signal } from '@angular/core';
import type { Actor } from '../domain/access-policy';
import { FloorPlanStateSchema, UiPrefsSchema, salvageFloorPlan } from '../domain/persisted-state';
import type { FixtureNode, TableNode, VenueDimensions } from '../domain/venue';
import { AppStorage, STORAGE_KEYS } from './app-storage';
import { CLOCK } from './clock';
import { createSeedScenario } from './seed-scenario';

/** Everything an undo has to restore: the tables and who sits where (attendee id → table id). */
export interface LayoutSnapshot {
  tables: TableNode[];
  seating: Record<string, string | null>;
}

/** One undo/redo step: the state to restore, plus who made the change and how it reads. */
export interface HistoryEntry {
  snapshot: LayoutSnapshot;
  actor: Actor;
  label: string;
}

export interface UiPrefs {
  showClearances: boolean;
  showLabels: boolean;
}

export const HISTORY_CAP = 50;
export const HIGHLIGHT_MS = 2_400;
export const DEFAULT_UI_PREFS: Readonly<UiPrefs> = { showClearances: false, showLabels: true };

/**
 * State container for the floor plan: venue, fixtures, tables, focus, canvas display options and the
 * shared undo history. It never injects another store; `StudioCommands` is the only writer.
 */
@Service()
export class FloorPlanStore {
  private readonly storage = inject(AppStorage);
  private readonly clock = inject(CLOCK);

  private readonly venueState = signal<VenueDimensions>({
    widthMeters: 0,
    heightMeters: 0,
    minWalkwayMeters: 0,
    entranceClearanceMeters: 0,
  });
  private readonly fixturesState = signal<readonly FixtureNode[]>([]);
  private readonly tablesState = signal<readonly TableNode[]>([]);
  private readonly focusedTableIdState = signal<string | null>(null);
  private readonly highlightedIdsState = signal<readonly string[]>([]);
  private readonly uiState = signal<UiPrefs>({ ...DEFAULT_UI_PREFS });
  private readonly issuesPanelRequestState = signal(0);
  private readonly undoStackState = signal<readonly HistoryEntry[]>([]);
  private readonly redoStackState = signal<readonly HistoryEntry[]>([]);
  private stopHighlightTimer: (() => void) | null = null;

  readonly venue = this.venueState.asReadonly();
  readonly fixtures = this.fixturesState.asReadonly();
  readonly tables = this.tablesState.asReadonly();
  readonly focusedTableId = this.focusedTableIdState.asReadonly();
  /** Table ids shown with a short-lived highlight ring (clears itself after 2.4 s). */
  readonly highlightedIds = this.highlightedIdsState.asReadonly();
  readonly ui = this.uiState.asReadonly();
  /**
   * Counts requests to show the Rule Issues tab. It is a counter, not a flag, so asking twice in a
   * row still changes the value; listeners react to every change.
   */
  readonly issuesPanelRequested = this.issuesPanelRequestState.asReadonly();

  readonly undoStack = this.undoStackState.asReadonly();
  readonly redoStack = this.redoStackState.asReadonly();
  readonly canUndo = computed(() => this.undoStackState().length > 0);
  readonly canRedo = computed(() => this.redoStackState().length > 0);

  readonly tableById = computed(() => new Map(this.tablesState().map((t) => [t.id, t])));
  readonly focusedTable = computed(() => {
    const id = this.focusedTableIdState();
    return id === null ? null : (this.tableById().get(id) ?? null);
  });

  constructor() {
    const seed = createSeedScenario(this.clock.now());
    // A plan that fails its schema keeps every valid table; the seed is used only when nothing can be.
    const plan = this.storage.read(
      STORAGE_KEYS.floorPlan,
      FloorPlanStateSchema,
      { venue: seed.venue, fixtures: seed.fixtures, tables: seed.tables },
      salvageFloorPlan,
    );
    this.venueState.set(plan.venue);
    this.fixturesState.set(plan.fixtures);
    this.tablesState.set(plan.tables);
    this.uiState.set(this.storage.read(STORAGE_KEYS.ui, UiPrefsSchema, { ...DEFAULT_UI_PREFS }));

    effect(() => {
      this.storage.write(STORAGE_KEYS.floorPlan, {
        venue: this.venueState(),
        fixtures: this.fixturesState(),
        tables: this.tablesState(),
      });
    });
    effect(() => {
      this.storage.write(STORAGE_KEYS.ui, this.uiState());
    });

    inject(DestroyRef).onDestroy(() => this.cancelHighlightTimer());
  }

  // Setters (called by StudioCommands and by the UI for view-only state) -----------------------

  /** Replaces the tables. A focused table that is no longer present loses focus in the same step. */
  setTables(tables: readonly TableNode[]): void {
    this.tablesState.set(tables);
    const focused = this.focusedTableIdState();
    if (focused !== null && !tables.some((t) => t.id === focused)) {
      this.focusedTableIdState.set(null);
    }
  }

  setVenueAndFixtures(venue: VenueDimensions, fixtures: readonly FixtureNode[]): void {
    this.venueState.set(venue);
    this.fixturesState.set(fixtures);
  }

  /** Focuses a table; an unknown id is ignored, `null` clears the focus. */
  focus(id: string | null): void {
    if (id !== null && !this.tableById().has(id)) return;
    this.focusedTableIdState.set(id);
  }

  /** Shows a highlight ring on `ids` for 2.4 s. A new call replaces the previous highlight. */
  highlight(ids: readonly string[]): void {
    this.cancelHighlightTimer();
    this.highlightedIdsState.set([...ids]);
    if (ids.length === 0) return;
    const stop = this.clock.every(HIGHLIGHT_MS, () => {
      this.cancelHighlightTimer();
      this.highlightedIdsState.set([]);
    });
    this.stopHighlightTimer = stop;
  }

  setUi(patch: Partial<UiPrefs>): void {
    this.uiState.update((current) => ({ ...current, ...patch }));
  }

  requestIssuesPanel(): void {
    this.issuesPanelRequestState.update((n) => n + 1);
  }

  // Shared undo history -----------------------------------------------------------------------

  /** Deep copy of the tables plus the given seating, safe to keep while the live state changes. */
  snapshot(seating: Record<string, string | null>): LayoutSnapshot {
    return { tables: structuredClone([...this.tablesState()]), seating: { ...seating } };
  }

  /** Records the state from *before* a change. A new change discards anything that could be redone. */
  pushHistory(snapshot: LayoutSnapshot, meta: { actor: Actor; label: string }): void {
    this.undoStackState.update((stack) => capped([...stack, { snapshot, ...meta }]));
    this.redoStackState.set([]);
  }

  /**
   * Pops the latest change. `current` is the live state, which becomes the redo step. Returns the
   * entry to restore, or `null` when there is nothing to undo.
   */
  takeUndo(current: LayoutSnapshot): HistoryEntry | null {
    const entry = this.undoStackState().at(-1);
    if (!entry) return null;
    this.undoStackState.update((stack) => stack.slice(0, -1));
    this.redoStackState.update((stack) => capped([...stack, { ...entry, snapshot: current }]));
    return entry;
  }

  /** Mirror of `takeUndo`: `current` becomes the next undo step. */
  takeRedo(current: LayoutSnapshot): HistoryEntry | null {
    const entry = this.redoStackState().at(-1);
    if (!entry) return null;
    this.redoStackState.update((stack) => stack.slice(0, -1));
    this.undoStackState.update((stack) => capped([...stack, { ...entry, snapshot: current }]));
    return entry;
  }

  clearHistory(): void {
    this.undoStackState.set([]);
    this.redoStackState.set([]);
  }

  private cancelHighlightTimer(): void {
    this.stopHighlightTimer?.();
    this.stopHighlightTimer = null;
  }
}

function capped(stack: readonly HistoryEntry[]): readonly HistoryEntry[] {
  return stack.length > HISTORY_CAP ? stack.slice(stack.length - HISTORY_CAP) : stack;
}
