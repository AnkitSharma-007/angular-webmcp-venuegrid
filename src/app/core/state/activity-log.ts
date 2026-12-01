import { Service, inject, signal } from '@angular/core';
import type { Actor } from '../domain/access-policy';
import { CLOCK, ID_FACTORY } from './clock';

export const ACTIVITY_LOG_CAP = 100;

export interface ActivityEntry {
  id: string;
  /** Epoch milliseconds. */
  at: number;
  actor: Actor;
  /** Plain-language summary with units, e.g. `Moved T5 to 15.20m, 7.80m`. */
  label: string;
  detail?: string;
  /** True when the change sits in the shared undo history; false for undo/redo, resets and pin toggles. */
  undoable: boolean;
}

/** In-memory timeline of every layout change, human and agent alike. Newest first, never persisted. */
@Service()
export class ActivityLog {
  private readonly clock = inject(CLOCK);
  private readonly ids = inject(ID_FACTORY);
  private readonly entriesState = signal<readonly ActivityEntry[]>([]);

  readonly entries = this.entriesState.asReadonly();

  append(entry: Omit<ActivityEntry, 'id' | 'at'>): ActivityEntry {
    // The generated id and time come last, so nothing in `entry` can replace them.
    const created: ActivityEntry = { ...entry, id: this.ids.next('act'), at: this.clock.now() };
    this.entriesState.update((all) => [created, ...all].slice(0, ACTIVITY_LOG_CAP));
    return created;
  }
}
