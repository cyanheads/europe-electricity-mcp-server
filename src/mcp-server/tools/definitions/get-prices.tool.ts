/**
 * @fileoverview eurogrid_get_prices: day-ahead and intraday auction prices by zone, each auction and currency on its own.
 * @module mcp-server/tools/definitions/get-prices
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { DATASETS } from '@/data/datasets.js';
import { countLimit } from '@/mcp-server/tools/count-limit.js';
import {
  buildSeriesEnvelope,
  gapsNotice,
  loadingNotice,
  notify,
  point,
} from '@/mcp-server/tools/envelope.js';
import {
  AREA_ERRORS,
  LOAD_ERRORS,
  STAGING_ERRORS,
  WINDOW_ERRORS,
} from '@/mcp-server/tools/errors.js';
import {
  AREAS_ALIASES,
  areasInput,
  choiceInput,
  gapsLimitInput,
  offsetInput,
  resolutionInput,
  sentValue,
  stageInput,
  WINDOW_ALIASES,
  windowInputs,
} from '@/mcp-server/tools/inputs.js';
import {
  nativeDuration,
  noticeFields,
  noticeTrailer,
  pagedFields,
  pointField,
  seriesEnvelopeFields,
  stagedFields,
} from '@/mcp-server/tools/output-schemas.js';
import { pageNotice, pageOfSources, type RowSource, reported } from '@/mcp-server/tools/page.js';
import { formatAnswer } from '@/mcp-server/tools/render.js';
import { checkStaging, stageWindow } from '@/mcp-server/tools/staging.js';
import {
  type AreaWindow,
  isUnsettled,
  newestMarketDay,
  resolveAreaWindows,
} from '@/mcp-server/tools/windows.js';
import { getServices } from '@/services/app-services.js';
import { newestInterval, readSeries } from '@/services/cache/reader.js';
import { filesRead, type ReadSlice, withFiles } from '@/services/cache/serve-call.js';
import { roundPrice } from '@/services/rounding.js';
import { aggregate, isLongerThanHour } from '@/services/series/aggregate.js';
import { coverageOf } from '@/services/series/coverage.js';
import {
  AUCTION_ITEMS,
  AUCTIONS,
  type Auction,
  byCurrency,
  currencyNotes,
  intervalsIn,
} from '@/services/series/price-series.js';
import { monthsAround } from '@/services/series/side-by-side.js';
import { eachSlice } from '@/services/series/slices.js';
import { type Stats, statsOf } from '@/services/series/stats.js';
import { toTimeline } from '@/services/series/timeline.js';
import { monthsOf } from '@/services/time/window.js';
import { formatLocal } from '@/services/time/zones.js';
import type {
  AreaRecord,
  CoverageEntry,
  FileKey,
  Resolution,
  Span,
  StoredSeries,
  Timeline,
} from '@/services/types.js';

const HOUR = 3600;
const MAX_DAYS = 366;
const LIMIT = countLimit({ default: 100, cap: 7000 });

/** The two day-ahead auctions by name, also by what traders call them. */
const AUCTION_NAMES: ReadonlyMap<string, string> = new Map([
  ['main', 'main'],
  ['second', 'second'],
  ['coupled', 'main'],
  ['sdac', 'main'],
  ['exaa', 'second'],
]);

/** Where `day_ahead:2` is an auction of its own. Denmark publishes the main price again under it (R9). */
const SECOND_AUCTION_ZONES: ReadonlySet<string> = new Set(['DE_LU', 'AT', 'DE_AT_LU']);

const auctionField = z
  .enum(AUCTIONS)
  .describe(
    'Which auction: the main or the second day-ahead one, or one of the three intraday ones.',
  );
const currencyField = z.string().describe('Currency of the prices, per MWh. Never converted.');

