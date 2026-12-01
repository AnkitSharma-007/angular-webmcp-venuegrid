import type { Clock } from '../app/core/state/clock';

interface FakeTimer {
  interval: number;
  nextAt: number;
  callback: () => void;
  active: boolean;
  /** Fires once and then stops (`after`). */
  once: boolean;
}

/** Deterministic `Clock`: time moves only through `advance`, which fires due timers in order. */
export class FakeClock implements Clock {
  private current: number;
  private readonly timers: FakeTimer[] = [];

  constructor(start = 0) {
    this.current = start;
  }

  now(): number {
    return this.current;
  }

  every(ms: number, callback: () => void): () => void {
    if (!(ms > 0)) throw new Error('FakeClock.every needs a positive interval.');
    return this.add({
      interval: ms,
      nextAt: this.current + ms,
      callback,
      active: true,
      once: false,
    });
  }

  after(ms: number, callback: () => void): () => void {
    if (!(ms >= 0)) throw new Error('FakeClock.after needs a delay of 0 or more.');
    return this.add({ interval: 0, nextAt: this.current + ms, callback, active: true, once: true });
  }

  private add(timer: FakeTimer): () => void {
    this.timers.push(timer);
    return () => {
      timer.active = false;
    };
  }

  /** Moves time forward by `ms`; every timer due on the way fires, earliest first. */
  advance(ms: number): void {
    const target = this.current + ms;
    for (;;) {
      let due: FakeTimer | undefined;
      for (const timer of this.timers) {
        if (timer.active && timer.nextAt <= target && (!due || timer.nextAt < due.nextAt))
          due = timer;
      }
      if (!due) break;
      this.current = due.nextAt;
      if (due.once) due.active = false;
      else due.nextAt += due.interval;
      due.callback();
    }
    this.current = target;
  }

  /** Number of timers that are still running. */
  get activeTimerCount(): number {
    return this.timers.filter((t) => t.active).length;
  }
}
