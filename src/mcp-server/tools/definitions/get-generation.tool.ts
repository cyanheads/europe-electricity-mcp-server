/**
 * @fileoverview eurogrid_get_generation: measured output by fuel with its shares, or the wind and solar forecasts.
 * @module mcp-server/tools/definitions/get-generation
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import type { ColumnType } from '@cyanheads/mcp-ts-core/canvas';
import { COAL_AND_GAS, resolveFuels } from '@/data/fuels.js';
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
  FUEL_ERRORS,
  LOAD_ERRORS,
  STAGING_ERRORS,
  sizeErrors,
  WINDOW_ERRORS,
} from '@/mcp-server/tools/errors.js';
import {
  AREAS_ALIASES,
  areasInput,
  choiceInput,
  fuelRank,
  gapsLimitInput,
  listInput,
  offsetInput,
  resolutionInput,
  resolveFuelInput,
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
import { checkStaging, type StagedColumn, stageWindow } from '@/mcp-server/tools/staging.js';
import { type AreaWindow, isUnsettled, resolveAreaWindows } from '@/mcp-server/tools/windows.js';
import { timestampZeroSpan, type ZeroSpan, zeroNote } from '@/mcp-server/tools/zero-notes.js';
import { getServices } from '@/services/app-services.js';
import type { SeriesColumn } from '@/services/cache/cache-db.js';
import { newestInterval, readSeries } from '@/services/cache/reader.js';
import { filesRead, type ReadSlice, withFiles } from '@/services/cache/serve-call.js';
import { roundPower, roundShare } from '@/services/rounding.js';
import { aggregate, energyOfBuckets, isLongerThanHour } from '@/services/series/aggregate.js';
import { coverageOf } from '@/services/series/coverage.js';
import { overlapNotes, regrid, wholeMonths } from '@/services/series/side-by-side.js';
import { checkRequestSize, eachSlice } from '@/services/series/slices.js';
import { type Stats, statsOf } from '@/services/series/stats.js';
import { toTimeline } from '@/services/series/timeline.js';
import { monthsOf } from '@/services/time/window.js';
import { formatLocal } from '@/services/time/zones.js';
import type { FileKey, Resolution, Timeline } from '@/services/types.js';

const DAY = 86_400;
const MAX_DAYS = 366;
const LIMIT = countLimit({ default: 100, cap: 8000 });

/** What each source reads. The first column is the one that is summed up and counted in coverage. */
const SOURCES = {
  actual: { dataset: 'generation', columns: ['output', 'consumption'] },
  wind_solar_forecast: {
    dataset: 'wind_solar_forecast',
    columns: ['day_ahead', 'intraday', 'current'],
  },
} as const;
type Source = keyof typeof SOURCES;
type Column = SeriesColumn<'generation' | 'wind_solar_forecast'>;

/** Fuels whose consumption is energy put into store. For any other it is what the plants themselves use. */
const STORAGE: readonly string[] = ['energy_storage', 'pumped_storage', 'reservoir_hydro'];
/** Stores that often file nothing while they neither feed in nor charge, so a blank doesn't mean that they are late. */
const BLANK_WHEN_IDLE: readonly string[] = ['energy_storage', 'pumped_storage'];
const RENEWABLE = resolveFuels(['renewable']).fuels;

