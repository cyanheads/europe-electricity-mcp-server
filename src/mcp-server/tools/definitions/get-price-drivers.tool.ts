/**
 * @fileoverview eurogrid_get_price_drivers: one price zone's market day, its prices beside the forecasts behind them, the
 * usual level of each, and the neighbours' prices.
 * @module mcp-server/tools/definitions/get-price-drivers
 */

import { type Context, tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { buildSeriesEnvelope, loadingNotice, notify, point } from '@/mcp-server/tools/envelope.js';
import { AREA_ERRORS, LOAD_ERRORS } from '@/mcp-server/tools/errors.js';
import {
  AREA_ALIASES,
  areaInput,
  choiceInput,
  choicesInput,
  resolveAreaInput,
  textInput,
} from '@/mcp-server/tools/inputs.js';
import {
  fuelTotalSchema,
  nativeDuration,
  noticeFields,
  noticeTrailer,
  pointField,
  seriesEnvelopeFields,
  unitLossSchema,
} from '@/mcp-server/tools/output-schemas.js';
import { reported } from '@/mcp-server/tools/page.js';
import { formatAnswer } from '@/mcp-server/tools/render.js';
import {
  type AreaWindow,
  newestMarketDay,
  resolveAreaWindows,
} from '@/mcp-server/tools/windows.js';
import { timelineZeroSpan, timestampZeroSpan, zeroNote } from '@/mcp-server/tools/zero-notes.js';
import { getServices } from '@/services/app-services.js';
import { newestInterval, readSeries, type SeriesQuery } from '@/services/cache/reader.js';
import { filesRead, type ReadSlice, withFiles } from '@/services/cache/serve-call.js';
import {
  type Baseline,
  baselineOf,
  lastNegativeDay,
  usualOver,
  usualZeroStarts,
} from '@/services/drivers/baseline.js';
import {
  type DriverField,
  type DriverSeries,
  driverSeries,
  figuresByRow,
  meansOver,
  measuredSeries,
  onRows,
  periodsOf,
  stretchesOf,
} from '@/services/drivers/build-drivers.js';
import {
  compareNeighbours,
  type NeighbourPrices,
  neighboursOn,
} from '@/services/drivers/neighbours.js';
import { endFinder } from '@/services/outages/ends.js';
import { absentNotes } from '@/services/outages/months.js';
import { findOutages } from '@/services/outages/search.js';
import { outageTotals, withMemory } from '@/services/outages/totals.js';
import { roundPrice } from '@/services/rounding.js';
import { onGrid } from '@/services/series/aggregate.js';
import { coverageOf } from '@/services/series/coverage.js';
import { AUCTION_ITEMS, byCurrency } from '@/services/series/price-series.js';
import { monthsAround } from '@/services/series/side-by-side.js';
import { eachSlice } from '@/services/series/slices.js';
import { negativeSpans, statsOf } from '@/services/series/stats.js';
import { toTimeline } from '@/services/series/timeline.js';
import { monthsOf } from '@/services/time/window.js';
import { formatLocal } from '@/services/time/zones.js';
import type {
  AreaRecord,
  CoverageEntry,
  DatasetId,
  FileKey,
  Span,
  StoredSeries,
  Timeline,
} from '@/services/types.js';

const LARGEST_UNITS = 10;
const DAY_MS = 86_400_000;

/** The main day-ahead auction (R9). */
const MAIN_AUCTION = {
  dataset: 'prices',
  columns: ['price'],
  items: AUCTION_ITEMS.main,
} as const satisfies Omit<SeriesQuery<'prices'>, 'areas' | 'span'>;
const SECOND_AUCTION = { ...MAIN_AUCTION, items: AUCTION_ITEMS.second };

/** The datasets read for the zone, each with what the notes call it. */
const SOURCES = {
  prices: { query: MAIN_AUCTION, name: 'the day-ahead price' },
  load_forecast: {
    query: { dataset: 'load_forecast', columns: ['load'] },
    name: 'the load forecast',
  },
  wind_solar_forecast: {
    query: { dataset: 'wind_solar_forecast', columns: ['day_ahead'] },
    name: 'the wind and solar forecast',
  },
  net_positions: {
    query: { dataset: 'net_positions', columns: ['day_ahead'] },
    name: 'the net position',
  },
  load: { query: { dataset: 'load', columns: ['load'] }, name: 'measured load' },
  generation: {
    query: { dataset: 'generation', columns: ['output'] },
    name: 'measured generation',
  },
} as const satisfies Partial<
  Record<DatasetId, { name: string; query: Omit<SeriesQuery, 'areas' | 'span'> }>
>;
type Source = keyof typeof SOURCES;
const FORECASTS = ['prices', 'load_forecast', 'wind_solar_forecast', 'net_positions'] as const;
const ACTUALS = ['load', 'generation'] as const;

/** The dataset each published field comes from. */
const FIELD_SOURCES: Readonly<Record<Exclude<DriverField, 'residual_load_mw'>, Source>> = {
  price: 'prices',
  load_forecast_mw: 'load_forecast',
  wind_onshore_mw: 'wind_solar_forecast',
  wind_offshore_mw: 'wind_solar_forecast',
  solar_mw: 'wind_solar_forecast',
  net_position_mw: 'net_positions',
  actual_load_mw: 'load',
  actual_wind_onshore_mw: 'generation',
  actual_wind_offshore_mw: 'generation',
  actual_solar_mw: 'generation',
};

const mw = (description: string) => z.number().optional().describe(description);

const forecastFields = {
  price: z.number().optional().describe('Main day-ahead price per MWh.'),
  load_forecast_mw: mw('Day-ahead load forecast.'),
  wind_onshore_mw: mw('Day-ahead forecast of onshore wind.'),
  wind_offshore_mw: mw('Day-ahead forecast of offshore wind.'),
  solar_mw: mw('Day-ahead forecast of solar.'),
  residual_load_mw: mw(
    'Load forecast minus the wind and solar forecasts beside it: what other plants, storage and imports have to cover. Below 0, wind and solar alone exceed the load.',
  ),
  net_position_mw: mw('Scheduled day-ahead exports minus imports. Positive is export.'),
};
const actualFields = {
  actual_load_mw: mw('Measured load.'),
  actual_wind_onshore_mw: mw('Measured output of onshore wind.'),
  actual_wind_offshore_mw: mw('Measured output of offshore wind.'),
  actual_solar_mw: mw('Measured output of solar.'),
};

const spanSchema = z
  .object({
    start: z.string().describe('Start, local time.'),
    end: z.string().describe('End, not included.'),
  })
  .describe('One stretch.');

const priceSchema = z
  .object({
    currency: z.string().describe('Currency of every price of this zone, per MWh.'),
    mean: z.number().describe('Mean over the day, weighted by time.'),
    min: pointField('Lowest price; the first interval that has it.'),
    max: pointField('Highest price; the first interval that has it.'),
    unreported_intervals: z
      .number()
      .int()
      .optional()
      .describe('Intervals of the day without a price, which these figures leave out.'),
    negative: z
      .object({
        intervals: z.number().int().describe('Published intervals below 0. 0 means none was.'),
        hours: z.number().describe('Their length in hours.'),
        spans: z.array(spanSchema).describe('When they were.'),
      })
      .describe('Prices below 0.'),
    last_negative_day: z
      .string()
      .nullable()
      .describe('Newest of the 28 days before with an interval below 0; null when none had one.'),
  })
  .describe('The main auction. null when the day has no price from it.');

const conditionSchema = z
  .object({
    period: z
      .enum(['whole_day', 'negative_intervals', 'cheapest_4h', 'dearest_4h'])
      .describe(
        'Part of the day. cheapest_4h and dearest_4h are the four clock hours with the lowest and highest mean price, not always consecutive.',
      ),
    clock_times: z.array(z.string()).describe('Its local times.'),
    values: z
      .object({ ...forecastFields, ...actualFields })
      .describe('Means over the period. One is left out where its series has a gap in the period.'),
    usual: z
      .object(forecastFields)
      .describe('Means over the same clock times on the usual days, which a note describes.'),
    usual_days: z
      .number()
      .int()
      .describe('Days that usual is the mean of. A note names a figure that has fewer.'),
  })
  .describe('One period.');

const neighbourSchema = z
  .object({
    code: z.string().describe('Zone code.'),
    name: z.string().describe('Zone name.'),
    currency: z.string().describe('Currency of its prices, per MWh. Never converted.'),
    mean_price: z.number().describe('Mean price over the same day.'),
    mean_price_in_negative_intervals: z
      .number()
      .optional()
      .describe(
        "Its mean price while this zone's was below 0. Absent when this zone had no such interval, or this neighbour lacks a price in one of them.",
      ),
    negative_intervals: z.number().int().describe('Its own published intervals below 0.'),
    interval_minutes: z
      .number()
      .int()
      .optional()
      .describe("Length of its intervals, where it differs from this zone's."),
    intervals_at_same_price: z
      .number()
      .int()
      .optional()
      .describe(
        "This zone's intervals in which both had the same price to the cent. Absent when the currencies differ.",
      ),
    unreported_intervals: z
      .number()
      .int()
      .optional()
      .describe('Its intervals without a price, which the figures leave out.'),
  })
  .describe('One neighbour.');

const outagesSchema = z
  .object({
    units: z.number().int().describe('Units with an outage during the day.'),
    by_fuel: z.array(fuelTotalSchema).describe('Totals by fuel, most energy first.'),
    largest_units: z
      .array(unitLossSchema)
      .describe(`The units with most energy unavailable that day, at most ${LARGEST_UNITS}.`),
  })
  .describe(
    'Plant capacity out of service during the day, from every notice filed by now, also those filed after the auction. Operators file changes from 100 MW as a rule, so smaller ones can be missing.',
  );

const rowSchema = z
  .object({
    start: z.string().describe('Start of the row, local time of the market day.'),
    duration_minutes: nativeDuration,
    ...forecastFields,
    ...actualFields,
  })
  .describe('One row.');

export const getPriceDrivers = tool('eurogrid_get_price_drivers', {
  title: 'eurogrid_get_price_drivers',
  description:
    "Line up one price zone's day-ahead prices for one market day with the forecasts behind them: load, wind and solar, the load left for other plants (residual load), net exports, and prices in every neighbouring zone. Use it to see why power was cheap, dear or negative on a day, or to check whether it was. Counts negative intervals and compares with the same clock times on like days (working days or weekends) of the 28 days before. Reports conditions and names no cause.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    area: areaInput(
      'One price zone, or a country with a single zone: "Germany", "DE-LU", "NO2", "France".',
    ),
    date: textInput(
      'Market day as a date (2026-07-07), "today", "yesterday" or "tomorrow". Default: the newest day with published prices, which is tomorrow from early afternoon Central European time.',
    ),
    resolution: choiceInput(
      ['hour', 'native'],
      'hour',
      'Size of the rows. native is the published price interval. Counts and averages always use published intervals.',
    ),
    include: choicesInput(
      ['actuals', 'outages'],
      'actuals adds measured load, wind and solar beside the forecasts. outages adds plant capacity out of service that day.',
    ),
  }),
  inputAliases: { ...AREA_ALIASES, day: 'date', market_day: 'date' },
  output: z.object({
    ...seriesEnvelopeFields,
    market_day: z
      .object({
        date: z.string().describe('Date.'),
        weekday: z.string().describe('Day of the week.'),
        intervals: z.number().int().describe('Price intervals in the day.'),
        interval_minutes: z.number().int().describe('Their length.'),
      })
      .describe(
        'The market day, midnight to midnight on the clock in areas[].time_zone, which is Central European time in nearly every zone.',
      ),
    price: priceSchema.nullable(),
    conditions: z
      .array(conditionSchema)
      .describe(
        'What went with the price, over the whole day and, where it has prices, over its negative intervals and its cheapest and dearest hours.',
      ),
    neighbours: z
      .array(neighbourSchema)
      .describe(
        'Prices in the neighbouring zones, most intervals at the same price first. To check whether day-ahead schedules hit offered transfer capacity on a border, call eurogrid_get_flows with basis "scheduled_day_ahead".',
      ),
    outages: outagesSchema.optional(),
    rows: z.array(rowSchema).describe('The day by hour or by published price interval.'),
  }),
  enrichment: noticeFields,
  enrichmentTrailer: noticeTrailer,
  errors: [
    { ...AREA_ERRORS[0], when: 'The given area matched nothing.' },
    {
      reason: 'several_zones',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The country has more than one price zone.',
      recovery: 'Call again with one of the zone codes listed in the message.',
    },
    {
      reason: 'invalid_window',
      code: JsonRpcErrorCode.ValidationError,
      when: "date isn't one day.",
      recovery: 'Pass one day as 2026-07-07, "today", "yesterday" or "tomorrow".',
    },
    ...LOAD_ERRORS,
  ],

  async handler(input, ctx) {
    const { date } = input;
    if (date !== undefined && !isOneDay(date)) {
      throw ctx.fail('invalid_window', `date is "${date}", which isn't one day of the calendar.`);
    }
    const what = { use: 'price', dataset: 'prices' } as const;
    const zones = resolveAreaInput([input.area], what).areas.map(({ record }) => record);
    if (zones.length > 1) {
      const list = zones.map(({ code, name }) => `${code} (${name})`).join(', ');
      throw ctx.fail(
        'several_zones',
        `"${input.area}" has ${zones.length} price zones and no price of its own: ${list}.`,
      );
    }
    const call = await resolveAreaWindows(
      ctx,
      { areas: [input.area], from: date, to: date },
      { use: 'price', maxDays: 1, newest: MAIN_AUCTION, defaultWindow: newestMarketDay },
    );
    const area = call.areas[0] as AreaWindow;
    const { record, span: day, zone } = area;
    const baseline = baselineOf(day, zone);
    const around = neighboursOn(record, day);

    const found = await withFiles(
      ctx,
      filesFor(input.include, day, baseline),
      async (ensured, read) => ({
        ensured,
        ...(await readZone(ctx, read, area, {
          before: baseline.span,
          files: filesRead([...call.searched, ensured]),
          include: input.include,
        })),
        nearby: read((db) =>
          readSeries(db, {
            ...MAIN_AUCTION,
            areas: around.priced.map(({ eic }) => eic),
            span: day,
          }),
        ),
        outages: input.include.includes('outages')
          ? await readOutages(ctx, read, area, filesRead([ensured]))
          : undefined,
      }),
    );
    const { ensured, outages, stored } = found;
    const pending = [...ensured.pending, ...ensured.failed.map(({ file }) => file)];

    // The zone's prices over all 29 days: `every` in any currency, `own` in that of the market day.
    const span = { from: baseline.span.from, to: day.to };
    const every = inOrder(stored.prices.series);
    const own = byCurrency(every, span).findLast((part) => part.span.from < day.to);
    const price = toTimeline(own?.series ?? [], day);
    const stats = statsOf(price);
    const forecasts = driverSeries(
      {
        price: own?.series ?? [],
        loadForecast: stored.load_forecast.series,
        windSolar: stored.wind_solar_forecast.series,
        netPosition: stored.net_positions.series,
      },
      span,
    );
    const measured =
      stored.load && stored.generation
        ? measuredSeries({ load: stored.load.series, generation: stored.generation.series }, day)
        : {};
    const series = { ...forecasts, ...measured };
    const periods = periodsOf(price, zone);
    const lastNegative = lastNegativeDay(toTimeline(every, baseline.span), zone);
    const conditions = periods
      .map(({ cells, name }): Condition => {
        const usual = usualOver(forecasts, cells, baseline, zone);
        return {
          period: name,
          clock_times: clockTimes(cells, day, zone),
          values: meansOver(series, cells),
          usual: usual.figures,
          usual_days: Math.max(0, ...Object.values(usual.days)),
          usualDays: usual.days,
        };
      })
      .filter(({ usual_days: days, values }) => days > 0 || Object.keys(values).length > 0);
    const loadForecast = forecasts.load_forecast_mw;
    const loadForecastZeros = loadForecast
      ? [
          ...loadForecast.start.filter(
            (at, i) => at >= day.from && at < day.to && loadForecast.value[i] === 0,
          ),
          ...periods.flatMap(({ cells }) => usualZeroStarts(loadForecast, cells, baseline, zone)),
        ]
      : [];
    const neighbours = compareNeighbours(
      {
        currency: own?.currency,
        price: stats ? price : undefined,
        negative: periods.find(({ name }) => name === 'negative_intervals')?.cells,
      },
      around.priced,
      inOrder(found.nearby),
      day,
    );
    const rows = onRows(price, input.resolution, zone);

    const coverage = sourcesFor(input.include).flatMap((source) => {
      const own = stored[source];
      if (!own) return [];
      const entry = coverageOf(toTimeline(own.series, day), {
        area: record,
        dataset: source,
        column: SOURCES[source].query.columns[0],
        files: filesRead([...call.searched, ensured]),
        newest: own.newest,
        now: getServices().now(),
        pending: pending.some(
          ({ dataset, period }) => dataset === source && monthsOf(day).includes(period),
        ),
      });
      return { area: record, entry, priceMarket: 'day_ahead' as const, zone };
    });
    const envelope = await buildSeriesEnvelope(ctx, {
      ...call,
      ensured: [ensured],
      gapsLimit: 'all',
      coverage,
      notes: [
        ...missingNotes(
          record,
          coverage.map(({ entry }) => entry),
          series,
          price,
        ),
        ...(found.hasSecondAuction && !stats
          ? [
              `${record.code} has prices from the second day-ahead auction for this day, which are other prices and aren't used here. Call eurogrid_get_prices with auction "second" to read them.`,
            ]
          : []),
        ...(conditions.some(({ usual_days: days }) => days > 0) ? [usualNote(baseline)] : []),
        ...zeroNote('load_forecast', [timestampZeroSpan(record.code, loadForecastZeros, zone)]),
        ...(measured.actual_load_mw
          ? zeroNote('load', [timelineZeroSpan(record.code, measured.actual_load_mw, zone)])
          : []),
        ...(outages && outages.units > outages.largest_units.length
          ? [outageUnitsNote(outages, record.code, day, zone)]
          : []),
        // Until every file is there, days and neighbours that seem absent may still come.
        ...(pending.length === 0
          ? [
              ...baselineGaps(conditions, stats ? lastNegative.unknown : []),
              ...neighbourNotes(around, neighbours, own?.currency),
              ...(input.include.includes('outages') ? outageNotes(outages, ensured.absent) : []),
            ]
          : []),
        ...(coverage.some(
          ({ entry }) => entry.dataset === 'wind_solar_forecast' && entry.present > 0,
        )
          ? [
              'The wind and solar forecast is the 18:00 value of the day before, some hours after the auction, so it is close to what bidders saw, not the same.',
            ]
          : []),
      ],
    });
    const isTooEarly = envelope.coverage.some(
      ({ dataset, outcome }) => dataset === 'prices' && outcome === 'not_yet_published',
    );
    notify(
      ctx,
      loadingNotice(envelope),
      isTooEarly
        ? 'The day-ahead price of this day is not published yet. Leave out date to read the newest day that has one.'
        : undefined,
    );
    return {
      ...envelope,
      market_day: {
        date: formatLocal(day.from, zone).slice(0, 10),
        weekday: weekdayOf(day, zone),
        intervals: price.start.length,
        interval_minutes: price.minutes[0] as number,
      },
      price:
        own && stats
          ? {
              currency: own.currency,
              mean: roundPrice(stats.mean),
              min: point(stats.min, zone),
              max: point(stats.max, zone),
              ...reported({
                unreported_intervals: price.start.length - stats.intervals || undefined,
              }),
              negative: {
                intervals: stats.negativeIntervals,
                hours: stats.negativeHours,
                spans: negativeSpans(price).map(({ from, to }) => ({
                  start: formatLocal(from, zone),
                  end: formatLocal(to, zone),
                })),
              },
              last_negative_day: lastNegative.date,
            }
          : null,
      conditions: conditions.map(({ usualDays: _, ...condition }) => condition),
      neighbours: neighbours.map((neighbour) => neighbourRow(neighbour, price)),
      ...(outages && { outages }),
      rows: figuresByRow(series, rows).flatMap((figures, i) =>
        Object.keys(figures).length > 0
          ? {
              start: formatLocal(rows.start[i] as number, zone),
              ...(input.resolution === 'native' && { duration_minutes: rows.minutes[i] }),
              ...figures,
            }
          : [],
      ),
    };
  },
  format: (result) => formatAnswer(result, { records: ['conditions'] }),
});

