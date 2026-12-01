import { Service, computed, effect, inject, signal } from '@angular/core';
import type { Attendee, PairingRule } from '../domain/attendee';
import { AttendeeStateSchema, salvageAttendeeState } from '../domain/persisted-state';
import { AppStorage, STORAGE_KEYS } from './app-storage';
import { CLOCK } from './clock';
import { createSeedScenario } from './seed-scenario';

/**
 * State container for the roster and the pairing rules. It never injects another store;
 * `StudioCommands` is the only writer for seating changes.
 */
@Service()
export class AttendeeStore {
  private readonly storage = inject(AppStorage);
  private readonly clock = inject(CLOCK);

  private readonly attendeesState = signal<readonly Attendee[]>([]);
  private readonly rulesState = signal<readonly PairingRule[]>([]);

  readonly attendees = this.attendeesState.asReadonly();
  readonly rules = this.rulesState.asReadonly();

  /** Seated attendees per table id. Tables nobody sits at have no entry. */
  readonly occupancy = computed(() => {
    const byTable = new Map<string, Attendee[]>();
    for (const attendee of this.attendeesState()) {
      if (attendee.tableId === null) continue;
      const seated = byTable.get(attendee.tableId);
      if (seated) seated.push(attendee);
      else byTable.set(attendee.tableId, [attendee]);
    }
    return byTable;
  });

  readonly unassigned = computed(() => this.attendeesState().filter((a) => a.tableId === null));
  readonly byId = computed(() => new Map(this.attendeesState().map((a) => [a.id, a])));

  constructor() {
    const seed = createSeedScenario(this.clock.now());
    // A roster that fails its schema keeps every valid attendee; the seed is used only when nothing can be.
    const stored = this.storage.read(
      STORAGE_KEYS.attendees,
      AttendeeStateSchema,
      { attendees: seed.attendees, rules: seed.rules },
      salvageAttendeeState,
    );
    this.attendeesState.set(stored.attendees);
    this.rulesState.set(stored.rules);

    effect(() => {
      this.storage.write(STORAGE_KEYS.attendees, {
        attendees: this.attendeesState(),
        rules: this.rulesState(),
      });
    });
  }

  setAttendees(attendees: readonly Attendee[]): void {
    this.attendeesState.set(attendees);
  }

  setRules(rules: readonly PairingRule[]): void {
    this.rulesState.set(rules);
  }

  addAttendee(attendee: Attendee): void {
    this.attendeesState.update((all) => [...all, attendee]);
  }

  addRule(rule: PairingRule): void {
    this.rulesState.update((all) => [...all, rule]);
  }
}
