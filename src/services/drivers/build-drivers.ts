/**
 * @fileoverview Puts one market day's prices beside the forecasts behind them: every series on common intervals, and their
 * means over the day and over its negative, cheapest and dearest hours.
 * @module services/drivers/build-drivers
 */

import { roundPower, roundPrice } from '@/services/rounding.js';
import { aggregate, onGrid } from '@/services/series/aggregate.js';
import { difference, regrid } from '@/services/series/side-by-side.js';
import { toTimeline } from '@/services/series/timeline.js';
import type { Span, StoredSeries, Timeline } from '@/services/types.js';

/** How many clock hours `cheapest_4h` and `dearest_4h` hold. */
const HOURS_AT_EACH_END = 4;

const WIND_SOLAR = [
  ['wind_onshore_mw', 'wind_onshore'],
  ['wind_offshore_mw', 'wind_offshore'],
  ['solar_mw', 'solar'],
] as const;

/** What is set beside the price. The measured ones are only read when asked for. */
export type DriverField =
  | 'price'
  | 'load_forecast_mw'
  | (typeof WIND_SOLAR)[number][0]
  | 'residual_load_mw'
  | 'net_position_mw'
  | 'actual_load_mw'
  | `actual_${(typeof WIND_SOLAR)[number][0]}`;

/** Each field the zone publishes, on its own intervals. One without any value in the span is all NaN. */
export type DriverSeries = Partial<Record<DriverField, Timeline>>;

/** One figure per field. A field without one is left out. */
export type Figures = Partial<Record<DriverField, number>>;

/**
 * Lays the price and the forecasts of one zone out over a span and works out the residual load. That has a value only where
 * the load forecast and every wind and solar forecast in `stored` have one: a fuel that is absent for once isn't 0 (R8). So
 * `stored` should reach beyond the span, or a fuel without any value inside it goes unnoticed. Pass prices of one currency.
 */
export function driverSeries(
  stored: {
    loadForecast: readonly StoredSeries[];
    netPosition: readonly StoredSeries[];
    price: readonly StoredSeries[];
    windSolar: readonly StoredSeries[];
  },
  span: Span,
): DriverSeries {
  const load = layOut(stored.loadForecast, span);
  const windSolar = WIND_SOLAR.map(
    ([field, fuel]) => [field, layOut(stored.windSolar, span, fuel)] as const,
  );
  const fuels = windSolar.flatMap(([, t]) => t ?? []);
  const grid = toTimeline([...stored.loadForecast, ...stored.windSolar], span);
  const residual =
    load && fuels.length > 0
      ? fuels.reduce((rest, fuel) => difference(rest, regrid(fuel, grid)), regrid(load, grid))
      : undefined;
  return published([
    ['price', layOut(stored.price, span)],
    ['load_forecast_mw', load],
    ...windSolar,
    ['residual_load_mw', residual],
    ['net_position_mw', layOut(stored.netPosition, span)],
  ]);
}

/** The same for what was measured: load, and the output of wind and solar. */
export function measuredSeries(
  stored: { generation: readonly StoredSeries[]; load: readonly StoredSeries[] },
  span: Span,
): DriverSeries {
  return published([
    ['actual_load_mw', layOut(stored.load, span)],
    ...WIND_SOLAR.map(
      ([field, fuel]) => [`actual_${field}`, layOut(stored.generation, span, fuel)] as const,
    ),
  ]);
}

function layOut(series: readonly StoredSeries[], span: Span, fuel?: string): Timeline | undefined {
  const own = fuel === undefined ? series : series.filter(({ item }) => item === fuel);
  return own.length > 0 ? toTimeline(own, span) : undefined;
}

/** Leaves out the fields without a series. */
function published(
  fields: readonly (readonly [DriverField, Timeline | undefined])[],
): DriverSeries {
  return Object.fromEntries(fields.filter(([, t]) => t !== undefined));
}

/** A part of the market day. Its cells are in order; the values are prices, NaN where a cell isn't priced throughout. */
export interface Period {
  cells: Timeline;
  name: 'whole_day' | 'negative_intervals' | 'cheapest_4h' | 'dearest_4h';
}

/**
 * The parts of the day to look at, from its prices: always the whole day, and the others where the prices allow. The four
 * hours need not be consecutive, and the earlier of two equal ones comes first.
 */