type Include = readonly ('actuals' | 'outages')[];

/** Whether a text is a date of the calendar or one of the words for a day. */
function isOneDay(text: string): boolean {
  if (/^(?:today|yesterday|tomorrow)$/i.test(text)) return true;
  if (!/^(?:19|20)\d{2}-\d{2}-\d{2}$/.test(text)) return false;
  const day = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(text);
}

function weekdayOf({ from }: Span, zone: string): string {
  const date = new Date(`${formatLocal(from, zone).slice(0, 10)}T00:00:00Z`);
  return date.toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'long' });
}

const sourcesFor = (include: Include): readonly Source[] =>
  include.includes('actuals') ? [...FORECASTS, ...ACTUALS] : FORECASTS;

/** The files of the day first, so that a call that runs out of time has those. */
function filesFor(include: Include, day: Span, { span }: Baseline): FileKey[] {
  const months = monthsOf({ from: span.from, to: day.to }).reverse();
  const ofDay = monthsOf(day);
  const files = months.flatMap((period) =>
    FORECASTS.map((dataset): FileKey => ({ dataset, period })),
  );
  if (include.includes('actuals')) {
    files.push(...ofDay.flatMap((period) => ACTUALS.map((dataset) => ({ dataset, period }))));
  }
  if (include.includes('outages')) {
    files.push(...ofDay.map((period): FileKey => ({ dataset: 'generation_outages', period })), {
      dataset: 'units',
      period: 'all',
    });
  }
  return files;
}

