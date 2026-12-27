/**
 * @fileoverview eurogrid_get_imbalance_prices: what parties out of balance paid or were paid, beside the system's own balance.
 * @module mcp-server/tools/definitions/get-imbalance-prices
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { countLimit } from '@/mcp-server/tools/count-limit.js';
import {
  type AreaCoverage,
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
  sizeErrors,
  WINDOW_ERRORS,
} from '@/mcp-server/tools/errors.js';
import {
  AREAS_ALIASES,
  areasInput,
  gapsLimitInput,
  offsetInput,
  resolutionInput,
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
import { type AreaWindow, resolveAreaWindows } from '@/mcp-server/tools/windows.js';
import { getServices } from '@/services/app-services.js';
import { newestInterval, readSeries } from '@/services/cache/reader.js';
import { filesRead, type ReadSlice, withFiles } from '@/services/cache/serve-call.js';
import { roundPower, roundPrice } from '@/services/rounding.js';
import { aggregate } from '@/services/series/aggregate.js';
import { coverageOf } from '@/services/series/coverage.js';
import {
  addUp,
  energyIn,
  filesVolumes,
  rankedVolumes,
  STATUSES,
  statusRank,
  type VolumeSource,
  type VolumeTimeline,
  volumeSourceOf,
} from '@/services/series/imbalance-volume.js';
import {
  byCurrency,
  currencyNotes,
  intervalsIn,
  valuesOn,
} from '@/services/series/price-series.js';
import { monthsAround } from '@/services/series/side-by-side.js';
import { checkRequestSize, eachSlice } from '@/services/series/slices.js';
import { statsOf } from '@/services/series/stats.js';
import { toTimeline } from '@/services/series/timeline.js';
import { monthsOf } from '@/services/time/window.js';
import { formatLocal } from '@/services/time/zones.js';
import type {
  AreaRecord,
  FileKey,
  Resolution,
  Span,
  StoredSeries,
  Timeline,
} from '@/services/types.js';

const HOUR = 3600;
const DAY = 86_400;
const MAX_DAYS = 366;
const LIMIT = countLimit({ default: 100, cap: 5000 });

/** Regulation (EU) 2017/2195, Article 55, Table 2 (R13). */
const PAYMENT =
  'Surplus price: paid to a party with a surplus when positive, paid by it when negative. Deficit price: paid by a party with a deficit when positive, paid to it when negative.';

const COMPONENTS = [
  'surplus_scarcity',
  'surplus_incentive',
  'surplus_financial_neutrality',
  'deficit_scarcity',
  'deficit_incentive',
  'deficit_financial_neutrality',
] as const;
const FIGURES = ['surplus', 'deficit', ...COMPONENTS] as const;
type Figure = (typeof FIGURES)[number];

const component = (description: string) => z.number().optional().describe(description);

const rowSchema = z
  .object({
    area: z.string().describe('Area code.'),
    start: z.string().describe('Start of the row, local time.'),
    duration_minutes: nativeDuration,
    currency: z.string().optional().describe('Currency of the prices, per MWh. Never converted.'),
    surplus_price: z.number().optional().describe('Price for a surplus; payment says who pays.'),
    deficit_price: z.number().optional().describe('Price for a deficit; payment says who pays.'),
    components: z
      .object({
        surplus_scarcity: component('Scarcity part of the surplus price.'),
        surplus_incentive: component('Incentive part of the surplus price.'),
        surplus_financial_neutrality: component('Financial neutrality part of the surplus price.'),
        deficit_scarcity: component('Scarcity part of the deficit price.'),
        deficit_incentive: component('Incentive part of the deficit price.'),
        deficit_financial_neutrality: component('Financial neutrality part of the deficit price.'),
      })
      .optional()
      .describe('Parts of the prices, per MWh, where the area states them.'),
    system_volume_mwh: z
      .number()
      .optional()
      .describe(
        'Net imbalance of the whole system: positive when it was long, negative when it was short.',
      ),
    volume_status: z
      .enum(STATUSES)
      .optional()
      .describe(
        'Least final status among the volumes summed across intervals and control areas. Absent without a volume.',
      ),
    status: z
      .enum(STATUSES)
      .optional()
      .describe(
        'Whether the prices are final; the least final one in a coarser row. not_stated: the area gives no status. Absent on a row without a price.',
      ),
    unreported_intervals: z
      .number()
      .int()
      .optional()
      .describe('Published intervals without a price in the row, which the means leave out.'),
    unreported_volume_intervals: z
      .number()
      .int()
      .optional()
      .describe('Published intervals without a volume in the row, which the sum leaves out.'),
  })
  .describe('One row.');