export function periodsOf(price: Timeline, zone: string): Period[] {
  const hours = onRows(price, 'hour', zone);
  const periods: Period[] = [{ name: 'whole_day', cells: hours }];

  const negative = indicesOf(price).filter((i) => (price.value[i] as number) < 0);
  if (negative.length > 0) {
    periods.push({ name: 'negative_intervals', cells: pick(price, negative) });
  }

  const priceOf = (i: number) => hours.value[i] as number;
  const priced = indicesOf(hours).filter((i) => !Number.isNaN(priceOf(i)));
  if (priced.length < 2 * HOURS_AT_EACH_END) return periods;
  const cheapest = priced.toSorted((a, b) => priceOf(a) - priceOf(b) || a - b);
  const dearest = priced.toSorted((a, b) => priceOf(b) - priceOf(a) || a - b);
  periods.push(
    { name: 'cheapest_4h', cells: pick(hours, cheapest.slice(0, HOURS_AT_EACH_END)) },
    { name: 'dearest_4h', cells: pick(hours, dearest.slice(0, HOURS_AT_EACH_END)) },
  );
  return periods;
}

/** `t` by local hour, or on its own intervals. A row it doesn't cover whole is NaN. */
export function onRows(t: Timeline, to: 'hour' | 'native', zone: string): Timeline {
  if (to === 'native') return t;
  const { end, start } = aggregate(t, to, zone);
  const minutes = Uint16Array.from(start, (from, i) => ((end[i] as number) - from) / 60);
  return regrid(t, { start, minutes, value: new Float64Array(start.length) });
}

/** The time-weighted mean of each series over some cells, where it has a value in all of them. */
export function meansOver(series: DriverSeries, cells: Timeline): Figures {
  return figuresOf(series, (t) => {
    const sum = onGrid(t, cells).reduce(
      (total, value, i) => total + value * (cells.minutes[i] as number),
      0,
    );
    return sum / cells.minutes.reduce((total, minutes) => total + minutes, 0);
  });
}

/**
 * Each series on the intervals of `rows`, one entry per row. A value that is published for the row, or for a longer
 * interval around it, stays as published; a mean of several is rounded.
 */
export function figuresByRow(series: DriverSeries, rows: Timeline): Figures[] {
  const from = rows.start[0] ?? 0;
  const to = (rows.start.at(-1) ?? 0) + (rows.minutes.at(-1) ?? 0) * 60;
  const figures = Array.from(rows.start, (): Figures => ({}));
  for (const [field, t] of entriesOf(series)) {
    const intervals = t.start.reduce((n, at) => n + (at >= from && at < to ? 1 : 0), 0);
    const isPublished = field !== 'residual_load_mw' && intervals <= rows.start.length;
    for (const [i, value] of onGrid(t, rows).entries()) {
      if (Number.isNaN(value)) continue;
      (figures[i] as Figures)[field] = isPublished ? value : rounded(field, value);
    }
  }
  return figures;
}

/** Reduces each series to one rounded figure, and leaves out those that are NaN. */
export function figuresOf(
  series: DriverSeries,
  reduce: (t: Timeline, field: DriverField) => number,
): Figures {
  const figures: Figures = {};
  for (const [field, t] of entriesOf(series)) {
    const value = reduce(t, field);
    if (!Number.isNaN(value)) figures[field] = rounded(field, value);
  }
  return figures;
}

/** Consecutive cells joined into stretches of time. */
export function stretchesOf({ minutes, start }: Timeline): Span[] {
  const stretches: Span[] = [];
  for (const [i, from] of start.entries()) {
    const to = from + (minutes[i] as number) * 60;
    const last = stretches.at(-1);
    if (last?.to === from) last.to = to;
    else stretches.push({ from, to });
  }
  return stretches;
}

function entriesOf(series: DriverSeries): [DriverField, Timeline][] {
  return Object.entries(series) as [DriverField, Timeline][];
}

function rounded(field: DriverField, value: number): number {
  return field === 'price' ? roundPrice(value) : roundPower(value);
}

function indicesOf({ start }: Timeline): number[] {
  return Array.from(start.keys());
}

/** Some intervals of a timeline, back in order of time. */
function pick(t: Timeline, indices: readonly number[]): Timeline {
  const inOrder = indices.toSorted((a, b) => a - b);
  return {
    start: Float64Array.from(inOrder, (i) => t.start[i] as number),
    minutes: Uint16Array.from(inOrder, (i) => t.minutes[i] as number),
    value: Float64Array.from(inOrder, (i) => t.value[i] as number),
  };
}