/** One dataset of the zone over the 29 days, and the start of its newest interval with a value in the files read. */
interface StoredSource {
  newest: number | null;
  series: StoredSeries[];
}

/**
 * Reads every series of the zone, one dataset at a time. Months are read whole, so that a fuel without a forecast in all 29
 * days is still known to have one at other times, and isn't taken for one the zone doesn't have.
 */
async function readZone(
  ctx: Context,
  read: ReadSlice,
  { record, span: day }: AreaWindow,
  { before, files, include }: { before: Span; files: readonly FileKey[]; include: Include },
) {
  const areas = [record.eic];
  const ofForecasts = monthsAround({ from: before.from, to: day.to });
  const ofActuals = monthsAround(day);
  const sources = await eachSlice(sourcesFor(include), ctx.signal, (source) =>
    read((db): [Source, StoredSource] => {
      const query: Omit<SeriesQuery, 'areas' | 'span'> = SOURCES[source].query;
      const isActual = ACTUALS.some((actual) => actual === source);
      return [
        source,
        {
          series: readSeries(db, { ...query, areas, span: isActual ? ofActuals : ofForecasts }),
          newest: newestInterval(db, { ...query, areas }, files).get(record.eic)?.from ?? null,
        },
      ];
    }),
  );
  const second = read((db) => readSeries(db, { ...SECOND_AUCTION, areas, span: day }));
  return {
    stored: Object.fromEntries(sources) as Record<(typeof FORECASTS)[number], StoredSource> &
      Partial<Record<(typeof ACTUALS)[number], StoredSource>>,
    hasSecondAuction: statsOf(toTimeline(second, day)) !== null,
  };
}

