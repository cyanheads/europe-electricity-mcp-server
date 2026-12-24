/**
 * @fileoverview Stored series and timelines from literal values.
 * @module tests/services/series/series-of
 */

import type { StoredSeries, Timeline } from '@/services/types.js';

const DAY = 86_400;

/** Epoch seconds of a time such as `2026-07-07T10:00Z`. */
export function sec(time: string): number {
  const at = Date.parse(time) / 1000;
  if (Number.isNaN(at)) throw new Error(`Unreadable time: ${time}`);
  return at;
}

/** Consecutive values from `start`. `null` is an interval without a value. */
export interface SeriesSpec {
  area?: string;
  column?: string;
  currency?: string;
  item?: string;
  minutes: number;
  start: string;
  values: readonly (number | null)[];
}

/** A series as the cache returns it: one array for each UTC day with a value, NaN where none is published. */
export function seriesOf(spec: SeriesSpec): StoredSeries {
  const { minutes, start, values } = spec;
  const days = new Map<number, Float64Array>();
  for (const [i, value] of values.entries()) {
    if (value === null) continue;
    const at = sec(start) + i * minutes * 60;
    const day = Math.floor(at / DAY);
    const own = days.get(day) ?? new Float64Array(1440 / minutes).fill(Number.NaN);
    own[(at - day * DAY) / 60 / minutes] = value;
    days.set(day, own);
  }
  return {
    area: spec.area ?? '10Y1001A1001A82H',
    column: spec.column ?? 'price',
    currency: spec.currency ?? null,
    days,
    item: spec.item ?? null,
    label: null,
    minutes,
    partner: null,
  };
}

/** Consecutive intervals from `start`, each of the given length or of its own. */
export function timelineOf(
  start: string,
  minutes: number | readonly number[],
  values: readonly (number | null)[],
): Timeline {
  const lengths = values.map((_, i) => (typeof minutes === 'number' ? minutes : minutes[i]) ?? 0);
  let at = sec(start);
  const starts = lengths.map((length) => {
    const own = at;
    at += length * 60;
    return own;
  });
  return {
    minutes: Uint16Array.from(lengths),
    start: Float64Array.from(starts),
    value: Float64Array.from(values, (value) => value ?? Number.NaN),
  };
}

/** Values of a timeline or a column of it, with `null` for NaN, so that a test can state them as a list. */
export function listed(values: ArrayLike<number>): (number | null)[] {
  return Array.from(values, (value) => (Number.isNaN(value) ? null : value));
}