type Row = z.infer<typeof rowSchema>;

const priceStats = (side: string) =>
  z
    .object({
      mean: z.number().describe('Mean over the published intervals, weighted by time.'),
      min: pointField('Lowest price; the first interval that has it.'),
      max: pointField('Highest price; the first interval that has it.'),
      negative_intervals: z.number().int().describe('Intervals with a price below 0.'),
    })
    .optional()
    .describe(`The ${side} price. Absent where none is published.`);

const summarySchema = z
  .object({
    area: z.string().describe('Area code.'),
    currency: z.string().optional().describe('Currency of the prices, per MWh. Never converted.'),
    single_price: z
      .boolean()
      .optional()
      .describe('Whether the surplus and the deficit price are the same in every interval.'),
    surplus: priceStats('surplus'),
    deficit: priceStats('deficit'),
    system_volume_mwh: z
      .number()
      .optional()
      .describe(
        'Net imbalance of the system, added up over the published intervals: positive when it was long. Coverage says how many have one.',
      ),
    volume_status: z
      .object({
        final: z.number().int().describe('Intervals with a final volume.'),
        provisional: z.number().int().describe('Intervals whose volume can still change.'),
        not_stated: z.number().int().describe('Intervals whose volume comes without a status.'),
      })
      .optional()
      .describe(
        'Native volume intervals counted once each, independently of prices and paging. Absent without a volume.',
      ),
    volume_area: z
      .string()
      .optional()
      .describe('Area the volume is for, where it is not the area itself.'),
    status: z
      .object({
        final: z.number().int().describe('Intervals with a final price.'),
        provisional: z.number().int().describe('Intervals whose price can still change.'),
        not_stated: z.number().int().describe('Intervals whose price comes without a status.'),
      })
      .describe('How final the prices are.'),
  })
  .describe('One area, or one currency of an area that changed it.');
type Summary = z.infer<typeof summarySchema>;

