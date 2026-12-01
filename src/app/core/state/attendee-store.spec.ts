import { TestBed } from '@angular/core/testing';
import { MemoryStorage } from '../../../testing/memory-storage';
import { provideVgTestingCore } from '../../../testing/testing-providers';
import type { Attendee, PairingRule } from '../domain/attendee';
import { STORAGE_KEYS } from './app-storage';
import { AttendeeStore } from './attendee-store';

function setup(storage = new MemoryStorage()) {
  TestBed.configureTestingModule({ providers: [provideVgTestingCore({ storage })] });
  return { storage, store: TestBed.inject(AttendeeStore) };
}

const newcomer: Attendee = {
  id: 'att_25',
  firstName: 'Nia',
  lastName: 'Adeyemi',
  company: 'Lumen Labs',
  role: 'Designer',
  isVip: false,
  dietaryOption: 'none',
  tags: [],
  tableId: null,
  pinned: false,
};

describe('AttendeeStore', () => {
  it('starts from the seed roster and rules', () => {
    const { store } = setup();
    expect(store.attendees()).toHaveLength(24);
    expect(store.rules().map((r) => r.id)).toEqual(['rule_01', 'rule_02', 'rule_03']);
  });

  it('derives occupancy, the unassigned list and the id lookup', () => {
    const { store } = setup();
    expect(store.occupancy().get('table_1')).toHaveLength(7);
    expect(
      store
        .occupancy()
        .get('table_6')
        ?.map((a) => a.id),
    ).toEqual(['att_20', 'att_21']);
    expect(store.occupancy().has('table_9')).toBe(false);
    expect(store.unassigned().map((a) => a.id)).toEqual(['att_22', 'att_23', 'att_24']);
    expect(store.byId().get('att_09')?.firstName).toBe('Rohan');
  });

  it('updates the derived views when seating changes', () => {
    const { store } = setup();
    store.setAttendees(
      store.attendees().map((a) => (a.id === 'att_22' ? { ...a, tableId: 'table_2' } : a)),
    );
    expect(store.unassigned()).toHaveLength(2);
    expect(store.occupancy().get('table_2')).toHaveLength(5);
  });

  it('adds an attendee and a rule', () => {
    const { store } = setup();
    const rule: PairingRule = {
      id: 'rule_04',
      type: 'keep_apart',
      attendeeIds: ['att_25', 'att_04'],
      reason: 'Test',
    };
    store.addAttendee(newcomer);
    store.addRule(rule);
    expect(store.attendees()).toHaveLength(25);
    expect(store.byId().get('att_25')).toEqual(newcomer);
    expect(store.unassigned()).toHaveLength(4);
    expect(store.rules().at(-1)).toEqual(rule);
  });

  it('replaces the rules', () => {
    const { store } = setup();
    store.setRules([]);
    expect(store.rules()).toEqual([]);
  });

  it('persists the roster and rules after a tick', () => {
    const { store, storage } = setup();
    store.addAttendee(newcomer);
    TestBed.tick();
    const saved = JSON.parse(storage.snapshot()[STORAGE_KEYS.attendees]);
    expect(saved.attendees).toHaveLength(25);
    expect(saved.rules).toHaveLength(3);
  });

  it('reloads a stored roster', () => {
    const storage = new MemoryStorage({
      [STORAGE_KEYS.attendees]: JSON.stringify({ attendees: [newcomer], rules: [] }),
    });
    const { store } = setup(storage);
    expect(store.attendees()).toEqual([newcomer]);
    expect(store.rules()).toEqual([]);
  });

  it('keeps every valid attendee, drops rules that name a dropped one, and backs up the original', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const partner: Attendee = { ...newcomer, id: 'att_27', firstName: 'Ola' };
    const broken = { ...newcomer, id: 'att_26', dietaryOption: 'carnivore' };
    const rules: PairingRule[] = [
      { id: 'rule_k', type: 'keep_apart', attendeeIds: ['att_25', 'att_26'], reason: '' },
      { id: 'rule_t', type: 'seat_together', attendeeIds: ['att_25', 'att_27'], reason: '' },
    ];
    const raw = JSON.stringify({ attendees: [newcomer, broken, partner], rules });
    const { store, storage } = setup(new MemoryStorage({ [STORAGE_KEYS.attendees]: raw }));
    TestBed.tick();

    expect(store.attendees()).toEqual([newcomer, partner]);
    expect(store.rules().map((r) => r.id)).toEqual(['rule_t']);
    expect(JSON.parse(storage.snapshot()[STORAGE_KEYS.backup])[STORAGE_KEYS.attendees].raw).toBe(
      raw,
    );
    warn.mockRestore();
  });

  it('falls back to the seed when the stored roster is invalid', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const storage = new MemoryStorage({
      [STORAGE_KEYS.attendees]: '{"attendees":[{"id":"x"}],"rules":[]}',
    });
    const { store } = setup(storage);
    expect(store.attendees()).toHaveLength(24);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