const rowSchema = z
  .object({
    area: z.string().describe('Area code.'),
    start: z.string().describe('Start of the row, in local time.'),
    duration_minutes: nativeDuration,
    fuel: z.string().describe('Fuel.'),
    output_mw: z.number().optional().describe('Measured output.'),
    consumption_mw: z
      .number()
      .optional()
      .describe(
        'Power taken from the grid: storage charging, or for other fuels what the plants themselves used. Not subtracted from output.',
      ),
    share: z
      .number()
      .optional()
      .describe("Share of the output of all fuels the area reported in the row's time, 0 to 1."),
    day_ahead_mw: z.number().optional().describe('Forecast made the day before.'),
    intraday_mw: z.number().optional().describe('Forecast made on the day itself.'),
    current_mw: z.number().optional().describe('Newest forecast.'),
    output_mwh: z
      .number()
      .optional()
      .describe(
        'Energy of output_mw, or with source wind_solar_forecast of day_ahead_mw, over the intervals with a value. Only on day, week and month rows; the first and last end with the window.',
      ),
    unreported_intervals: z
      .number()
      .int()
      .optional()
      .describe(
        'Published intervals of the row without an output or day-ahead value; the mean leaves them out. A store that is charging often reports no output.',
      ),
  })
  .describe('One row.');
type Row = z.infer<typeof rowSchema>;

const summarySchema = z
  .object({
    area: z.string().describe('Area code.'),
    newest: z
      .string()
      .describe(
        'Start of the newest interval of the window with a value, in local time: the time of newest_mw.',
      ),
    total_output_mwh: z
      .number()
      .describe(
        'Output of every fuel the area reported; with source wind_solar_forecast, the day-ahead forecast of wind and solar.',
      ),
    renewable: z
      .object({
        share: z.number().describe('Share of total_output_mwh, 0 to 1.'),
        fuels: z.array(z.string()).describe('The fuels counted.'),
        latest: pointField(
          "The share in the newest interval for which every fuel of the 24 hours before is in: the one to give for now. It can start before newest, since an area's fuels don't all arrive at once.",
        ).optional(),
      })
      .optional()
      .describe(
        'Wind, solar, run-of-river and reservoir hydro, biomass, geothermal, marine and other_renewable; not pumped storage.',
      ),
    fuels: z
      .array(
        z
          .object({
            fuel: z.string().describe('Fuel.'),
            output_mwh: z
              .number()
              .optional()
              .describe(
                'Energy produced, or with source wind_solar_forecast forecast a day ahead.',
              ),
            share: z.number().optional().describe('Share of total_output_mwh, 0 to 1.'),
            mean_mw: z
              .number()
              .optional()
              .describe('Average output over the intervals with a value.'),
            peak: pointField('Highest interval.').optional(),
            low: pointField('Lowest interval.').optional(),
            newest_mw: z
              .number()
              .optional()
              .describe("Output at the area's newest; absent when the fuel has no value there."),
            consumption_mwh: z
              .number()
              .optional()
              .describe('Energy taken from the grid. Not subtracted from output_mwh.'),
            unreported_intervals: z
              .number()
              .int()
              .describe(
                'Intervals of the window without an output value, which is not zero output.',
              ),
          })
          .describe('One fuel.'),
      )
      .describe(
        'Largest first. Empty when neither areas nor fuels was given: name either to get figures by fuel.',
      ),
  })
  .describe('One area.');
type Summary = z.infer<typeof summarySchema>;

