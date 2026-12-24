/**
 * @fileoverview What the price and imbalance price tools share: a window cut where an area changes currency, a warning not
 * to compare across currencies, and which rows hold a published figure rather than a mean (R6, R8).
 * @module services/series/price-series
 */

import { formatLocal } from '@/services/time/zones.js';
import type { Buckets, Span, StoredSeries, Timeline } from '@/services/types.js';

const DAY = 86_400;

/** The auctions of the `prices` dataset. */
export const AUCTIONS = ['main', 'second', 'intraday_1', 'intraday_2', 'intraday_3'] as const;
export type Auction = (typeof AUCTIONS)[number];

/** The stored series of each auction (R9). For the main one the numbered series comes first, since the first with a value counts. */
export const AUCTION_ITEMS = {
  main: ['day_ahead:1', 'day_ahead'],
  second: ['day_ahead:2'],
  intraday_1: ['intraday:1'],
  intraday_2: ['intraday:2'],
  intraday_3: ['intraday:3'],
} as const satisfies Record<Auction, readonly string[]>;

/** The stretch of a window in which an area publishes in one currency, and its series in that currency. */
export interface CurrencyPart {
  currency: string;
  series: StoredSeries[];
  span: Span;
}

/**
 * Cuts a window where the currency changes, so that no figure mixes two. A currency runs from its first value to the first
 * value of the next one, and the ends of the window belong to the parts beside them. Series without any value make no part.
 */
export function byCurrency(series: readonly StoredSeries[], window: Span): CurrencyPart[] {
  const groups = Map.groupBy(series, ({ currency }) => currency);
  const inOrder = [...groups]
    .flatMap(([currency, own]) => {
      const first = Math.min(...own.map(firstValueOf));
      return currency !== null && first < Infinity ? { currency, first, series: own } : [];
    })
    .sort((a, b) => a.first - b.first);
  return inOrder.flatMap(({ currency, first, series: own }, i) => {
    const from = i === 0 ? window.from : Math.max(window.from, first);
    const to = Math.min(window.to, inOrder[i + 1]?.first ?? window.to);
    return from < to ? { currency, series: own, span: { from, to } } : [];
  });
}

/** Epoch seconds of the first interval with a value, or infinity. */
function firstValueOf({ days, minutes }: StoredSeries): number {
  let first = Number.POSITIVE_INFINITY;
  for (const [day, values] of days) {
    if (day * DAY >= first) continue;
    const slot = values.findIndex((value) => !Number.isNaN(value));
    if (slot >= 0) first = day * DAY + slot * minutes * 60;
  }
  return first;
}

/**
 * The value of one column in each interval of `grid`, from series published on the same intervals or coarser ones: for
 * columns that share their rows, such as a price, its parts and its status. The finest series with a value counts.
 */
export function valuesOn(series: readonly StoredSeries[], grid: Timeline): Float64Array {
  const layers = series.toSorted((a, b) => a.minutes - b.minutes);
  const found = new Float64Array(grid.start.length).fill(Number.NaN);
  for (const { days, minutes } of layers) {
    let day = Number.NaN;
    let values: Float64Array | undefined;
    for (let i = 0; i < found.length; i++) {
      if (!Number.isNaN(found[i] as number)) continue;
      const at = grid.start[i] as number;
      const own = Math.floor(at / DAY);
      if (own !== day) {
        day = own;
        values = days.get(day);
      }
      if (values) found[i] = values[Math.floor((at - day * DAY) / (minutes * 60))] ?? Number.NaN;
    }
  }
  return found;
}

/** How many published intervals each bucket of `t` spans, with or without a value. In a bucket of one, the mean is the published value. */
export function intervalsIn(t: Timeline, { end, start }: Buckets): Uint16Array {
  const counts = new Uint16Array(start.length);
  let bucket = 0;
  for (const at of t.start) {
    while (at >= (end[bucket] ?? Number.POSITIVE_INFINITY)) bucket++;
    counts[bucket] = (counts[bucket] ?? 0) + 1;
  }
  return counts;
}

/** The prices of one area and auction in one currency, for `currencyNotes()`. `from` is where they begin. */
export interface PricedIn {
  area: string;
  auction?: string;
  currency: string;
  from: number;
  zone: string;
}

/**
 * Says that an answer holds several currencies, and where an area changed from one to another. `prices` are in the order
 * `byCurrency()` returns them, so the parts of one area follow each other.
 */
export function currencyNotes(prices: readonly PricedIn[]): string[] {
  const currencies = [...new Set(prices.map(({ currency }) => currency))];
  if (currencies.length < 2) return [];
  const changes = prices.flatMap((later, i) => {
    const earlier = prices[i - 1];
    if (earlier?.area !== later.area || earlier.auction !== later.auction) return [];
    return `${later.area} changed from ${earlier.currency} to ${later.currency} at ${formatLocal(later.from, later.zone)}, and has figures for each.`;
  });
  return [
    `Prices are in ${currencies.join(', ')} and are not converted. Compare them only within one currency.`,
    ...new Set(changes),
  ];
}
