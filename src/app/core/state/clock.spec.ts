import { TestBed } from '@angular/core/testing';
import { FakeClock } from '../../../testing/fake-clock';
import { MemoryStorage } from '../../../testing/memory-storage';
import { TEST_NOW, provideVgTestingCore } from '../../../testing/testing-providers';
import { KEY_VALUE_STORAGE } from './app-storage';
import { CLOCK, ID_FACTORY, SystemClock, TimedIdFactory } from './clock';

describe('FakeClock', () => {
  it('starts at the given time and only moves through advance', () => {
    const clock = new FakeClock(1_000);
    expect(clock.now()).toBe(1_000);
    clock.advance(250);
    expect(clock.now()).toBe(1_250);
  });

  it('fires every callback once per elapsed interval', () => {
    const clock = new FakeClock();
    const tick = vi.fn();
    clock.every(1_000, tick);
    clock.advance(999);
    expect(tick).not.toHaveBeenCalled();
    clock.advance(1);
    expect(tick).toHaveBeenCalledTimes(1);
    clock.advance(3_000);
    expect(tick).toHaveBeenCalledTimes(4);
  });

  it('shows the due time inside each callback and the target time afterwards', () => {
    const clock = new FakeClock(10);
    const seen: number[] = [];
    clock.every(100, () => seen.push(clock.now()));
    clock.advance(350);
    expect(seen).toEqual([110, 210, 310]);
    expect(clock.now()).toBe(360);
  });

  it('fires several timers in time order, ties in registration order', () => {
    const clock = new FakeClock();
    const order: string[] = [];
    clock.every(300, () => order.push('slow'));
    clock.every(100, () => order.push('fast'));
    clock.every(300, () => order.push('slow-2'));
    clock.advance(600);
    // t=100 fast, 200 fast, 300 slow + fast + slow-2 (registration order), 400 fast, 500 fast, 600 all three.
    expect(order).toEqual([
      'fast',
      'fast',
      'slow',
      'fast',
      'slow-2',
      'fast',
      'fast',
      'slow',
      'fast',
      'slow-2',
    ]);
  });

  it('stops a timer with the returned function', () => {
    const clock = new FakeClock();
    const tick = vi.fn();
    const stop = clock.every(10, tick);
    clock.advance(25);
    stop();
    clock.advance(100);
    expect(tick).toHaveBeenCalledTimes(2);
    expect(clock.activeTimerCount).toBe(0);
  });

  it('lets a callback stop its own timer mid-advance', () => {
    const clock = new FakeClock();
    let count = 0;
    const stop = clock.every(10, () => {
      count += 1;
      if (count === 2) stop();
    });
    clock.advance(100);
    expect(count).toBe(2);
  });

  it('rejects a non-positive interval', () => {
    expect(() => new FakeClock().every(0, () => undefined)).toThrow();
  });

  it('fires an after() callback once, at its due time', () => {
    const clock = new FakeClock(10);
    const seen: number[] = [];
    clock.after(100, () => seen.push(clock.now()));
    clock.advance(99);
    expect(seen).toEqual([]);
    clock.advance(500);
    expect(seen).toEqual([110]);
    expect(clock.activeTimerCount).toBe(0);
  });

  it('cancels an after() callback with the returned function', () => {
    const clock = new FakeClock();
    const fire = vi.fn();
    const cancel = clock.after(50, fire);
    cancel();
    clock.advance(100);
    expect(fire).not.toHaveBeenCalled();
  });

  it('runs after() and every() timers in time order', () => {
    const clock = new FakeClock();
    const order: string[] = [];
    clock.every(100, () => order.push('tick'));
    clock.after(150, () => order.push('once'));
    clock.advance(200);
    expect(order).toEqual(['tick', 'once', 'tick']);
  });

  it('rejects a negative delay', () => {
    expect(() => new FakeClock().after(-1, () => undefined)).toThrow();
  });
});

describe('SystemClock', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads Date.now and runs intervals until stopped', () => {
    vi.useFakeTimers();
    vi.setSystemTime(5_000);
    const clock = new SystemClock();
    expect(clock.now()).toBe(5_000);

    const tick = vi.fn();
    const stop = clock.every(1_000, tick);
    vi.advanceTimersByTime(3_000);
    expect(tick).toHaveBeenCalledTimes(3);
    stop();
    vi.advanceTimersByTime(3_000);
    expect(tick).toHaveBeenCalledTimes(3);
  });

  it('runs an after() callback once, unless it is cancelled first', () => {
    vi.useFakeTimers();
    const clock = new SystemClock();
    const fire = vi.fn();
    clock.after(1_000, fire);
    const cancelled = vi.fn();
    clock.after(1_000, cancelled)();
    vi.advanceTimersByTime(5_000);
    expect(fire).toHaveBeenCalledTimes(1);
    expect(cancelled).not.toHaveBeenCalled();
  });

  it('is the default CLOCK', () => {
    expect(TestBed.inject(CLOCK)).toBeInstanceOf(SystemClock);
  });
});

describe('ID_FACTORY', () => {
  it('builds prefix_base36time_counter ids', () => {
    const ids = new TimedIdFactory(new FakeClock(36 * 36));
    expect(ids.next('rule')).toBe('rule_100_1');
    expect(ids.next('rule')).toBe('rule_100_2');
    expect(ids.next('audit')).toBe('audit_100_3');
  });

  it('stays unique within one millisecond and follows the clock', () => {
    const clock = new FakeClock(1_000);
    const ids = new TimedIdFactory(clock);
    const first = ids.next('x');
    clock.advance(1);
    expect(new Set([first, ids.next('x'), ids.next('x')]).size).toBe(3);
  });

  it('is built from the injected CLOCK by default', () => {
    TestBed.configureTestingModule({ providers: [provideVgTestingCore({ now: 36 })] });
    expect(TestBed.inject(ID_FACTORY).next('t')).toBe('t_10_1');
  });
});

describe('provideVgTestingCore', () => {
  it('provides a FakeClock at TEST_NOW and an empty MemoryStorage by default', () => {
    TestBed.configureTestingModule({ providers: [provideVgTestingCore()] });
    const clock = TestBed.inject(CLOCK);
    expect(clock).toBeInstanceOf(FakeClock);
    expect(clock.now()).toBe(TEST_NOW);
    expect(TestBed.inject(KEY_VALUE_STORAGE)).toBeInstanceOf(MemoryStorage);
  });

  it('accepts a start time and a storage double', () => {
    const storage = new MemoryStorage({ a: '1' });
    TestBed.configureTestingModule({ providers: [provideVgTestingCore({ now: 42, storage })] });
    expect(TestBed.inject(CLOCK).now()).toBe(42);
    expect(TestBed.inject(KEY_VALUE_STORAGE)).toBe(storage);
  });
});