export const getGeneration = tool('eurogrid_get_generation', {
  title: 'eurogrid_get_generation',
  description:
    'Get electricity generation by fuel for countries or price zones: energy, share, average and peak per fuel, the renewable share over the window and now, and storage charging kept apart from output. Omit areas to rank every country by its renewable share, or by the share of the fuels you name. source wind_solar_forecast returns the day-ahead, intraday and current wind and solar forecasts instead. Shares are of all fuels the area reports.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    areas: areasInput(
      'Omit for every country: the totals and renewable share of each, and figures by fuel for those named in fuels.',
    ),
    source: choiceInput(
      ['actual', 'wind_solar_forecast'],
      'actual',
      'actual is measured output. wind_solar_forecast is what operators expected for wind and solar.',
    ),
    fuels: listInput(
      `Fuels or groups to return, such as "solar", "nuclear", "gas", "wind", "hydro", "coal", "fossil", "renewable". ${COAL_AND_GAS} Shares still count every fuel. Default: all.`,
    ),
    ...windowInputs({
      clock: "the area's own time",
      defaultWindow: 'the last 24 published hours',
      maxDays: MAX_DAYS,
    }),
    resolution: resolutionInput(),
    limit: LIMIT.schema,
    offset: offsetInput,
    gaps_limit: gapsLimitInput,
    stage: stageInput,
  }),
  inputAliases: { ...AREAS_ALIASES, ...WINDOW_ALIASES, fuel: 'fuels' },
  output: z.object({
    ...seriesEnvelopeFields,
    summary: z
      .array(summarySchema)
      .describe(
        'Figures over published intervals, one entry per area with a value. Without areas, the highest renewable share comes first, or with fuels the highest share of those. With source wind_solar_forecast the figures are of the day-ahead forecast, and nothing is ranked.',
      ),
    ...pagedFields(rowSchema, 'One row per interval, area and fuel, in that order.'),
    ...stagedFields,
  }),
  enrichment: noticeFields,
  enrichmentTrailer: noticeTrailer,
  errors: [
    ...AREA_ERRORS,
    ...FUEL_ERRORS,
    ...WINDOW_ERRORS,
    ...sizeErrors('areas'),
    ...LOAD_ERRORS,
    ...STAGING_ERRORS,
  ],

  async handler(input, ctx) {
    checkStaging(input.stage);
    const { limit, notice: lowered } = LIMIT.apply(input.limit);
    const wanted = resolveFuelInput(input.fuels);
    const { columns, dataset } = SOURCES[input.source];
    const call = await resolveAreaWindows(ctx, input, {
      use: 'national',
      maxDays: MAX_DAYS,
      newest: { dataset, columns: [columns[0]] },
      defaultWindow: (newestEnd) => ({ from: newestEnd - DAY, to: newestEnd }),
    });
    checkRequestSize(call.areas, (call.span.to - call.span.from) / DAY, 'areas');
    const files = monthsOf(call.span).map((period): FileKey => ({ dataset, period }));

    const { ensured, results } = await withFiles(ctx, files, async (ensured, read) => {
      const results: AreaGeneration[] = [];
      const files = filesRead([...call.searched, ensured]);
      for (const area of call.areas) {
        results.push(
          await readArea(area, { files, read, signal: ctx.signal, source: input.source }),
        );
      }
      return { ensured, results };
    });

    const isShown = ({ fuel }: FuelSeries) => wanted === undefined || wanted.includes(fuel);
    const pending = isUnsettled(ensured);
    const coverage = await eachSlice(
      results,
      ctx.signal,
      ({ newest, total, window: { record, zone } }) => ({
        area: record,
        zone,
        entry: coverageOf(total, {
          area: record,
          dataset,
          column: columns[0],
          newest,
          pending,
          now: getServices().now(),
        }),
      }),
    );
    const envelope = await buildSeriesEnvelope(ctx, {
      ...call,
      ensured: [ensured],
      gapsLimit: input.gaps_limit,
      coverage,
      notes: [
        ...(input.source === 'actual'
          ? [
              ...outputNotes(results, isShown),
              ...zeroNote('generation', results.map(generationZeroSpan)),
            ]
          : []),
        // While a file is loading, a fuel can be in the part that isn't here yet.
        ...(pending ? [] : absentFuelNotes(results, input.fuels ?? [], input.source)),
        ...overlapNotes(call.areas.map(({ record }) => record)),
      ],
    });

    const shown = results.flatMap((area) =>
      area.fuels.filter(isShown).map((series) => ({ area, series })),
    );
    // Reducing a year of one area and fuel takes a few milliseconds, so it is sliced like reading.
    const sourcesAt = async (to: Resolution) => {
      const totals = await eachSlice(results, ctx.signal, (area) => rowTotals(area, to));
      const byArea = new Map(results.map((area, i) => [area, totals[i] as RowTotals]));
      return await eachSlice(shown, ctx.signal, ({ area, series }) =>
        rowSource(area, series, to, byArea.get(area) as RowTotals),
      );
    };
    const rows = await sourcesAt(input.resolution);
    const page = await pageOfSources(rows, input.offset, limit, ctx.signal);
    const { notice: unstaged, ...staged } = await stageWindow(ctx, {
      tool: 'eurogrid_get_generation',
      input,
      envelope,
      sources: input.stage ? await sourcesAt('native') : [],
      columns: { duration_minutes: 'INTEGER', ...STAGED_COLUMNS[input.source] },
    });
    // Every fuel of every country is more than a question about all of them needs.
    const isOverview = !input.areas && !wanted;
    const summary = results.flatMap(
      (area) => summaryOf(area, isOverview ? [] : area.fuels.filter(isShown)) ?? [],
    );
    notify(
      ctx,
      loadingNotice(envelope),
      lowered,
      isOverview
        ? 'summary has the totals of every country without its fuels. Name areas or fuels to get those.'
        : undefined,
      pageNotice(page, input.offset, envelope.window),
      gapsNotice(envelope),
      unstaged,
    );
    return {
      ...envelope,
      summary: input.areas
        ? summary
        : summary.sort((a, b) => rankingShare(b, wanted) - rankingShare(a, wanted)),
      ...page,
      ...staged,
    };
  },
  format: (result) => formatAnswer(result),
});