const rowSchema = z
  .object({
    area: z.string().describe('Zone code.'),
    auction: auctionField,
    currency: currencyField,
    start: z.string().describe('Start of the row, local time of the market day.'),
    duration_minutes: nativeDuration,
    price: z
      .number()
      .describe('Price per MWh as published, or the mean where a row spans several intervals.'),
    min: z
      .number()
      .optional()
      .describe('Lowest price in the row. Only where a row spans several published intervals.'),
    max: z.number().optional().describe('Highest price in the row, on the same rows as min.'),
    negative_intervals: z
      .number()
      .int()
      .optional()
      .describe('Published intervals below 0 in the row, on the same rows as min.'),
    negative_hours: z
      .number()
      .optional()
      .describe(
        'Hours below 0 in the row. Only on day, week and month rows; compare these and not the intervals, whose length differs between zones and years.',
      ),
    unreported_intervals: z
      .number()
      .int()
      .optional()
      .describe('Published intervals without a price in the row, which the mean leaves out.'),
  })
  .describe('One row.');
type Row = z.infer<typeof rowSchema>;

const summarySchema = z
  .object({
    area: z.string().describe('Zone code.'),
    auction: auctionField,
    currency: currencyField,
    mean: z.number().describe('Mean price over the published intervals, weighted by time.'),
    min: pointField('Lowest price; the first interval that has it.'),
    max: pointField('Highest price; the first interval that has it.'),
    intervals: z.number().int().describe('Published intervals with a price.'),
    negative_intervals: z.number().int().describe('Those with a price below 0.'),
    negative_hours: z.number().describe('Hours with a price below 0.'),
  })
  .describe('One zone and auction.');

