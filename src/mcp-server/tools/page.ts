/**
 * @fileoverview Paging: builds the rows of one page and counts the rest.
 * @module mcp-server/tools/page
 */

import { pauser } from '@/services/series/slices.js';

/** Intervals between two looks at the clock while rows are counted. */
const COUNTED_PER_CHECK = 4096;

/** One page, ready to spread into the output. `next_offset` is there only while rows remain and rows were asked for. */
export interface Page<R> {
  next_offset?: number;
  rows: R[];
  total_rows: number;
}

/** The rows of one area and fuel, counterpart or unit, in time order. `row(i)` is called only for rows that are returned. */
export interface RowSource<R> {
  /** Epoch seconds at which each row ends, for rows that aren't intervals of a series. A staged table has them as `end_utc`. */
  end?: Float64Array;
  /** Whether interval `i` has anything to report. */
  has(i: number): boolean;
  row(i: number): R;
  /** Epoch seconds, ascending. */
  start: Float64Array;
}

/** A page of rows that are already in order. */
export function pageOf<R>(rows: readonly R[], offset: number, limit: number): Page<R> {
  return page(rows.slice(offset, offset + limit), rows.length, offset, limit);
}

/** A page over several sources, ordered by start and then by the order of `sources`. Lets other work through as it goes. */
export async function pageOfSources<R>(
  sources: readonly RowSource<R>[],
  offset: number,
  limit: number,
  signal: AbortSignal,
): Promise<Page<R>> {
  const pause = pauser(signal);
  const rows: R[] = [];
  const next = new Uint32Array(sources.length);
  let seen = 0;

  // One round per distinct start. Sources share their starts, so a round costs about one step per row.
  let start = sources.reduce((min, source) => Math.min(min, source.start[0] ?? Infinity), Infinity);
  while (rows.length < limit && start < Infinity) {
    let following = Infinity;
    for (const [s, source] of sources.entries()) {
      let i = next[s] ?? 0;
      for (; source.start[i] === start; i++) {
        if (!source.has(i)) continue;
        if (seen >= offset && rows.length < limit) rows.push(source.row(i));
        seen++;
      }
      next[s] = i;
      following = Math.min(following, source.start[i] ?? Infinity);
    }
    start = following;
    const turn = pause();
    if (turn) await turn;
  }
  return page(rows, seen + (await countRows(sources, signal, next)), offset, limit);
}

/** Rows of all sources, of each from its index in `from` on. */
export async function countRows(
  sources: readonly RowSource<unknown>[],
  signal: AbortSignal,
  from?: Uint32Array,
): Promise<number> {
  const pause = pauser(signal);
  let count = 0;
  for (const [s, source] of sources.entries()) {
    for (let i = from?.[s] ?? 0; i < source.start.length; i++) {
      if (source.has(i)) count++;
      if (i % COUNTED_PER_CHECK !== 0) continue;
      const turn = pause();
      if (turn) await turn;
    }
  }
  return count;
}

function page<R>(rows: R[], total: number, offset: number, limit: number): Page<R> {
  const end = offset + rows.length;
  return {
    rows,
    total_rows: total,
    ...(limit > 0 && end < total && { next_offset: end }),
  };
}

/** How to go on from this page, or undefined when it holds everything. Pass the returned window where the tool has one. */
export function pageNotice(
  { next_offset, rows, total_rows }: Page<unknown>,
  offset: number,
  window?: { from: string; to: string },
): string | undefined {
  if (next_offset !== undefined) {
    const bounds = window ? `, from ${window.from} and to ${window.to}` : '';
    return `Rows ${offset + 1} to ${offset + rows.length} of ${total_rows}. For the next page pass offset ${next_offset}${bounds}, and keep the other arguments.`;
  }
  if (offset > 0 && offset >= total_rows) {
    return `offset ${offset} is past the end: there ${total_rows === 1 ? 'is 1 row' : `are ${total_rows} rows`}.`;
  }
  return;
}

/** `T` with each field that can be missing or not a number made optional. */
type Reported<T> = {
  [K in keyof T as MayBeAbsent<T[K]> extends true ? never : K]: T[K];
} & { [K in keyof T as MayBeAbsent<T[K]> extends true ? K : never]?: Exclude<T[K], undefined> };

type MayBeAbsent<V> = undefined extends V ? true : number extends V ? true : false;

/** A row without its undefined and NaN fields: what wasn't reported is left out, never 0 or null. */
export function reported<T extends object>(row: T): { [K in keyof Reported<T>]: Reported<T>[K] } {
  return Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined && !Number.isNaN(value)),
  ) as Reported<T>;
}