/** Numbered auctions first: where two series have a value, `toTimeline()` takes the first. */
function inOrder(series: readonly StoredSeries[]): StoredSeries[] {
  return MAIN_AUCTION.items.flatMap((item) => series.filter((each) => each.item === item));
}

/** Plant capacity out during the day, or undefined when no month of it has a file. */
async function readOutages(
  ctx: Context,
  read: ReadSlice,
  { record, span }: AreaWindow,
  ready: readonly FileKey[],
): Promise<z.infer<typeof outagesSchema> | undefined> {
  const has = (wanted: DatasetId) => ready.some(({ dataset }) => dataset === wanted);
  if (!has('generation_outages') || !has('units')) return;
  const registry = withMemory(getServices().units());
  const { matches } = await findOutages(read, ctx.signal, {
    span,
    datasets: ['generation_outages'],
    endOf: endFinder(new Set([record.eic]), undefined),
    inactive: false,
    moved: false,
    units: registry,
    windowIn: () => span,
  });
  const { byFuel, units } = outageTotals(
    matches.map(({ notice }) => notice),
    registry,
    span,
  );
  return { units: units.length, by_fuel: byFuel, largest_units: units.slice(0, LARGEST_UNITS) };
}

/** Points to `eurogrid_search_outages` when more units were out than `largest_units` lists, using the market day's offset bounds. */
function outageUnitsNote(
  outages: z.infer<typeof outagesSchema>,
  code: string,
  day: Span,
  zone: string,
): string {
  const from = formatLocal(day.from, zone);
  const to = formatLocal(day.to, zone);
  return `outages.largest_units lists ${outages.largest_units.length} of ${outages.units} units. For all of them, call eurogrid_search_outages with areas ["${code}"], from "${from}", to "${to}", units_limit ${outages.units} and limit 0.`;
}