const STAGED_COLUMNS: Record<Source, Partial<Record<StagedColumn<Row>, ColumnType>>> = {
  actual: {
    area: 'VARCHAR',
    fuel: 'VARCHAR',
    output_mw: 'DOUBLE',
    consumption_mw: 'DOUBLE',
    share: 'DOUBLE',
  },
  wind_solar_forecast: {
    area: 'VARCHAR',
    fuel: 'VARCHAR',
    day_ahead_mw: 'DOUBLE',
    intraday_mw: 'DOUBLE',
    current_mw: 'DOUBLE',
  },
};

/** One fuel of an area, every column on the area's intervals. */
interface FuelSeries {
  consumption: Stats | null;
  fuel: string;
  /** The source's first column: measured output, or the day-ahead forecast. All NaN when only another column is published. */
  main: Timeline;
  output: Stats | null;
  /** Intervals in which other fuels of the area have a value and this one has none, consumption included. */
  silent: number;
  values: ReadonlyMap<Column, Timeline>;
}

/** What one area published. */
interface AreaGeneration {
  /** In the order of `FUELS`, with every fuel published in the months of the window. */
  fuels: FuelSeries[];
  /** Start of the newest interval with a value in the files read, inside the window or not. */
  newest: number | null;
  source: Source;
  /** The sum of the fuels that have a value, NaN where none has. */
  total: Timeline;
  totals: Stats | null;
  window: AreaWindow;
}

/** Reads an area in one slice and lays its fuels out in one slice each, since a year of all of them takes too long for one. */
async function readArea(
  window: AreaWindow,
  {
    files,
    read,
    signal,
    source,
  }: { files: readonly FileKey[]; read: ReadSlice; signal: AbortSignal; source: Source },
): Promise<AreaGeneration> {
  const { record, span } = window;
  const { columns, dataset } = SOURCES[source];
  const [main] = columns;
  const areas = [record.eic];
  const months = await eachSlice(wholeMonths(span), signal, (month) =>
    read((db) => readSeries(db, { dataset, columns, areas, span: month })),
  );
  const newest = read((db) => newestInterval(db, { dataset, columns: [main], areas }, files));
  const stored = months.flat();
  const grid = toTimeline(stored, span);

  const byFuel = Map.groupBy(stored, ({ item }) => item ?? 'other');
  const laidOut = await eachSlice([...byFuel].sort(inFuelOrder), signal, ([fuel, series]) => {
    const values = new Map<Column, Timeline>();
    for (const [column, own] of Map.groupBy(series, (one) => one.column as Column)) {
      values.set(column, regrid(toTimeline(own, span), grid));
    }
    const output = values.get(main) ?? { ...grid, value: grid.value.map(() => Number.NaN) };
    const consumption = values.get('consumption');
    return {
      fuel,
      values,
      main: output,
      output: statsOf(output),
      consumption: consumption ? statsOf(consumption) : null,
    };
  });
  const total = sumOfReported(
    grid,
    laidOut.map((fuel) => fuel.main),
  );
  return {
    fuels: laidOut.map((fuel) => ({
      ...fuel,
      silent: silentIntervals(fuel.main, fuel.values.get('consumption'), total),
    })),
    newest: newest.get(record.eic)?.from ?? null,
    source,
    total,
    totals: statsOf(total),
    window,
  };
}

