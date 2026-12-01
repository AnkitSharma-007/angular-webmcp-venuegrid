import { InjectionToken, inject } from '@angular/core';

/** Time seam: specs replace it with `FakeClock` so nothing ever waits in real time. */
export interface Clock {
  /** Epoch milliseconds. */
  now(): number;
  /** Calls `callback` every `ms` milliseconds; the returned function stops it. */
  every(ms: number, callback: () => void): () => void;
  /** Calls `callback` once, `ms` milliseconds from now; the returned function cancels it. */
  after(ms: number, callback: () => void): () => void;
}

export class SystemClock implements Clock {
  now(): number {
    return Date.now();
  }

  every(ms: number, callback: () => void): () => void {
    const handle = setInterval(callback, ms);
    return () => clearInterval(handle);
  }

  after(ms: number, callback: () => void): () => void {
    const handle = setTimeout(callback, ms);
    return () => clearTimeout(handle);
  }
}

export const CLOCK = new InjectionToken<Clock>('CLOCK', {
  providedIn: 'root',
  factory: () => new SystemClock(),
});

export interface IdFactory {
  /** `${prefix}_${base36 time}_${counter}`, unique within one factory instance. */
  next(prefix: string): string;
}

export class TimedIdFactory implements IdFactory {
  private counter = 0;

  constructor(private readonly clock: Clock) {}

  next(prefix: string): string {
    this.counter += 1;
    return `${prefix}_${this.clock.now().toString(36)}_${this.counter}`;
  }
}

export const ID_FACTORY = new InjectionToken<IdFactory>('ID_FACTORY', {
  providedIn: 'root',
  factory: () => new TimedIdFactory(inject(CLOCK)),
});
