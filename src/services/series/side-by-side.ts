/**
 * @fileoverview What the generation, load and flow tools share for setting series beside each other: common intervals to add,
 * subtract and compare on (R6, R8), whole months to find every series in, and a warning where two areas hold the same power.
 * @module services/series/side-by-side
 */

import { areaByEic } from '@/services/areas/resolve.js';
import { onGrid } from '@/services/series/aggregate.js';
import { monthsOf } from '@/services/time/window.js';
import type { AreaRecord, Span, Timeline } from '@/services/types.js';

/**
 * `t` on the intervals of `grid`. An interval it covers only in part is NaN. `toTimeline()` of several series together makes
 * a grid that suits them all: the finest intervals any of them has.
 */
export function regrid(t: Timeline, grid: Timeline): Timeline {
  return { ...grid, value: onGrid(t, grid) };
}

/** `a` minus `b`, NaN where either is. Both have to be on the same intervals. */
export function difference(a: Timeline, b: Timeline): Timeline {
  return { ...a, value: a.value.map((value, i) => value - (b.value[i] as number)) };
}

/**
 * The UTC months a span touches, whole. Their files are loaded for the span anyway, and reading all of them finds the fuels
 * and borders that were published on other days of the month but not in the span itself.
 */
export function wholeMonths(span: Span): Span[] {
  return monthsOf(span).map((month) => {
    const start = new Date(`${month}-01T00:00:00Z`);
    const next = Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1);
    return { from: start.getTime() / 1000, to: next / 1000 };
  });
}

/** Those months as one span. */
export function monthsAround(span: Span): Span {
  const months = wholeMonths(span);
  return { from: (months[0] as Span).from, to: (months.at(-1) as Span).to };
}

/**
 * A note for each area of an answer that lies in another one of it, such as DE-LU in Germany. The same power is then listed
 * twice (R2), which matters to a reader who adds the areas up.
 */
export function overlapNotes(areas: readonly AreaRecord[]): string[] {
  const listed = new Set(areas);
  return areas.flatMap((area) => {
    let around = area.parent && areaByEic(area.parent);
    while (around && !listed.has(around)) around = around.parent && areaByEic(around.parent);
    return around
      ? `${area.code} lies in ${around.name}, which is listed too. The same power is in both, so don't add them up.`
      : [];
  });
}