/** The order of `FUELS`, then fuels this version doesn't know, by name. */
function inFuelOrder([a]: [string, unknown], [b]: [string, unknown]): number {
  return fuelRank(a) - fuelRank(b) || a.localeCompare(b);
}

/** Adds up what is published in each interval. A fuel without a value there is left out, not counted as 0. */
function sumOfReported(grid: Timeline, parts: readonly Timeline[]): Timeline {
  const value = new Float64Array(grid.start.length).fill(Number.NaN);
  for (const part of parts) {
    for (let i = 0; i < value.length; i++) {
      const own = part.value[i] as number;
      if (Number.isNaN(own)) continue;
      const sum = value[i] as number;
      value[i] = Number.isNaN(sum) ? own : sum + own;
    }
  }
  return { ...grid, value };
}

/** MWh over the intervals with a value. A fuel without any sorts last and adds nothing. */
const energyOf = (stats: Stats | null): number => (stats ? stats.mean * stats.hours : 0);

/** An area's figures, or undefined when nothing is published in the window. Shares count all fuels, not only the shown ones. */
function summaryOf(
  { fuels, source, total, totals: all, window: { record, zone } }: AreaGeneration,
  shown: readonly FuelSeries[],
): Summary | undefined {
  if (!all) return;
  const hasShares = source === 'actual' && energyOf(all) > 0;
  const last = total.value.findLastIndex((value) => !Number.isNaN(value));
  const latest = hasShares ? latestShare(fuels, total, last) : undefined;
  const renewable = fuels.filter(({ fuel, output }) => output && RENEWABLE.includes(fuel));
  const renewableMwh = renewable.reduce((sum, { output }) => sum + energyOf(output), 0);
  return {
    area: record.code,
    newest: formatLocal(total.start[last] as number, zone),
    total_output_mwh: roundPower(energyOf(all)),
    ...(hasShares &&
      renewable.length > 0 && {
        renewable: {
          share: roundShare(renewableMwh / energyOf(all)),
          fuels: renewable.map(({ fuel }) => fuel),
          ...(latest && { latest: point(latest, zone, roundShare) }),
        },
      }),
    fuels: shown
      .toSorted((a, b) => energyOf(b.output) - energyOf(a.output))
      .map(({ consumption, fuel, main, output }) => ({
        fuel,
        ...(output && {
          output_mwh: roundPower(energyOf(output)),
          ...(hasShares && { share: roundShare(energyOf(output) / energyOf(all)) }),
          mean_mw: roundPower(output.mean),
          peak: point(output.max, zone),
          low: point(output.min, zone),
          ...reported({ newest_mw: main.value[last] }),
        }),
        ...(consumption && { consumption_mwh: roundPower(energyOf(consumption)) }),
        unreported_intervals: main.value.length - (output?.intervals ?? 0),
      })),
  };
}

/**
 * The renewable share in the newest interval that every fuel with output in the day up to `last` has reported. In a newer one
 * only some of them are in, and a share of those can be far off: Slovakia's hydro comes an hour before its nuclear plants.
 */
