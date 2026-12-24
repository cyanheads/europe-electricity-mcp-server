/**
 * @fileoverview Time-weighted means over coarser rows, and onto another series' intervals (R6).
 * @module services/series/aggregate
 */

import { bucketEnd } from '@/services/time/zones.js';
import type { Buckets, Resolution, Timeline } from '@/services/types.js';

const HOUR = 3600;

/**
 * The value of `t` over each interval of `grid`, weighted by time. NaN where `t` doesn't cover the whole interval: a mean of
 * the rest would hide the gap, and the result has no place to say so.
 */
export function onGrid(t: Timeline, grid: Timeline): Float64Array {
  const cells = reduceInto(t, grid.start, endsOf(grid));
  return cells.mean.map((mean, i) =>
    cells.seconds[i] === (grid.minutes[i] as number) * 60 ? mean : Number.NaN,
  );
}

/**
 * Every bucket of the window in local time, also the empty ones. `native` keeps one bucket per interval. The first and last
 * bucket are cut at the window's ends, so `start` and `end` always bound what the figures cover. `mean` is over the
 * intervals with a value; `absent` counts the others.
 */
export function aggregate(t: Timeline, to: Resolution, zone: string): Buckets {
  const ends = endsOf(t);
  if (to === 'native') return reduceInto(t, t.start, ends);

  const starts: number[] = [];
  const stops: number[] = [];
  const windowEnd = ends.at(-1) ?? 0;
  for (let from = t.start[0] ?? windowEnd; from < windowEnd; from = stops.at(-1) ?? windowEnd) {
    starts.push(from);
    stops.push(Math.min(bucketEnd(from, to, zone), windowEnd));
  }
  return reduceInto(t, Float64Array.from(starts), Float64Array.from(stops));
}

/** Whether rows of this size say how much time or energy they come to. Up to an hour, their mean in MW already does. */
export function isLongerThanHour(to: Resolution): boolean {
  return to === 'day' || to === 'week' || to === 'month';
}

/** The MWh of each bucket of a series in MW, over its intervals with a value. NaN in a bucket without any. */
export function energyOfBuckets({ mean, seconds }: Buckets): Float64Array {
  return mean.map((mw, i) => (mw * (seconds[i] as number)) / HOUR);
}

function endsOf(t: Timeline): Float64Array {
  return t.start.map((start, i) => start + (t.minutes[i] as number) * 60);
}

/** Reduces `t` into stretches of time that are in order and don't overlap. */
function reduceInto(t: Timeline, start: Float64Array, end: Float64Array): Buckets {
  const size = start.length;
  const into = {
    start,
    end,
    mean: new Float64Array(size).fill(Number.NaN),
    min: new Float64Array(size).fill(Number.NaN),
    max: new Float64Array(size).fill(Number.NaN),
    negative: new Uint16Array(size),
    negativeSeconds: new Float64Array(size),
    absent: new Uint16Array(size),
    seconds: new Float64Array(size),
  };
  const ends = endsOf(t);
  let first = 0;
  for (let bucket = 0; bucket < size; bucket++) {
    const from = start[bucket] as number;
    const to = end[bucket] as number;
    while (first < ends.length && (ends[first] as number) <= from) first++;

    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    let seconds = 0;
    let negative = 0;
    let negativeSeconds = 0;
    let absent = 0;
    // Summing differences from the first value returns a value that doesn't change exactly as published.
    let base = Number.NaN;
    let sum = 0;
    for (let i = first; i < t.start.length && (t.start[i] as number) < to; i++) {
      const value = t.value[i] as number;
      if (Number.isNaN(value)) {
        absent++;
        continue;
      }
      const weight = Math.min(ends[i] as number, to) - Math.max(t.start[i] as number, from);
      if (seconds === 0) base = value;
      sum += (value - base) * weight;
      seconds += weight;
      if (value < min) min = value;
      if (value > max) max = value;
      if (value < 0) {
        negative++;
        negativeSeconds += weight;
      }
    }
    into.absent[bucket] = absent;
    if (seconds === 0) continue;
    into.mean[bucket] = base + sum / seconds;
    into.min[bucket] = min;
    into.max[bucket] = max;
    into.negative[bucket] = negative;
    into.negativeSeconds[bucket] = negativeSeconds;
    into.seconds[bucket] = seconds;
  }
  return into;
}