export const getImbalancePrices = tool('eurogrid_get_imbalance_prices', {
  title: 'eurogrid_get_imbalance_prices',
  description:
    "Get what the grid operator paid or charged parties that were out of balance: the price for a surplus and for a deficit, the system's surplus or deficit, and whether the figures are final. Prices are per MWh in the published currency. For capacity payments use eurogrid_get_contracted_reserves.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    areas: areasInput('Omit for every imbalance area.'),
    ...windowInputs({
      clock: "the area's own time",
      defaultWindow: 'the last 24 published hours',
      maxDays: MAX_DAYS,
    }),
    resolution: resolutionInput('native'),
    limit: LIMIT.schema,
    offset: offsetInput,
    gaps_limit: gapsLimitInput,
    stage: stageInput,
  }),
  inputAliases: { ...AREAS_ALIASES, ...WINDOW_ALIASES },
  output: z.object({
    ...seriesEnvelopeFields,
    payment: z.string().describe('Who pays whom, by the sign of each price.'),
    summary: z
      .array(summarySchema)
      .describe('Figures over published intervals, one entry per area with a price or a volume.'),
    ...pagedFields(rowSchema, 'Prices and volumes by start, then area.'),
    ...stagedFields,
  }),
  enrichment: noticeFields,
  enrichmentTrailer: noticeTrailer,
  errors: [
    ...AREA_ERRORS,
    ...WINDOW_ERRORS,
    ...sizeErrors('areas'),
    ...LOAD_ERRORS,
    ...STAGING_ERRORS,
  ],

  async handler(input, ctx) {
    checkStaging(input.stage);
    const { limit, notice: lowered } = LIMIT.apply(input.limit);
    const call = await resolveAreaWindows(ctx, input, {
      use: 'imbalance',
      maxDays: MAX_DAYS,
      newest: { dataset: 'imbalance_prices', columns: ['surplus', 'deficit'] },
      defaultWindow: (newestEnd) => ({ from: newestEnd - DAY, to: newestEnd }),
    });
    checkRequestSize(call.areas, (call.span.to - call.span.from) / DAY, 'areas');

    const months = monthsOf(call.span);
    const files = (['imbalance_prices', 'imbalance_volumes'] as const).flatMap((dataset) =>
      months.map((period): FileKey => ({ dataset, period })),
    );
    const { areas, ensured } = await withFiles(ctx, files, async (ensured, read) => ({
      ensured,
      areas: await eachSlice(call.areas, ctx.signal, (area) =>
        readArea(read, area, {
          files: filesRead([...call.searched, ensured]),
          isPending: (dataset) =>
            [...ensured.pending, ...ensured.failed.map(({ file }) => file)].some(
              (file) => file.dataset === dataset,
            ),
          resolutions: [
            ...new Set(input.stage ? [input.resolution, 'native' as const] : [input.resolution]),
          ],
        }),
      ),
    }));

    const parts = areas.flatMap((area) => area.parts);
    const envelope = await buildSeriesEnvelope(ctx, {
      ...call,
      ensured: [ensured],
      gapsLimit: input.gaps_limit,
      coverage: coverageOnce(areas.flatMap(({ coverage }) => coverage)),
      notes: notesOn(areas),
    });
    const page = await pageOfSources(
      parts.flatMap(({ rows }) => rows[0] ?? []),
      input.offset,
      limit,
      ctx.signal,
    );
    const { notice: unstaged, ...staged } = await stageWindow(ctx, {
      tool: 'eurogrid_get_imbalance_prices',
      input,
      envelope,
      sources: input.stage ? parts.flatMap(({ rows }) => rows.at(-1) ?? []) : [],
      columns: {
        duration_minutes: 'INTEGER',
        area: 'VARCHAR',
        currency: 'VARCHAR',
        surplus_price: 'DOUBLE',
        deficit_price: 'DOUBLE',
        components_surplus_scarcity: 'DOUBLE',
        components_surplus_incentive: 'DOUBLE',
        components_surplus_financial_neutrality: 'DOUBLE',
        components_deficit_scarcity: 'DOUBLE',
        components_deficit_incentive: 'DOUBLE',
        components_deficit_financial_neutrality: 'DOUBLE',
        system_volume_mwh: 'DOUBLE',
        status: 'VARCHAR',
        volume_status: 'VARCHAR',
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
      payment: PAYMENT,
      summary: parts.flatMap(({ summary }) => summary ?? []),
      ...page,
      ...staged,
    };
  },
  format: (result) => formatAnswer(result),
});

/** One area over one currency's part of the window. */
interface Part {
  /** Set where a price is published. */
  currency?: { from: number; name: string };
  /**
   * Whether the deficit price is the lower one in most intervals. The payment rule makes it the higher one, but some areas
   * filed their prices by another convention in the platform's first years.
   */
  isReversed: boolean;
  /** One source for each resolution asked for. */
  rows: RowSource<Row>[];
  summary?: Summary;
  /** Which of the two prices are 0 in most intervals while the other isn't. */
  zeroSides: ('deficit' | 'surplus')[];
}

/** What the answer says about one area. */
interface AreaFigures {
  coverage: AreaCoverage[];
  parts: Part[];
  record: AreaRecord;
  volume: Volume;
  zone: string;
}

/** The system volume that goes with an area's prices. */
interface Volume extends VolumeSource {
  isFiled: boolean;
}