export const getPrices = tool('eurogrid_get_prices', {
  title: 'eurogrid_get_prices',
  description:
    "Get wholesale electricity prices from the day-ahead or intraday auctions for any number of European price zones, with the mean, lowest and highest price and the hours below zero per zone. Omit areas to compare every zone. Countries with several price zones (Italy, Sweden, Norway, Denmark) return each zone. Prices are in the published currency per MWh. For the forecasts and conditions behind one zone's prices on a day use eurogrid_get_price_drivers.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    areas: areasInput('Omit for every price zone.'),
    ...windowInputs({
      clock: "the market's clock (Central European time in nearly every zone)",
      defaultWindow:
        'the newest published market day, which is tomorrow from early afternoon Central European time; for the price right now pass "now" as both',
      maxDays: MAX_DAYS,
    }),
    market: choiceInput(
      ['day_ahead', 'intraday'],
      'day_ahead',
      'intraday returns the intraday auctions, which few zones publish.',
    ),
    auction: z
      .preprocess(
        (value) => sentValue(value, (text) => AUCTION_NAMES.get(text.toLowerCase()) ?? text),
        z.enum(['main', 'second']).default('main'),
      )
      .describe(
        'Day-ahead only. main is the coupled European auction where there is one. second is the separate auction published for Germany-Luxembourg and Austria.',
      ),
    resolution: resolutionInput(),
    limit: LIMIT.schema,
    offset: offsetInput,
    gaps_limit: gapsLimitInput,
    stage: stageInput,
  }),
  inputAliases: { ...AREAS_ALIASES, ...WINDOW_ALIASES },
  output: z.object({
    ...seriesEnvelopeFields,
    summary: z
      .array(summarySchema)
      .describe(
        'Figures over published intervals, one entry per zone and auction with a price: EUR first, then each other currency, cheapest first within a currency and auction.',
      ),
    ...pagedFields(rowSchema, 'Prices by start, then zone, then auction.'),
    ...stagedFields,
  }),
  enrichment: noticeFields,
  enrichmentTrailer: noticeTrailer,
  errors: [...AREA_ERRORS, ...WINDOW_ERRORS, ...LOAD_ERRORS, ...STAGING_ERRORS],

  async handler(input, ctx) {
    checkStaging(input.stage);
    const { limit, notice: lowered } = LIMIT.apply(input.limit);
    const auctions = auctionsOf(input);
    const isSecond = auctions.includes('second');
    const call = await resolveAreaWindows(
      ctx,
      isSecond && !input.areas ? { ...input, areas: ['DE-LU', 'AT'] } : input,
      {
        use: 'price',
        maxDays: MAX_DAYS,
        newest: {
          dataset: 'prices',
          columns: ['price'],
          items: auctions.flatMap((each) => AUCTION_ITEMS[each]),
        },
        defaultWindow: newestMarketDay,
        ignorePublished: isSecond,
      },
    );
    const files = monthsOf(call.span).map((period): FileKey => ({ dataset: 'prices', period }));

    const { ensured, isPending, read } = await withFiles(ctx, files, async (ensured, slice) => {
      const isPending = isUnsettled(ensured);
      return {
        ensured,
        isPending,
        read: await eachSlice(call.areas, ctx.signal, (area) =>
          readZone(slice, area, {
            auctions,
            files: filesRead([...call.searched, ensured]),
            isPending,
            resolution: input.resolution,
          }),
        ),
      };
    });
    // Nobody asked for the zones that have no such auction, so without `areas` they are left out. If that leaves neither of
    // the two that hold a second auction, both stay to say so.
    const published = read.filter(({ publishes }) => publishes);
    const zones = input.areas || (isSecond && published.length === 0) ? read : published;
    const kept = new Set(zones.map(({ record }) => record));

    const prices = zones.flatMap((zone) => zone.prices);
    const envelope = await buildSeriesEnvelope(ctx, {
      ...call,
      resolution: {
        ...call.resolution,
        areas: call.resolution.areas.flatMap((area) =>
          kept.has(area.record) ? { ...area, input: input.areas ? area.input : null } : [],
        ),
      },
      ensured: [ensured],
      gapsLimit: input.gaps_limit,
      coverage: zones.map(({ entry, record, zone }) => ({
        area: record,
        entry,
        priceMarket: input.market,
        zone,
      })),
      notes: [
        ...(input.market === 'intraday' && input.auction === 'second'
          ? ['auction applies to day-ahead prices only and was not used.']
          : []),
        // Until every file is there, a zone without prices may still turn out to have some.
        ...(isPending ? [] : auctionNotes(zones, auctions)),
        ...(zones.some(({ entry }) => entry.gaps.some(({ state }) => state !== 'missing'))
          ? [`Some prices are not published yet. When to expect them: ${DATASETS.prices.due}`]
          : []),
        ...currencyNotes(
          prices.flatMap(({ area, auction, currency, prices: { start }, stats, zone }) =>
            stats ? { area, auction, currency, from: start[0] as number, zone } : [],
          ),
        ),
      ],
    });
    const page = await pageOfSources(
      prices.map(({ rows }) => rows),
      input.offset,
      limit,
      ctx.signal,
    );
    const { notice: unstaged, ...staged } = await stageWindow(ctx, {
      tool: 'eurogrid_get_prices',
      input,
      envelope,
      sources: input.stage ? prices.map((series) => rowsOf(series, 'native')) : [],
      columns: {
        duration_minutes: 'INTEGER',
        area: 'VARCHAR',
        auction: 'VARCHAR',
        currency: 'VARCHAR',
        price: 'DOUBLE',
      },
    });
    notify(
      ctx,
      loadingNotice(envelope),
      lowered,
      pageNotice(page, input.offset, envelope.window),
      gapsNotice(envelope),
      unstaged,
    );
    return {
      ...envelope,
      summary: summaryOf(prices),
      ...page,
      ...staged,
    };
  },
  format: (result) => formatAnswer(result),
});

/** Intraday auctions have no main and second. */
function auctionsOf(input: { auction: 'main' | 'second'; market: 'day_ahead' | 'intraday' }) {
  const auctions: readonly Auction[] =
    input.market === 'intraday' ? ['intraday_1', 'intraday_2', 'intraday_3'] : [input.auction];
  return auctions;
}

/** One auction of one zone in one currency. */
interface PriceSeries {
  area: string;
  auction: Auction;
  currency: string;
  prices: Timeline;
  rows: RowSource<Row>;
  stats: Stats | null;
  zone: string;
}

/** What the answer says about one zone. */
interface ZonePrices {
  entry: CoverageEntry;
  prices: PriceSeries[];
  /** Whether the zone has any of the auctions in the window's months. */
  publishes: boolean;
  record: AreaRecord;
  /** Intervals without a main price for which the second auction has one. */
  secondInGaps: number;
  zone: string;
}

