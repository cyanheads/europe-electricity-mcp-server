/**
 * @fileoverview Energy lost to outages on each local day (R17).
 * @module services/outages/by-day
 */

import { roundPower } from '@/services/rounding.js';
import { bucketEnd, formatLocal } from '@/services/time/zones.js';
import type { DayLoss, Span } from '@/services/types.js';

const HOUR = 3600;

/** What one unit lost inside a window. */
export interface WindowLoss {
  /** MW over time, in order and without overlaps. */
  lost: readonly (Span & { mw: number })[];
  window: Span;
  /** The clock its days are in. */
  zone: string;
}

/** A local day, or the part of it that lies in a window, with the energy lost on it. */
interface Day extends Span {
  date: string;
  mwh: number;
}

/** One entry for each date of the windows, in order: 0 where nothing was lost. Units in several zones share the dates. */
export function lossByDay(losses: readonly WindowLoss[]): DayLoss[] {
  // Thousands of units share a few clocks, so each one's midnights are worked out once.
  const calendars = new Map<string, Day[]>();
  for (const { lost, window, zone } of losses) {
    const key = `${zone} ${window.from} ${window.to}`;
    const days = calendars.get(key) ?? daysOf(window, zone);
    calendars.set(key, days);
    let first = 0;
    for (const step of lost) {
      while ((days[first]?.to ?? Infinity) <= step.from) first++;
      for (const day of days.slice(first)) {
        if (day.from >= step.to) break;
        const seconds = Math.min(day.to, step.to) - Math.max(day.from, step.from);
        day.mwh += (step.mw * seconds) / HOUR;
      }
    }
  }
  const byDate = new Map<string, number>();
  for (const { date, mwh } of [...calendars.values()].flat()) {
    byDate.set(date, (byDate.get(date) ?? 0) + mwh);
  }
  return [...byDate]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([date, mwh]) => ({ date, unavailable_mwh: roundPower(mwh) }));
}

function daysOf({ from, to }: Span, zone: string): Day[] {
  const days: Day[] = [];
  for (let start = from; start < to; ) {
    const end = Math.min(bucketEnd(start, 'day', zone), to);
    days.push({ date: formatLocal(start, zone).slice(0, 10), from: start, to: end, mwh: 0 });
    start = end;
  }
  return days;
}
