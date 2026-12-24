/**
 * @fileoverview Summary figures over published intervals (R6, R8).
 * @module services/series/stats
 */

import type { Span, Timeline } from '@/services/types.js';

/** Figures over the intervals that have a value. The mean is weighted by time, and energy in MWh is `mean * hours`. */
export interface Stats {
  hours: number;
  intervals: number;
  /** The first interval with the highest value. */
  max: { start: number; value: number };
  mean: number;
  /** The first interval with the lowest value. */
  min: { start: number; value: number };
  negativeHours: number;
  negativeIntervals: number;
}

/** Null when no interval has a value. */
export function statsOf(t: Timeline): Stats | null {
  let min: Stats['min'] | undefined;
  let max: Stats['max'] | undefined;
  let sum = 0;
  let minutes = 0;
  let intervals = 0;
  let negativeMinutes = 0;
  let negativeIntervals = 0;
  for (const [i, value] of t.value.entries()) {
    if (Number.isNaN(value)) continue;
    const start = t.start[i] as number;
    const length = t.minutes[i] as number;
    if (!min || value < min.value) min = { start, value };
    if (!max || value > max.value) max = { start, value };
    sum += value * length;
    minutes += length;
    intervals++;
    if (value < 0) {
      negativeMinutes += length;
      negativeIntervals++;
    }
  }
  if (!min || !max) return null;
  return {
    min,
    max,
    mean: sum / minutes,
    hours: minutes / 60,
    intervals,
    negativeIntervals,
    negativeHours: negativeMinutes / 60,
  };
}

/** Stretches of consecutive intervals below 0. An interval without a value ends one. */
export function negativeSpans(t: Timeline): Span[] {
  const spans: Span[] = [];
  for (const [i, value] of t.value.entries()) {
    if (!(value < 0)) continue;
    const from = t.start[i] as number;
    const to = from + (t.minutes[i] as number) * 60;
    const last = spans.at(-1);
    if (last?.to === from) last.to = to;
    else spans.push({ from, to });
  }
  return spans;
}