/** Which outages are missing. A day has two months where it crosses into the next one in UTC. */
function outageNotes(outages: object | undefined, absent: readonly FileKey[]): string[] {
  if (!outages) {
    return ['No file with outages is published for this day, so outages is left out.'];
  }
  const months = absent.filter(({ dataset }) => dataset === 'generation_outages');
  return absentNotes(months, getServices().now());
}

/** One entry of `conditions`, with the days behind each usual figure for the notes. */
type Condition = z.infer<typeof conditionSchema> & {
  usualDays: Partial<Record<DriverField, number>>;
};

/** Stretches of the day as the clock shows them: `11:45-17:00`. */
function clockTimes(cells: Timeline, day: Span, zone: string): string[] {
  const clock = (at: number) => (at === day.to ? '24:00' : formatLocal(at, zone).slice(11, 16));
  return stretchesOf(cells).map(({ from, to }) => `${clock(from)}-${clock(to)}`);
}

function neighbourRow(neighbour: NeighbourPrices, own: Timeline): z.infer<typeof neighbourSchema> {
  const { area, meanInNegative, minutes, unreported } = neighbour;
  return {
    code: area.code,
    name: area.name,
    currency: neighbour.currency,
    mean_price: roundPrice(neighbour.mean),
    negative_intervals: neighbour.negativeIntervals,
    ...reported({
      mean_price_in_negative_intervals: meanInNegative,
      interval_minutes: minutes === own.minutes[0] ? undefined : minutes,
      intervals_at_same_price: neighbour.intervalsAtSamePrice,
      unreported_intervals: unreported || undefined,
    }),
  };
}