/** Reads and reduces one zone. */
function readZone(
  read: ReadSlice,
  { record, span, zone }: AreaWindow,
  {
    auctions,
    files,
    isPending,
    resolution,
  }: {
    auctions: readonly Auction[];
    files: readonly FileKey[];
    isPending: boolean;
    resolution: Resolution;
  },
): ZonePrices {
  const has = (auction: Auction) => auction !== 'second' || SECOND_AUCTION_ZONES.has(record.code);
  const items = auctions.filter(has).flatMap((auction) => AUCTION_ITEMS[auction]);
  const areas = [record.eic];
  // The months are read whole, so that a day without any price still has the interval length of the days around it.
  const whole = monthsAround(span);
  const { newest, second, stored } = read((db) => {
    const seriesOf = (wanted: readonly string[]) =>
      readSeries(db, { dataset: 'prices', columns: ['price'], items: wanted, areas, span: whole });
    return {
      stored: seriesOf(items),
      second: auctions.includes('main') && has('second') ? seriesOf(AUCTION_ITEMS.second) : [],
      newest: newestInterval(db, { dataset: 'prices', columns: ['price'], items, areas }, files),
    };
  });

  // Coverage counts an interval once, whichever auction priced it: the third intraday auction is only for part of a day.
  const priced = toTimeline(inOrder(stored, items), span);
  const publishes = auctions.includes('main') || stored.length > 0;
  const entry = coverageOf(priced, {
    area: publishes ? record : { ...record, reports: [] },
    dataset: 'prices',
    column: auctions.includes('main') || auctions.includes('second') ? 'price' : 'intraday',
    newest: newest.get(record.eic)?.from ?? null,
    pending: isPending,
    now: getServices().now(),
  });
  const prices = auctions.flatMap((auction) => {
    const own = inOrder(stored, AUCTION_ITEMS[auction]);
    return byCurrency(own, span).map(({ currency, series, span: part }) => {
      const prices = toTimeline(series, part);
      const base = { area: record.code, auction, currency, prices, zone };
      return { ...base, stats: statsOf(prices), rows: rowsOf(base, resolution) };
    });
  });
  const secondInGaps =
    second.length > 0 && entry.gaps.length > 0
      ? countIn(
          toTimeline(second, span),
          entry.gaps.map((gap) => gap.span),
        )
      : 0;
  return { entry, prices, publishes, record, secondInGaps, zone };
}

/** The series of these items, in the order the items are listed: `toTimeline()` takes the first one with a value. */
function inOrder(series: readonly StoredSeries[], items: readonly string[]): StoredSeries[] {
  return items.flatMap((item) => series.filter((each) => each.item === item));
}

/** Intervals with a value that start inside one of the spans. */
function countIn(t: Timeline, spans: readonly Span[]): number {
  const isIn = (at: number) => spans.some(({ from, to }) => at >= from && at < to);
  return t.value.reduce(
    (count, value, i) => count + (!Number.isNaN(value) && isIn(t.start[i] as number) ? 1 : 0),
    0,
  );
}

/** A row for each bucket with a price. A row over one published interval holds the published price alone. */
function rowsOf(
  { area, auction, currency, prices, zone }: Omit<PriceSeries, 'rows' | 'stats'>,
  to: Resolution,
): RowSource<Row> {
  const { start: starts, value } = prices;
  if (to === 'native') {
    return {
      start: starts,
      has: (i) => !Number.isNaN(value[i]),
      row: (i) => ({
        area,
        auction,
        currency,
        start: formatLocal(starts[i] as number, zone),
        duration_minutes: prices.minutes[i],
        price: value[i] as number,
      }),
    };
  }
  const buckets = aggregate(prices, to, zone);
  const { absent, max, mean, min, negative, negativeSeconds, start } = buckets;
  const intervals = intervalsIn(prices, buckets);
  return {
    start,
    has: (i) => !Number.isNaN(mean[i]),
    row: (i) => {
      const price = mean[i] as number;
      const row = { area, auction, currency, start: formatLocal(start[i] as number, zone) };
      if (intervals[i] === 1) return { ...row, price };
      return {
        ...row,
        price: roundPrice(price),
        ...reported({
          min: min[i],
          max: max[i],
          negative_intervals: negative[i],
          negative_hours: isLongerThanHour(to) ? (negativeSeconds[i] as number) / HOUR : undefined,
          unreported_intervals: absent[i] || undefined,
        }),
      };
    },
  };
}

