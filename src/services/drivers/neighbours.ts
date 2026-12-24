/**
 * @fileoverview Prices in the neighbouring zones over the same hours, and how far they went together with the zone's own.
 * @module services/drivers/neighbours
 */

import { areaByEic, publishedPart } from '@/services/areas/resolve.js';
import { meansOver } from '@/services/drivers/build-drivers.js';
import { roundPrice } from '@/services/rounding.js';
import { onGrid } from '@/services/series/aggregate.js';
import { byCurrency } from '@/services/series/price-series.js';
import { statsOf } from '@/services/series/stats.js';
import { toTimeline } from '@/services/series/timeline.js';
import { startOfDay } from '@/services/time/zones.js';
import type { AreaRecord, Span, StoredSeries, Timeline } from '@/services/types.js';

/** One neighbour's prices, all of them in its own currency. */
export interface NeighbourPrices {
  area: AreaRecord;
  currency: string;
  /** Intervals of the zone, not of the neighbour, with the same price to the cent. Undefined where that can't be compared. */
  intervalsAtSamePrice: number | undefined;
  mean: number;
  /** Over the zone's own negative intervals; undefined when it has none or the neighbour lacks a price in one. */
  meanInNegative: number | undefined;
  minutes: number;
  negativeIntervals: number;
  unreported: number;
}

/** The zones that border on this one during the day, by whether they publish prices then. */
export function neighboursOn(
  area: AreaRecord,
  day: Span,
): { priced: AreaRecord[]; unpriced: AreaRecord[] } {
  const valid = area.neighbours
    .filter((eic) => {
      const since = area.neighbourSince?.[eic];
      return since === undefined || startOfDay(since, area.timeZone) < day.to;
    })
    .flatMap((eic) => areaByEic(eic) ?? [])
    .filter((neighbour) => publishedPart(neighbour, day));
  const isPriced = (neighbour: AreaRecord) =>
    neighbour.reports.includes('prices') && publishedPart(neighbour, day, 'prices') !== undefined;
  return {
    priced: valid.filter(isPriced),
    unpriced: valid.filter((neighbour) => !isPriced(neighbour)),
  };
}

/**
 * Sets the neighbours' prices beside the zone's own: its currency first, and in it those with the most intervals at the
 * same price, then the cheapest. One without a price that day is left out. `own.price` is undefined when the zone has none
 * that day, and `own.negative` holds its negative intervals.
 */
export function compareNeighbours(
  own: {
    currency: string | undefined;
    negative: Timeline | undefined;
    price: Timeline | undefined;
  },
  neighbours: readonly AreaRecord[],
  stored: readonly StoredSeries[],
  day: Span,
): NeighbourPrices[] {
  const compared = neighbours.flatMap((area): NeighbourPrices[] => {
    const series = stored.filter((each) => each.area === area.eic);
    const part = byCurrency(series, day).at(-1);
    const price = part && toTimeline(part.series, day);
    const stats = price && statsOf(price);
    if (!stats) return [];
    const { currency } = part;
    const { price: meanInNegative } = own.negative ? meansOver({ price }, own.negative) : {};
    const beside = currency === own.currency ? own.price : undefined;
    return [
      {
        area,
        currency,
        meanInNegative,
        mean: stats.mean,
        minutes: price.minutes[0] as number,
        negativeIntervals: stats.negativeIntervals,
        unreported: price.value.length - stats.intervals,
        intervalsAtSamePrice: beside && countEqual(beside, onGrid(price, beside)),
      },
    ];
  });
  const isForeign = ({ currency }: NeighbourPrices) => Number(currency !== own.currency);
  return compared.sort(
    (a, b) =>
      isForeign(a) - isForeign(b) ||
      (b.intervalsAtSamePrice ?? -1) - (a.intervalsAtSamePrice ?? -1) ||
      a.mean - b.mean ||
      a.area.code.localeCompare(b.area.code),
  );
}

function countEqual({ value }: Timeline, others: Float64Array): number {
  return value.reduce(
    (count, own, i) => count + (roundPrice(own) === roundPrice(others[i] as number) ? 1 : 0),
    0,
  );
}