/** What the zone lacks on the day, by the reason, and what that takes out of the answer. `day` holds its price intervals. */
function missingNotes(
  { code, reports }: AreaRecord,
  entries: readonly CoverageEntry[],
  series: DriverSeries,
  day: Timeline,
): string[] {
  // The envelope has a note on a dataset the zone never publishes.
  const without = (outcome: CoverageEntry['outcome']) =>
    entries
      .filter(
        (entry) =>
          entry.outcome === outcome &&
          (outcome !== 'not_reported' || reports.includes(entry.dataset)),
      )
      .map(({ dataset }) => SOURCES[dataset as Source].name);

  // A dataset with nothing at all is named by its outcome, which leaves the gaps inside the others.
  const settled = new Set(
    entries
      .filter(({ outcome, present }) => present > 0 && outcome !== 'loading')
      .map(({ dataset }) => dataset),
  );
  const none: string[] = [];
  const part: string[] = [];
  for (const [field, t] of Object.entries(series) as [DriverField, Timeline][]) {
    if (field === 'residual_load_mw' || !settled.has(FIELD_SOURCES[field])) continue;
    const values = onGrid(t, day);
    if (values.every(Number.isNaN)) none.push(field);
    else if (values.some(Number.isNaN)) part.push(field);
  }

  const forecasts = entries.filter(
    ({ dataset }) => dataset === 'load_forecast' || dataset === 'wind_solar_forecast',
  );
  const residual = series.residual_load_mw && onGrid(series.residual_load_mw, day);
  const isResidualLost =
    (residual?.every(Number.isNaN) ?? true) &&
    forecasts.some(({ dataset }) => settled.has(dataset)) &&
    forecasts.every(({ outcome }) => outcome !== 'loading');
  const list = (text: string, names: readonly string[]) =>
    names.length > 0 ? [`${text}: ${names.join(', ')}.`] : [];
  return [
    ...list('Not published yet for this day', without('not_yet_published')),
    ...list('Due for this day, but absent from the platform', without('missing_upstream')),
    ...list(`Not published for ${code}`, without('not_reported')),
    ...list('Published for this zone on other days, but not on this one', none),
    ...(part.length > 0
      ? [
          `Published for part of this day only: ${part.join(', ')}. A mean is left out where its period reaches into a gap; rows holds what there is.`,
        ]
      : []),
    ...(isResidualLost
      ? [
          'Residual load needs the load forecast and every wind and solar forecast the zone publishes, so it is left out.',
        ]
      : []),
  ];
}