/** Reads and reduces one area. */
function readArea(
  read: ReadSlice,
  { record, span, zone }: AreaWindow,
  opts: {
    files: readonly FileKey[];
    isPending: (dataset: 'imbalance_prices' | 'imbalance_volumes') => boolean;
    resolutions: readonly Resolution[];
  },
): AreaFigures {
  const source = volumeSourceOf(record);
  const { holder, sources } = source;
  const priceAreas = [record.eic];
  const volumeAreas = sources.map(({ eic }) => eic);
  // Whole months, so that a day without a value still has the interval length of the days around it.
  const whole = monthsAround(span);
  const stored = read((db) => ({
    prices: readSeries(db, {
      dataset: 'imbalance_prices',
      columns: [...FIGURES, 'status'],
      areas: priceAreas,
      span: whole,
    }),
    volumes: readSeries(db, {
      dataset: 'imbalance_volumes',
      columns: ['volume', 'status'],
      areas: volumeAreas,
      span: whole,
    }),
    newestPrice: newestInterval(
      db,
      { dataset: 'imbalance_prices', columns: ['surplus', 'deficit'], areas: priceAreas },
      opts.files,
    ).get(record.eic),
    newestVolumes: newestInterval(
      db,
      { dataset: 'imbalance_volumes', columns: ['volume'], areas: volumeAreas },
      opts.files,
    ),
  }));

  const volumes = addUp(ofColumn(stored.volumes, 'volume'), sources.length);
  const isFiled = volumes.length > 0 || sources.some(filesVolumes);
  const volumeOnSpan = toTimeline(volumes, span);
  const volume: Volume = { ...source, isFiled };

  const now = getServices().now();
  const isPrice = ({ column }: StoredSeries) => column === 'surplus' || column === 'deficit';
  const priceOnSpan = toTimeline(stored.prices.filter(isPrice), span);
  const newestVolumes = volumeAreas.map((eic) => stored.newestVolumes.get(eic)?.from);
  const coverage: AreaCoverage[] = [
    {
      area: record,
      zone,
      entry: coverageOf(priceOnSpan, {
        area: record,
        dataset: 'imbalance_prices',
        column: 'surplus',
        newest: stored.newestPrice?.from ?? null,
        pending: opts.isPending('imbalance_prices'),
        now,
      }),
    },
  ];
  if (isFiled) {
    coverage.push({
      area: holder,
      zone,
      entry: coverageOf(volumeOnSpan, {
        area: { ...holder, reports: ['imbalance_volumes'] },
        dataset: 'imbalance_volumes',
        column: 'volume',
        // A sum is there as far as every one of its areas is.
        newest: newestVolumes.reduce<number | null>(
          (least, at) => (at === undefined || least === null ? null : Math.min(least, at)),
          Number.POSITIVE_INFINITY,
        ),
        pending: opts.isPending('imbalance_volumes'),
        now,
      }),
    });
  }

  // Read to the full hour on both sides, so that an interval cut by the window is known by its whole length.
  const hours = {
    from: Math.floor(span.from / HOUR) * HOUR,
    to: Math.ceil(span.to / HOUR) * HOUR,
  };
  const isUncut = hours.from === span.from && hours.to === span.to;
  const shared = {
    volume: rankedVolumes(
      isUncut ? volumeOnSpan : toTimeline(volumes, hours),
      volumes,
      ofColumn(stored.volumes, 'status'),
      sources.length,
    ),
    zone,
  };
  const inCurrencies = byCurrency(stored.prices, span).map((part, _, { length }) => ({
    ...part,
    grid: length === 1 ? priceOnSpan : toTimeline(part.series.filter(isPrice), part.span),
  }));
  const unpriced = { currency: undefined, grid: volumeOnSpan, series: [], span };
  const parts = (inCurrencies.length > 0 ? inCurrencies : [unpriced]).map((part) =>
    partOf({ ...part, ...shared }, record, source, opts.resolutions),
  );
  return { coverage, parts, record, volume, zone };
}