function latestShare(
  fuels: readonly FuelSeries[],
  total: Timeline,
  last: number,
): { start: number; value: number } | undefined {
  const dayBefore = (total.start[last] as number) - DAY;
  const first = total.start.findIndex((start) => start > dayBefore);
  const has = (t: Timeline | undefined, i: number) => !Number.isNaN(t?.value[i] ?? Number.NaN);
  const due = fuels.filter(
    ({ fuel, main }) =>
      !BLANK_WHEN_IDLE.includes(fuel) &&
      main.value.subarray(first, last + 1).some((value) => !Number.isNaN(value)),
  );
  for (let i = last; i >= first; i--) {
    const all = total.value[i] as number;
    const isWhole = due.every(
      ({ main, values }) => has(main, i) || has(values.get('consumption'), i),
    );
    if (!isWhole || !(all > 0)) continue;
    const renewable = fuels.reduce(
      (sum, { fuel, main }) =>
        RENEWABLE.includes(fuel) && has(main, i) ? sum + (main.value[i] as number) : sum,
      0,
    );
    return { start: total.start[i] as number, value: renewable / all };
  }
  return;
}

/** What countries are ranked by: the share of the fuels asked for, or of renewables. A forecast has no shares. */
function rankingShare(
  { fuels, renewable }: Summary,
  wanted: readonly string[] | undefined,
): number {
  if (!wanted) return renewable?.share ?? 0;
  return fuels.reduce((sum, { share = 0 }) => sum + share, 0);
}

/** The total an area's shares divide by, on the rows' intervals. */
interface RowTotals {
  output: Float64Array;
  start: Float64Array;
}

function rowTotals({ total, window: { zone } }: AreaGeneration, to: Resolution): RowTotals {
  if (to === 'native') return { start: total.start, output: total.value };
  const { mean, start } = aggregate(blankAsNone(total), to, zone);
  return { start, output: mean };
}

/** The rows of one area and fuel. */
function rowSource(
  { source, total, window: { record, zone } }: AreaGeneration,
  { fuel, main, values }: FuelSeries,
  to: Resolution,
  totals: RowTotals,
): RowSource<Row> {
  const isNative = to === 'native';
  const means = new Map(
    [...values].map(([column, t]) => [column, isNative ? t.value : aggregate(t, to, zone).mean]),
  );
  const buckets = isNative ? undefined : aggregate(main, to, zone);
  const absent = buckets?.absent;
  const mwh = buckets && isLongerThanHour(to) ? energyOfBuckets(buckets) : undefined;
  // A share is of energy, so an interval without a value adds nothing to either side of it.
  const energy = isNative ? main.value : aggregate(blankAsNone(main), to, zone).mean;
  const valueAt = (column: Column, i: number) => {
    const value = means.get(column)?.[i];
    return value === undefined || isNative ? value : roundPower(value);
  };
  const columns = [...means.values()];
  return {
    start: totals.start,
    has: (i) => columns.some((mean) => !Number.isNaN(mean[i] as number)),
    row: (i) => {
      const main = means.get(SOURCES[source].columns[0])?.[i] ?? Number.NaN;
      const hasMain = !Number.isNaN(main);
      const share = (energy[i] as number) / (totals.output[i] as number);
      return {
        area: record.code,
        start: formatLocal(totals.start[i] as number, zone),
        fuel,
        ...reported({
          duration_minutes: isNative ? total.minutes[i] : undefined,
          output_mw: valueAt('output', i),
          consumption_mw: valueAt('consumption', i),
          share: source === 'actual' && hasMain ? roundShare(share) : undefined,
          day_ahead_mw: valueAt('day_ahead', i),
          intraday_mw: valueAt('intraday', i),
          current_mw: valueAt('current', i),
          output_mwh: roundPower(mwh?.[i] ?? Number.NaN),
          unreported_intervals: hasMain ? absent?.[i] || undefined : undefined,
        }),
      };
    },
  };
}

