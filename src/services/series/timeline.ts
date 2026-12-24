/**
 * @fileoverview Lays the stored series of one value out over a window, one entry per interval (R6, R7).
 * @module services/series/timeline
 */

import type { Span, StoredSeries, Timeline } from '@/services/types.js';

const DAY = 86_400;
/** Interval length for a window in which nothing is stored that shows the published one. */
const UNKNOWN_MINUTES = 60;

/**
 * Every interval of the span, NaN where nothing was published. An interval keeps its published length; where two
 * resolutions cover the same time, the finest wins and the coarser fills the rest. An empty stretch is divided by the
 * finest resolution of its UTC day, else of the nearest earlier day with a value, else the nearest later one. An interval
 * that crosses an end of the span is cut there, so durations add up to the span.
 *
 * Pass the series of one value: one area, column and item. Values of two currencies are joined, so split those first.
 */
export function toTimeline(series: readonly StoredSeries[], span: Span): Timeline {
  const layers = series.toSorted((a, b) => a.minutes - b.minutes);
  const firstDay = Math.floor(span.from / DAY);
  const lastDay = Math.floor((span.to - 1) / DAY);
  const resolutions = resolutionsByDay(layers, firstDay, lastDay);

  const start: number[] = [];
  const minutes: number[] = [];
  const publishedMinutes: number[] = [];
  const value: number[] = [];
  const add = (from: number, to: number, published: number) => {
    const cutFrom = Math.max(from, span.from);
    const cutTo = Math.min(to, span.to);
    if (cutFrom >= cutTo) return;
    start.push(cutFrom);
    minutes.push((cutTo - cutFrom) / 60);
    publishedMinutes.push((to - from) / 60);
    value.push(published);
  };

  for (let day = firstDay; day <= lastDay; day++) {
    const midnight = day * DAY;
    const step = (resolutions.get(day) ?? UNKNOWN_MINUTES) * 60;
    const stored = layers.flatMap((layer) => {
      const values = layer.days.get(day);
      return values ? [{ step: layer.minutes * 60, values }] : [];
    });
    for (let at = 0; at < DAY; ) {
      const next = nextInterval(stored, at, step);
      add(midnight + at, midnight + next.end, next.value);
      at = next.end;
    }
  }
  return {
    start: Float64Array.from(start),
    minutes: Uint16Array.from(minutes),
    publishedMinutes: Uint16Array.from(publishedMinutes),
    value: Float64Array.from(value),
  };
}

/** One resolution's values on one UTC day. `step` is in seconds. */
interface Layer {
  step: number;
  values: Float64Array;
}

/** The interval at `at` seconds into the day. Layers come finest first. */
function nextInterval(
  layers: readonly Layer[],
  at: number,
  emptyStep: number,
): { end: number; value: number } {
  for (const [index, { step, values }] of layers.entries()) {
    const slot = Math.floor(at / step);
    const value = values[slot] ?? Number.NaN;
    if (Number.isNaN(value)) continue;
    const end = (slot + 1) * step;
    return { end: firstValueIn(layers.slice(0, index), at, end) ?? end, value };
  }
  return { end: (Math.floor(at / emptyStep) + 1) * emptyStep, value: Number.NaN };
}

/** Start of the first interval after `from` in which one of the layers has a value. */
function firstValueIn(layers: readonly Layer[], from: number, to: number): number | undefined {
  let first: number | undefined;
  for (const { step, values } of layers) {
    for (let slot = Math.floor(from / step) + 1; slot * step < (first ?? to); slot++) {
      if (!Number.isNaN(values[slot] ?? Number.NaN)) first = slot * step;
    }
  }
  return first;
}

/** Minutes per interval for each day of the range: its own finest, or that of the nearest day that has one. */
function resolutionsByDay(
  layers: readonly StoredSeries[],
  firstDay: number,
  lastDay: number,
): Map<number, number> {
  const known = new Map<number, number>();
  for (const { days, minutes } of layers) {
    for (const [day, values] of days) {
      if (!known.has(day) && values.some((value) => !Number.isNaN(value))) known.set(day, minutes);
    }
  }
  const inOrder = [...known].sort(([a], [b]) => a - b);
  const filled = new Map<number, number>();
  let index = 0;
  let current = inOrder[0]?.[1];
  for (let day = firstDay; day <= lastDay; day++) {
    for (let next = inOrder[index]; next && next[0] <= day; next = inOrder[++index]) {
      current = next[1];
    }
    if (current !== undefined) filled.set(day, current);
  }
  return filled;
}
