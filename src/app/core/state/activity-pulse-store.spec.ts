import { TestBed } from '@angular/core/testing';
import { FakeClock } from '../../../testing/fake-clock';
import { provideVgTestingCore, TEST_NOW } from '../../../testing/testing-providers';
import { ActivityPulseStore } from './activity-pulse-store';
import { CLOCK } from './clock';

let clock: FakeClock;

function setup() {
  TestBed.configureTestingModule({ providers: [provideVgTestingCore()] });
  clock = TestBed.inject(CLOCK) as FakeClock;
  return TestBed.inject(ActivityPulseStore);
}

const request = (tableIds: string[], extra: { delayMs?: number; summary?: string } = {}) => ({
  toolName: 'reposition_table',
  tableIds,
  summary: 'Agent · reposition_table → T5 (15.20m, 7.80m)',
  ...extra,
});

describe('ActivityPulseStore', () => {
  it('starts with no pulses and no toast', () => {
    const store = setup();
    expect(store.pulses()).toEqual([]);
    expect(store.latestToast()).toBeNull();
  });

  it('shows a pulse immediately that is still there at 1,799 ms and gone at 1,800 ms', () => {
    const store = setup();
    store.emit(request(['table_5']));
    expect(store.pulses()).toHaveLength(1);
    expect(store.pulses()[0]).toMatchObject({
      toolName: 'reposition_table',
      tableIds: ['table_5'],
      startedAt: TEST_NOW,
      expiresAt: TEST_NOW + 1_800,
    });

    clock.advance(1_799);
    expect(store.pulses()).toHaveLength(1);
    clock.advance(1);
    expect(store.pulses()).toEqual([]);
  });

  it('holds a delayed pulse back, then shows it for the full 1.8 s', () => {
    const store = setup();
    store.emit(request(['table_5'], { delayMs: 500 }));
    clock.advance(499);
    expect(store.pulses()).toEqual([]);
    clock.advance(1);
    expect(store.pulses()).toHaveLength(1);
    expect(store.pulses()[0]).toMatchObject({
      startedAt: TEST_NOW + 500,
      expiresAt: TEST_NOW + 2_300,
    });
    clock.advance(1_799);
    expect(store.pulses()).toHaveLength(1);
    clock.advance(1);
    expect(store.pulses()).toEqual([]);
  });

  it('tracks overlapping pulses on the same table independently', () => {
    const store = setup();
    store.emit(request(['table_5']));
    clock.advance(1_000);
    store.emit(request(['table_5']));
    expect(store.pulses()).toHaveLength(2);
    expect(new Set(store.pulses().map((p) => p.id)).size).toBe(2);

    clock.advance(800);
    expect(store.pulses()).toHaveLength(1);
    clock.advance(999);
    expect(store.pulses()).toHaveLength(1);
    clock.advance(1);
    expect(store.pulses()).toEqual([]);
  });

  it('staggers a sequence of pulses', () => {
    const store = setup();
    store.emit(request(['table_2'], { delayMs: 0 }));
    store.emit(request(['table_5'], { delayMs: 250 }));
    store.emit(request(['table_6'], { delayMs: 500 }));
    expect(store.pulses().map((p) => p.tableIds[0])).toEqual(['table_2']);
    clock.advance(250);
    expect(store.pulses().map((p) => p.tableIds[0])).toEqual(['table_2', 'table_5']);
    clock.advance(250);
    expect(store.pulses().map((p) => p.tableIds[0])).toEqual(['table_2', 'table_5', 'table_6']);
  });

  it('keeps the toast for 4,000 ms', () => {
    const store = setup();
    store.emit(request(['table_5']));
    expect(store.latestToast()).toMatchObject({
      toolName: 'reposition_table',
      summary: 'Agent · reposition_table → T5 (15.20m, 7.80m)',
      at: TEST_NOW,
    });
    clock.advance(3_999);
    expect(store.latestToast()).not.toBeNull();
    clock.advance(1);
    expect(store.latestToast()).toBeNull();
  });

  it('a newer toast replaces the old one and is not cut short by the old timer', () => {
    const store = setup();
    store.emit(request(['table_5'], { summary: 'first' }));
    clock.advance(3_000);
    store.emit(request(['table_6'], { summary: 'second' }));
    expect(store.latestToast()?.summary).toBe('second');
    clock.advance(1_000);
    expect(store.latestToast()?.summary).toBe('second');
    clock.advance(3_000);
    expect(store.latestToast()).toBeNull();
  });

  it('shows only a toast when no table is named, and falls back to the tool name', () => {
    const store = setup();
    store.emit({ toolName: 'inspect_venue_state', tableIds: [] });
    expect(store.pulses()).toEqual([]);
    expect(store.latestToast()?.summary).toBe('inspect_venue_state');
  });

  it('cancels every pending timer when destroyed, through the clock', () => {
    const store = setup();
    store.emit(request(['table_5'], { delayMs: 500 }));
    store.emit(request(['table_6']));
    expect(clock.activeTimerCount).toBeGreaterThan(0);
    TestBed.resetTestingModule();
    expect(clock.activeTimerCount).toBe(0);
    clock.advance(5_000);
    expect(store.pulses().map((p) => p.tableIds[0])).toEqual(['table_6']);
  });
});