/** EUR, then the other currencies by name. Prices are ranked only inside one currency and auction. */
function summaryOf(prices: readonly PriceSeries[]) {
  const rank = ({ currency }: PriceSeries) => (currency === 'EUR' ? '' : currency);
  return prices
    .flatMap((series) => (series.stats ? { series, stats: series.stats } : []))
    .sort(
      (a, b) =>
        rank(a.series).localeCompare(rank(b.series)) ||
        AUCTIONS.indexOf(a.series.auction) - AUCTIONS.indexOf(b.series.auction) ||
        a.stats.mean - b.stats.mean,
    )
    .map(({ series: { area, auction, currency, zone }, stats }) => ({
      area,
      auction,
      currency,
      mean: roundPrice(stats.mean),
      min: point(stats.min, zone),
      max: point(stats.max, zone),
      intervals: stats.intervals,
      negative_intervals: stats.negativeIntervals,
      negative_hours: stats.negativeHours,
    }));
}

/** What a reader has to know about the auctions: which prices stand beside a gap, and which zones have none. */
function auctionNotes(zones: readonly ZonePrices[], auctions: readonly Auction[]): string[] {
  if (auctions.includes('main')) {
    return zones.flatMap(({ record, secondInGaps }) =>
      secondInGaps > 0
        ? `${record.code} has a price from the second auction for ${secondInGaps} ${secondInGaps === 1 ? 'interval' : 'intervals'} in which the main one has none. It is another price and isn't filled in here: pass auction "second" to read it.`
        : [],
    );
  }
  const without = zones.flatMap(({ publishes, record }) => (publishes ? [] : record.code));
  return auctions.includes('second') ? secondNotes(without) : intradayNotes(zones, without);
}

function secondNotes(without: readonly string[]): string[] {
  if (without.length === 0) return [];
  return [
    `No second day-ahead auction is published for ${without.join(', ')} in these months. Only Germany-Luxembourg and Austria have one. Leave out auction for the main prices.`,
    ...(without.includes('DE_AT_LU')
      ? ['Until 2018-09-30 the second auction is filed under AT alone. Ask for "Austria".']
      : []),
  ];
}

function intradayNotes(zones: readonly ZonePrices[], without: readonly string[]): string[] {
  if (zones.length === 0) {
    return [
      'No zone has intraday auction prices in these months. Leave out market for the day-ahead prices.',
    ];
  }
  const countOf = ({ prices }: ZonePrices, auction: Auction) =>
    prices.reduce(
      (sum, series) => sum + (series.auction === auction ? (series.stats?.intervals ?? 0) : 0),
      0,
    );
  const notes: string[] = [];
  if (without.length > 0) {
    notes.push(
      `No intraday auction prices are published for ${without.join(', ')} in these months. Leave out market for the day-ahead prices, or leave out areas for the zones that have intraday ones.`,
    );
  }
  if (zones.some((zone) => countOf(zone, 'intraday_3') > 0)) {
    notes.push(
      'intraday_3 covers only the hours from noon to midnight, so its mean, minimum and maximum are not comparable with those of the other auctions.',
    );
  }
  const partial = zones.flatMap((zone) =>
    (['intraday_1', 'intraday_2'] as const).flatMap((auction) => {
      const count = countOf(zone, auction);
      const { present } = zone.entry;
      return present > count ? `${zone.record.code} ${auction} (${count} of ${present})` : [];
    }),
  );
  if (partial.length > 0) {
    notes.push(
      `Coverage counts an interval that any intraday auction priced. These auctions priced fewer of them: ${partial.join(', ')}.`,
    );
  }
  return notes;
}