/** The figures of one area in one currency. */
function partOf(
  {
    currency,
    grid,
    series,
    span,
    volume,
    zone,
  }: {
    currency: string | undefined;
    /** The intervals both prices share. Without any price, those of the volume. */
    grid: Timeline;
    series: readonly StoredSeries[];
    span: Span;
    volume: VolumeTimeline;
    zone: string;
  },
  { code: area }: AreaRecord,
  { holder, sources }: VolumeSource,
  resolutions: readonly Resolution[],
): Part {
  const figures = new Map(
    FIGURES.flatMap((column): [Figure, Float64Array][] => {
      const own = ofColumn(series, column);
      return own.length > 0 ? [[column, valuesOn(own, grid)]] : [];
    }),
  );
  const surplus = figures.get('surplus');
  const deficit = figures.get('deficit');
  const status = valuesOn(ofColumn(series, 'status'), grid);
  // How final each price is. An interval without a price has no status.
  const ranks = grid.start.map((_, i) =>
    Number.isNaN(surplus?.[i] ?? Number.NaN) && Number.isNaN(deficit?.[i] ?? Number.NaN)
      ? Number.NaN
      : statusRank(status[i] as number),
  );
  const counts = STATUSES.map((_, rank) => ranks.filter((own) => own === rank).length);
  const [final = 0, notStated = 0, provisional = 0] = counts;
  const priced = final + notStated + provisional;

  const isSum = sources.length > 1;
  const energy = energyIn(volume, {
    start: Float64Array.of(span.from),
    end: Float64Array.of(span.to),
  });
  const total = energy.mwh[0] as number;

  const statsFor = (value: Float64Array | undefined) => {
    const stats = value && statsOf({ ...grid, value });
    return stats
      ? {
          mean: roundPrice(stats.mean),
          min: point(stats.min, zone),
          max: point(stats.max, zone),
          negative_intervals: stats.negativeIntervals,
        }
      : undefined;
  };
  const hasPrice = currency !== undefined && priced > 0;
  const hasVolume = !Number.isNaN(total);
  const isSingle = ranks.every((rank, i) => Number.isNaN(rank) || surplus?.[i] === deficit?.[i]);
  const zeroSides = (['surplus', 'deficit'] as const).filter((side) => {
    const [own, other] = side === 'surplus' ? [surplus, deficit] : [deficit, surplus];
    const zeros =
      own?.filter((value, i) => value === 0 && Math.abs(other?.[i] ?? 0) > 0).length ?? 0;
    return zeros > priced / 2;
  });
  const isReversed =
    zeroSides.length === 0 &&
    (deficit?.filter((value, i) => value < (surplus?.[i] ?? Number.NaN)).length ?? 0) > priced / 2;

  return {
    ...(hasPrice && {
      currency: {
        name: currency,
        from: grid.start[ranks.findIndex((rank) => !Number.isNaN(rank))] as number,
      },
    }),
    isReversed,
    zeroSides,
    rows: resolutions.map((to) =>
      rowsOf({ area, currency, figures, grid, isSum, ranks, volume, zone }, to),
    ),
    ...((hasPrice || hasVolume) && {
      summary: {
        area,
        ...(hasPrice && {
          currency,
          single_price: isSingle,
          ...reported({ surplus: statsFor(surplus), deficit: statsFor(deficit) }),
        }),
        ...(hasVolume && {
          system_volume_mwh: roundPower(total),
          volume_status: energy.counts,
          ...(holder.code !== area && { volume_area: holder.code }),
        }),
        status: { final, provisional, not_stated: notStated },
      },
    }),
  };
}

/** A row for each bucket with a price or a volume. A row over one published interval holds the figures as published. */
function rowsOf(
  {
    area,
    currency,
    figures,
    grid,
    isSum,
    ranks,
    volume,
    zone,
  }: {
    area: string;
    currency: string | undefined;
    /** Values on the intervals of `grid`, as are `ranks`. */
    figures: ReadonlyMap<Figure, Float64Array>;
    grid: Timeline;
    isSum: boolean;
    ranks: Float64Array;
    volume: VolumeTimeline;
    zone: string;
  },
  to: Resolution,
): RowSource<Row> {
  const inBuckets = (value: Float64Array) => aggregate({ ...grid, value }, to, zone);
  const buckets = to === 'native' ? undefined : inBuckets(ranks);
  const { end, start } = buckets ?? {
    start: grid.start,
    end: grid.start.map((at, i) => at + (grid.minutes[i] as number) * 60),
  };
  const intervals = buckets && intervalsIn(grid, buckets);
  const leastFinal = buckets?.max ?? ranks;
  const means = buckets
    ? new Map([...figures].map(([column, value]) => [column, inBuckets(value).mean]))
    : figures;
  const energy = energyIn(volume, { start, end });
  const hasVolumes = volume.value.some((value) => !Number.isNaN(value));
  return {
    start,
    has: (i) => !Number.isNaN(leastFinal[i]) || !Number.isNaN(energy.mwh[i]),
    row: (i) => {
      const isPublished = !intervals || intervals[i] === 1;
      const isPriced = !Number.isNaN(leastFinal[i]);
      const price = (column: Figure) => {
        const mean = means.get(column)?.[i] ?? Number.NaN;
        return isPublished ? mean : roundPrice(mean);
      };
      const components = reported(
        Object.fromEntries(COMPONENTS.map((column) => [column, price(column)])),
      );
      const mwh = energy.mwh[i] as number;
      return {
        area,
        start: formatLocal(start[i] as number, zone),
        ...reported({
          duration_minutes: to === 'native' ? grid.minutes[i] : undefined,
          currency: isPriced ? currency : undefined,
          surplus_price: price('surplus'),
          deficit_price: price('deficit'),
          components: Object.keys(components).length > 0 ? components : undefined,
          system_volume_mwh: energy.isWhole[i] === 1 && !isSum ? mwh : roundPower(mwh),
          volume_status: STATUSES[energy.ranks[i] as number],
          status: isPriced ? STATUSES[leastFinal[i] as number] : undefined,
          unreported_intervals: isPublished ? undefined : buckets?.absent[i] || undefined,
          unreported_volume_intervals:
            isPublished || !hasVolumes ? undefined : energy.absent[i] || undefined,
        }),
      };
    },
  };
}