function blankAsNone(t: Timeline): Timeline {
  return { ...t, value: t.value.map((value) => (Number.isNaN(value) ? 0 : value)) };
}

/** What a reader of measured output has to know: what shares divide by, which fuels they leave out for a time, and what consumption is. */
function outputNotes(
  areas: readonly AreaGeneration[],
  isShown: (series: FuelSeries) => boolean,
): string[] {
  const published = areas.filter(({ fuels }) => fuels.some(({ output }) => output));
  if (published.length === 0) return [];
  const gaps = published.flatMap(({ fuels, total, window: { record } }) => {
    const byCount = Map.groupBy(fuels, ({ silent }) => silent);
    byCount.delete(0);
    return [...byCount].map(
      ([silent, series]) =>
        `${record.code} ${series.map(({ fuel }) => fuel).join(', ')} (${silent} of ${total.value.length} intervals)`,
    );
  });
  const ownUse = published
    .flatMap(({ fuels }) => fuels.filter(isShown))
    .filter(
      ({ consumption, fuel }) =>
        consumption && consumption.max.value > 0 && !STORAGE.includes(fuel),
    );
  return [
    'Shares are of the summed output of the fuels an area reports, which can differ from its true net generation.',
    ...(gaps.length > 0
      ? [
          `Some fuels have no value for part of the window, and shares of that time leave them out: ${gaps.join('; ')}.`,
        ]
      : []),
    ...(ownUse.length > 0
      ? [
          `The consumption of ${[...new Set(ownUse.map(({ fuel }) => fuel))].join(', ')} is what those plants used themselves, not storage charging.`,
        ]
      : []),
  ];
}

/**
 * First and last interval where total measured output is 0 with at least two fuels reported, across all fuels the area
 * reports (ignoring 1-fuel areas and intervals where only one fuel has a value while others are NaN).
 */
function generationZeroSpan({
  fuels,
  total,
  window: { record, zone },
}: AreaGeneration): ZeroSpan | undefined {
  if (fuels.length < 2) return;
  const zeros: number[] = [];
  for (let i = 0; i < total.value.length; i++) {
    if (total.value[i] !== 0) continue;
    let present = 0;
    for (const { main } of fuels) {
      if (!Number.isNaN(main.value[i])) {
        present++;
        if (present >= 2) break;
      }
    }
    if (present >= 2) zeros.push(total.start[i] as number);
  }
  return timestampZeroSpan(record.code, zeros, zone);
}

/** Intervals in which other fuels of the area have a value and this one has neither output nor consumption. */
function silentIntervals(
  output: Timeline,
  consumption: Timeline | undefined,
  total: Timeline,
): number {
  let silent = 0;
  for (let i = 0; i < total.value.length; i++) {
    if (Number.isNaN(total.value[i] as number) || !Number.isNaN(output.value[i] as number)) {
      continue;
    }
    if (Number.isNaN(consumption?.value[i] ?? Number.NaN)) silent++;
  }
  return silent;
}

/** A note for each name the caller gave that stands for nothing an area published in these months, though it published other fuels. */
function absentFuelNotes(
  areas: readonly AreaGeneration[],
  inputs: readonly string[],
  source: Source,
): string[] {
  return inputs.flatMap((input) => {
    const { fuels } = resolveFuels([input]);
    if (source === 'wind_solar_forecast' && !fuels.some((fuel) => /^(?:solar|wind)/.test(fuel))) {
      return `Source "${source}" covers wind and solar only, so it has no "${input}". Leave out source for the measured output.`;
    }
    const without = areas.filter(
      (area) => area.fuels.length > 0 && !area.fuels.some(({ fuel }) => fuels.includes(fuel)),
    );
    if (without.length === 0) return [];
    const codes = without.map(({ window: { record } }) => record.code).join(', ');
    return `No "${input}" is published for ${codes} around this window. That is a blank, not a published zero.`;
  });
}
