import type { TableNode } from './venue';

/** The table code before the separator: `T5 · Sponsors` → `T5`. */
export const shortLabel = (table: Pick<TableNode, 'label'>): string => table.label.split(' · ')[0];

/** The count and the word, with an `s` unless the count is 1: `plural(3, 'guest')` → `3 guests`. */
export const plural = (n: number, word: string): string => `${n} ${n === 1 ? word : `${word}s`}`;

/** Rounds to one decimal place, for latencies in milliseconds. */
export const round1 = (value: number): number => Math.round(value * 10) / 10;

/** A plain object (not `null` and not an array). */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
