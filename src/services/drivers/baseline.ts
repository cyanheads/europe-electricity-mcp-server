/**
 * @fileoverview What is usual for a zone: the same clock times on the days of the same kind, among the 28 days before.
 * @module services/drivers/baseline
 */

import {
  type DriverField,
  type DriverSeries,
  type Figures,
  figuresOf,
} from '@/services/drivers/build-drivers.js';
import { aggregate, onGrid } from '@/services/series/aggregate.js';
import { formatLocal, fromLocal, toLocal } from '@/services/time/zones.js';
import type { Span, Timeline } from '@/services/types.js';

const DAY = 86_400;
const DAYS_BEFORE = 28;

/** The days before a market day, and those of its own kind among them. Days are local midnights, as the zone's clock shows them. */
export interface Baseline {
  isWeekend: boolean;
  likeDays: readonly number[];
  /** All 28 days. */
  span: Span;
}

/**
 * Demand on a Saturday or Sunday is some 15% below that of a working day, so a working day is held against Mondays to
 * Fridays and a weekend day against weekends. Public holidays aren't known and count as the day of the week they fall on.
 */
export function baselineOf(day: Span, zone: string): Baseline {
  const today = Math.floor(toLocal(day.from, zone) / DAY) * DAY;
  const before = Array.from({ length: DAYS_BEFORE }, (_, i) => today - (DAYS_BEFORE - i) * DAY);
  return {
    isWeekend: isWeekend(today),
    likeDays: before.filter((each) => isWeekend(each) === isWeekend(today)),
    span: { from: fromLocal(today - DAYS_BEFORE * DAY, zone), to: day.from },
  };
}

/** Means over the like days, and over how many of them each one is. */
export interface Usual {
  days: Partial<Record<DriverField, number>>;
  figures: Figures;
}

/**
 * Each series over the clock times of `cells` on the like days. A day counts for a series when it has a value at all of
 * them, so days without data make a mean of fewer days and never a lower one.
 */
export function usualOver(
  series: DriverSeries,
  cells: Timeline,
  { likeDays }: Baseline,
  zone: string,
): Usual {
  // On a day with 25 hours one clock time comes twice, and counts once here.
  const clock = new Map(
    Array.from(cells.start, (at, i) => [toLocal(at, zone) % DAY, cells.minutes[i] as number]),
  );
  const grids = likeDays.map((midnight) => {
    // A clock time that the change to summer time skips doesn't exist on that day.
    const times = [...clock].filter(([time]) => {
      const local = midnight + time;
      return toLocal(fromLocal(local, zone), zone) === local;
    });
    const start = Float64Array.from(times, ([time]) => fromLocal(midnight + time, zone));
    const minutes = Uint16Array.from(times, ([, length]) => length);
    return { start, minutes, value: new Float64Array(times.length) };
  });

  const days: Usual['days'] = {};
  const figures = figuresOf(series, (t, field) => {
    let sum = 0;
    let minutes = 0;
    let counted = 0;
    for (const grid of grids) {
      const values = onGrid(t, grid);
      if (values.length === 0 || values.some(Number.isNaN)) continue;
      for (const [i, value] of values.entries()) {
        sum += value * (grid.minutes[i] as number);
        minutes += grid.minutes[i] as number;
      }
      counted++;
    }
    if (counted > 0) days[field] = counted;
    return sum / minutes;
  });
  return { days, figures };
}

/** The newest of the 28 days with a price below 0, and the days after it that can't be told about: some of their prices are missing. */
export function lastNegativeDay(
  price: Timeline,
  zone: string,
): { date: string | null; unknown: string[] } {
  const { absent, min, start } = aggregate(price, 'day', zone);
  const dateOf = (i: number) => formatLocal(start[i] as number, zone).slice(0, 10);
  const last = min.findLastIndex((lowest) => lowest < 0);
  const unknown = Array.from(start.keys()).filter((i) => i > last && (absent[i] as number) > 0);
  return { date: last < 0 ? null : dateOf(last), unknown: unknown.map(dateOf) };
}

/** Whether a local day is a Saturday or Sunday. */
function isWeekend(midnight: number): boolean {
  return new Date(midnight * 1000).getUTCDay() % 6 === 0;
}
