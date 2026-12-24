/**
 * @fileoverview Stored series and times in a form a test can write down.
 * @module tests/helpers/stored-values
 */

import type { StoredSeries } from '@/services/types.js';

const DAY_SECONDS = 86_400;

/** Epoch seconds of a UTC time: `2026-07-07 09:45`, or a date alone. */
export function utc(time: string): number {
  const ms = Date.parse(`${time.replace(' ', 'T')}${time.includes(' ') ? 'Z' : 'T00:00Z'}`);
  if (Number.isNaN(ms)) throw new Error(`Unreadable time: ${time}`);
  return ms / 1000;
}

/** The published values of a series by the UTC start of their interval: `{ '2026-07-07 09:45': -3.65 }`. */
export function valuesOf(series: Pick<StoredSeries, 'days' | 'minutes'>): Record<string, number> {
  const values: Record<string, number> = {};
  for (const [day, stored] of [...series.days].sort(([a], [b]) => a - b)) {
    if (stored.length !== 1440 / series.minutes)
      throw new Error(`A day of ${stored.length} values`);
    for (const [slot, value] of stored.entries()) {
      const start = new Date((day * DAY_SECONDS + slot * series.minutes * 60) * 1000);
      if (!Number.isNaN(value)) values[start.toISOString().slice(0, 16).replace('T', ' ')] = value;
    }
  }
  return values;
}

/** A series with its days as `valuesOf()` gives them, and without the fields that are null. */
export function plain({ days, ...series }: StoredSeries): Record<string, unknown> {
  const named = Object.entries(series).filter(([, value]) => value !== null);
  return { ...Object.fromEntries(named), values: valuesOf({ days, minutes: series.minutes }) };
}