/** What `usual` is made of. */
function usualNote({ isWeekend }: Baseline): string {
  return isWeekend
    ? 'usual is the mean of the Saturdays and Sundays among the 28 days before, at the same clock times, so it already has the lower load of a weekend. usual_days counts those with data.'
    : 'usual is the mean of the working days (Monday to Friday) among the 28 days before, at the same clock times. usual_days counts those with data. Public holidays count as working days, this day included.';
}

/** Which usual figures rest on fewer days, and which days `last_negative_day` can't tell about. */
function baselineGaps(conditions: readonly Condition[], unknown: readonly string[]): string[] {
  if (conditions.every(({ usual_days: days }) => days === 0)) {
    return ['The 28 days before have no data here to say what is usual.'];
  }
  const fewer = new Map<string, number>();
  for (const { usual_days: most, usualDays } of conditions) {
    for (const [field, days] of Object.entries(usualDays)) {
      if (days < most) fewer.set(field, Math.min(days, fewer.get(field) ?? days));
    }
  }
  return [
    ...(fewer.size > 0
      ? [
          `Usual figures from fewer days than usual_days, because the rest have gaps: ${[...fewer].map(([field, days]) => `${field} (${days})`).join(', ')}.`,
        ]
      : []),
    ...(unknown.length > 0
      ? [
          `last_negative_day can't tell about days without complete prices: ${rangesOf(unknown).join(', ')}.`,
        ]
      : []),
  ];
}