function ofColumn(series: readonly StoredSeries[], column: string): StoredSeries[] {
  return series.filter((each) => each.column === column);
}

/** Italy's volume is one series for all its zones, and is listed once. */
function coverageOnce(coverage: readonly AreaCoverage[]): AreaCoverage[] {
  const seen = new Map(
    coverage.map((each) => [`${each.area.eic} ${each.entry.dataset}`, each] as const),
  );
  return [...seen.values()];
}

/** What a reader has to know before comparing or adding up these figures. */
function notesOn(areas: readonly AreaFigures[]): string[] {
  const codes = (list: readonly AreaFigures[]) => list.map(({ record }) => record.code).join(', ');
  const notes = currencyNotes(
    areas.flatMap(({ parts, record, zone }) =>
      parts.flatMap(({ currency }) =>
        currency ? { area: record.code, currency: currency.name, from: currency.from, zone } : [],
      ),
    ),
  );

  for (const side of ['surplus', 'deficit'] as const) {
    const own = areas.filter(({ parts }) =>
      parts.some(({ zeroSides }) => zeroSides.includes(side)),
    );
    if (own.length > 0) {
      notes.push(
        `The ${side} price of ${codes(own)} is 0 in most intervals in which the other price isn't. These zeros are as published and can stand for a price that wasn't set, so don't read them, or a mean over them, as a ${side} that cost nothing.`,
      );
    }
  }
  const reversed = areas.filter(({ parts }) => parts.some(({ isReversed }) => isReversed));
  if (reversed.length > 0) {
    notes.push(
      `The deficit price of ${codes(reversed)} is below the surplus price in most intervals, the reverse of what the payment rule leads to. The prices may have been filed by another convention in this period, so don't work out from them who paid whom.`,
    );
  }

  const withVolume = areas.filter(({ parts }) =>
    parts.some(({ summary }) => summary?.system_volume_mwh !== undefined),
  );
  const shared = withVolume.filter(({ record, volume }) => volume.holder !== record);
  for (const [holder, own] of Map.groupBy(shared, ({ volume }) => volume.holder)) {
    notes.push(
      `The system volume beside ${codes(own)} is the one of ${holder.name} as a whole. Count it once.`,
    );
  }
  const summed = withVolume.filter(({ volume }) => volume.sources.length > 1);
  if (summed.length > 0) {
    const sources = new Set(summed.flatMap(({ volume }) => volume.sources.map(({ code }) => code)));
    notes.push(`The system volume of ${codes(summed)} is the sum of ${[...sources].join(', ')}.`);
  }
  const without = areas.filter(({ volume }) => !volume.isFiled);
  if (without.length > 0) notes.push(`No system volume is published for ${codes(without)}.`);
  const unsettled = areas.filter(
    ({ parts }) =>
      parts.some(({ summary }) => summary?.volume_status?.provisional) &&
      parts.some(
        ({ summary }) => summary && summary.status.final > 0 && summary.status.provisional === 0,
      ),
  );
  if (unsettled.length > 0) {
    notes.push(
      `The prices are final but the system volume is still provisional for ${codes(unsettled)}.`,
    );
  }
  return notes;
}
