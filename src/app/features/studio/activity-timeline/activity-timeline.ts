import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { MatButton } from '@angular/material/button';
import type { Actor } from '../../../core/domain/access-policy';
import { ActivityLog, type ActivityEntry } from '../../../core/state/activity-log';
import { CLOCK } from '../../../core/state/clock';
import { FloorPlanStore } from '../../../core/state/floor-plan-store';
import { StudioCommands } from '../../../core/state/studio-commands';

/** How often the relative times (`2 min ago`) are recomputed. */
export const TIMELINE_REFRESH_MS = 30_000;

const UNDID_PREFIX = 'Undid: ';
const REDID_PREFIX = 'Redid: ';

const ACTOR_LABEL: Readonly<Record<Actor, string>> = {
  human: 'You',
  agent: 'Agent',
  simulator: 'Simulator',
};

interface TimelineRow {
  id: string;
  actor: Actor;
  actorLabel: string;
  label: string;
  detail: string | undefined;
  when: string;
  isUndone: boolean;
  canUndo: boolean;
}

/** `just now`, `2 min ago`, `3 h ago`, `2 d ago`. A clock that ran backwards reads as `just now`. */
export function relativeTime(at: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

/**
 * Replays the log oldest to newest to find which entries are still in effect. A change pushes onto
 * the stack, `Undid:` pops it (the entry is now undone) and `Redid:` brings it back. The caller
 * compares the result with the real undo stack, so a reset or the history cap never offers an Undo
 * that would act on a different step.
 */
function replay(entriesNewestFirst: readonly ActivityEntry[]): {
  inEffect: string[];
  undone: Set<string>;
} {
  const inEffect: string[] = [];
  const undone = new Set<string>();
  const redoable: string[] = [];
  for (const entry of [...entriesNewestFirst].reverse()) {
    if (entry.undoable) {
      inEffect.push(entry.id);
      // A new change ends any chance to redo, but the undone entries stay marked as undone.
      redoable.length = 0;
    } else if (entry.label.startsWith(UNDID_PREFIX)) {
      const id = inEffect.pop();
      if (id !== undefined) {
        undone.add(id);
        redoable.push(id);
      }
    } else if (entry.label.startsWith(REDID_PREFIX)) {
      const id = redoable.pop();
      if (id !== undefined) {
        undone.delete(id);
        inEffect.push(id);
      }
    }
  }
  return { inEffect, undone };
}

/**
 * Everything that changed the floor, newest first. People and agents share this one list (D13), and
 * the newest change that can still be undone carries an Undo button.
 */
@Component({
  selector: 'vg-activity-timeline',
  imports: [MatButton],
  templateUrl: './activity-timeline.html',
  styleUrl: './activity-timeline.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ActivityTimeline {
  private readonly log = inject(ActivityLog);
  private readonly floorPlan = inject(FloorPlanStore);
  private readonly commands = inject(StudioCommands);
  private readonly clock = inject(CLOCK);

  private readonly now = signal(this.clock.now());

  protected readonly rows = computed<TimelineRow[]>(() => {
    const entries = this.log.entries();
    const { inEffect, undone } = replay(entries);
    const now = this.now();
    const undoTarget = this.floorPlan.canUndo() ? (inEffect.at(-1) ?? null) : null;
    return entries.map((entry) => ({
      id: entry.id,
      actor: entry.actor,
      actorLabel: ACTOR_LABEL[entry.actor],
      label: entry.label,
      detail: entry.detail,
      when: relativeTime(entry.at, now),
      isUndone: undone.has(entry.id),
      canUndo: entry.id === undoTarget,
    }));
  });

  constructor() {
    const stop = this.clock.every(TIMELINE_REFRESH_MS, () => this.now.set(this.clock.now()));
    inject(DestroyRef).onDestroy(stop);
  }

  protected undo(): void {
    this.commands.undo('human');
  }
}