/** Dates in order, with a run of days as one range. */
function rangesOf(dates: readonly string[]): string[] {
  const runs: { first: string; last: string }[] = [];
  for (const date of dates) {
    const run = runs.at(-1);
    if (run && Date.parse(date) - Date.parse(run.last) === DAY_MS) run.last = date;
    else runs.push({ first: date, last: date });
  }
  return runs.map(({ first, last }) => (first === last ? first : `${first} to ${last}`));
}

/** Which neighbours have no price to show, and which can't be compared. */
function neighbourNotes(
  { priced, unpriced }: ReturnType<typeof neighboursOn>,
  shown: readonly NeighbourPrices[],
  currency: string | undefined,
): string[] {
  const list = (areas: readonly AreaRecord[]) =>
    areas.map(({ code, name }) => `${code} (${name})`).join(', ');
  const absent = priced.filter((area) => shown.every((each) => each.area !== area));
  const foreign = Map.groupBy(
    currency === undefined ? [] : shown.filter((each) => each.currency !== currency),
    (each) => each.currency,
  );
  return [
    ...(absent.length > 0
      ? [
          shown.length > 0
            ? `Neighbours without a day-ahead price for this day: ${list(absent)}.`
            : 'No neighbour has a day-ahead price for this day.',
        ]
      : []),
    ...(unpriced.length > 0
      ? [`Neighbours that publish no prices, so they aren't listed: ${list(unpriced)}.`]
      : []),
    ...[...foreign].map(
      ([other, zones]) =>
        `Prices in ${other} aren't converted, so don't compare them with those in ${currency}: ${zones.map(({ area }) => area.code).join(', ')}.`,
    ),
  ];
}
