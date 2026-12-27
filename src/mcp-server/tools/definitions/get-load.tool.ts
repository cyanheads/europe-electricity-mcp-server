/**
 * @fileoverview eurogrid_get_load: measured demand against its day-ahead forecast, or the forecast ranges of the longer horizons.
 * @module mcp-server/tools/definitions/get-load
 */

import { type Context, tool, z } from '@cyanheads/mcp-ts-core';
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
  resolveAreaInput,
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
  type SeriesEnvelope,
  seriesEnvelopeFields,
  stagedFields,
} from '@/mcp-server/tools/output-schemas.js';
import { pageNotice, pageOfSources, type RowSource, reported } from '@/mcp-server/tools/page.js';
import { formatAnswer } from '@/mcp-server/tools/render.js';
import { checkStaging, stageWindow } from '@/mcp-server/tools/staging.js';
import {
  type AreaWindow,
  type AreaWindows,
  clipSpan,
  isUnsettled,
  resolveAreaWindows,
  spanOver,
  windowBounds,
} from '@/mcp-server/tools/windows.js';
import { timelineZeroSpan, timestampZeroSpan, zeroNote } from '@/mcp-server/tools/zero-notes.js';
import { getServices } from '@/services/app-services.js';
import type { EnsureResult } from '@/services/cache/loader.js';
import { newestInterval, readLoadRanges, readSeries } from '@/services/cache/reader.js';
import { filesRead, withFiles } from '@/services/cache/serve-call.js';
import { roundPower } from '@/services/rounding.js';
import { aggregate, energyOfBuckets, isLongerThanHour } from '@/services/series/aggregate.js';
import { coverageOf } from '@/services/series/coverage.js';
import { difference, overlapNotes, regrid } from '@/services/series/side-by-side.js';
import { eachSlice } from '@/services/series/slices.js';
import { statsOf } from '@/services/series/stats.js';
import { toTimeline } from '@/services/series/timeline.js';
import { monthsOf, parseWindow } from '@/services/time/window.js';
import {
  bucketEnd,
  bucketStart,
  formatLocal,
  fromLocal,
  startOfDay,
  toLocal,
} from '@/services/time/zones.js';
import type {
  CoverageEntry,
  FileKey,
  LoadRange,
  Resolution,
  Span,
  Timeline,
} from '@/services/types.js';

const DAY = 86_400;
const MAX_DAYS = 366;
/** In days: further apart than any two dates a window accepts. */
const TWO_CENTURIES = 73_100;
const LIMIT = countLimit({ default: 100, cap: 8000 });

const LOAD = { dataset: 'load', columns: ['load'] } as const;
const FORECAST = { dataset: 'load_forecast', columns: ['load'] } as const;

/**
 * How many days ahead a window without `to` looks for files. Areas publish further than a horizon is called: some file days of
 * the week-ahead forecast for 16 days, and France weeks of the month-ahead one for half a year.
 */
const LOOKAHEAD_DAYS = { week_ahead: 31, month_ahead: MAX_DAYS, year_ahead: MAX_DAYS } as const;
type LongHorizon = keyof typeof LOOKAHEAD_DAYS;
/** An end for `readLoadRanges()` that takes in every range of the files. */
const NO_END = Number.MAX_SAFE_INTEGER;

const inputSchema = z.object({
  areas: areasInput('Omit for every country.'),
  horizon: choiceInput(
    ['day_ahead', 'week_ahead', 'month_ahead', 'year_ahead'],
    'day_ahead',
    "day_ahead compares measured load with its forecast. The others return forecast ranges, one row per published day or week; resolution doesn't apply to them.",
  ),
  ...windowInputs({
    clock: "the area's own time",
    defaultWindow:
      'the last 24 published hours, or everything published from today on for the longer horizons',
    maxDays: MAX_DAYS,
  }),
  resolution: resolutionInput(),
  limit: LIMIT.schema,
  offset: offsetInput,
  gaps_limit: gapsLimitInput,
  stage: stageInput,
});
type Input = z.infer<typeof inputSchema>;

const rowSchema = z
  .object({
    area: z.string().describe('Area code.'),
    start: z.string().describe('Start of the row, in local time.'),
    duration_minutes: nativeDuration,
    end: z
      .string()
      .optional()
      .describe(
        'End of the day or week a range is for, not included. The first and last can reach outside the window.',
      ),
    load_mw: z.number().optional().describe('Measured load.'),
    energy_mwh: z
      .number()
      .optional()
      .describe(
        'Energy used, over the intervals with a measured load. Only on day, week and month rows; the first and last end with the window.',
      ),
    forecast_mw: z.number().optional().describe('Day-ahead forecast, over the whole row.'),
    error_mw: z
      .number()
      .optional()
      .describe('Load minus forecast, over the intervals that have both. Positive: more was used.'),
    min_mw: z.number().optional().describe('Lowest load forecast for the day or week.'),
    max_mw: z.number().optional().describe('Highest load forecast for the day or week.'),
    unreported_intervals: z
      .number()
      .int()
      .optional()
      .describe('Published intervals of the row without a measured load; load_mw leaves them out.'),
  })
  .describe('One row.');
type Row = z.infer<typeof rowSchema>;

const summarySchema = z
  .object({
    area: z.string().describe('Area code.'),
    energy_mwh: z.number().optional().describe('Energy used, over the intervals with a value.'),
    mean_mw: z.number().optional().describe('Average load, over the same intervals.'),
    peak: pointField(
      'Highest load. For the longer horizons, the highest forecast maximum.',
    ).optional(),
    low: pointField(
      'Lowest load. For the longer horizons, the lowest forecast minimum.',
    ).optional(),
    unreported_intervals: z
      .number()
      .int()
      .optional()
      .describe('Intervals of the window without a measured load, so far or for good.'),
    forecast: z
      .object({
        mean_mw: z
          .number()
          .describe(
            'Average of the whole forecast in the window, also where no load is measured yet. Not comparable with the mean load then.',
          ),
        peak: pointField('Highest forecast.'),
        low: pointField('Lowest forecast.'),
        mean_error_mw: z
          .number()
          .optional()
          .describe(
            'Average of load minus forecast, over the intervals that have both. Positive: more was used than forecast.',
          ),
        mean_absolute_error_mw: z
          .number()
          .optional()
          .describe('Average size of the error, whichever its sign.'),
        largest_error: pointField('The error furthest from zero, with its sign.').optional(),
      })
      .optional()
      .describe('The day-ahead forecast.'),
  })
  .describe('One area.');

export const getLoad = tool('eurogrid_get_load', {
  title: 'eurogrid_get_load',
  description:
    'Get electricity demand (total load) with the day-ahead forecast beside it: energy, average, peak and low, and how far the forecast was off. horizon week_ahead, month_ahead or year_ahead returns the published minimum and maximum forecast per day or week instead.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: inputSchema,
  inputAliases: { ...AREAS_ALIASES, ...WINDOW_ALIASES },
  output: z.object({
    ...seriesEnvelopeFields,
    summary: z
      .array(summarySchema)
      .describe('Figures over published intervals, one entry per area with a value.'),
    ...pagedFields(rowSchema, 'One row per interval and area, by start, then area.'),
    ...stagedFields,
  }),
  enrichment: noticeFields,
  enrichmentTrailer: noticeTrailer,
  errors: [...AREA_ERRORS, ...WINDOW_ERRORS, ...LOAD_ERRORS, ...STAGING_ERRORS],

  async handler(input, ctx) {
    checkStaging(input.stage);
    const { limit, notice: lowered } = LIMIT.apply(input.limit);
    const { envelope, sourcesAt, summary } =
      input.horizon === 'day_ahead'
        ? await measuredLoad(ctx, input)
        : await forecastRanges(ctx, input, input.horizon);

    const rows = await sourcesAt(input.resolution);
    const page = await pageOfSources(rows, input.offset, limit, ctx.signal);
    const { notice: unstaged, ...staged } = await stageWindow(ctx, {
      tool: 'eurogrid_get_load',
      input,
      envelope,
      sources: input.stage ? await sourcesAt('native') : [],
      columns:
        input.horizon === 'day_ahead'
          ? {
              duration_minutes: 'INTEGER',
              area: 'VARCHAR',
              load_mw: 'DOUBLE',
              forecast_mw: 'DOUBLE',
              error_mw: 'DOUBLE',
            }
          : { area: 'VARCHAR', end_local: 'VARCHAR', min_mw: 'DOUBLE', max_mw: 'DOUBLE' },
    });
    notify(
      ctx,
      loadingNotice(envelope),
      lowered,
      pageNotice(page, input.offset, envelope.window),
      gapsNotice(envelope),
      unstaged,
    );
    return { ...envelope, summary, ...page, ...staged };
  },
  format: (result) => formatAnswer(result),
});

/** What both kinds of answer come down to. */
interface LoadAnswer {
  envelope: SeriesEnvelope;
  sourcesAt: (to: Resolution) => Promise<RowSource<Row>[]>;
  summary: z.infer<typeof summarySchema>[];
}

/** Measured load of each area, beside the forecast made the day before. */
async function measuredLoad(ctx: Context, input: Input): Promise<LoadAnswer> {
  const call = await resolveAreaWindows(ctx, input, {
    use: 'national',
    maxDays: MAX_DAYS,
    newest: LOAD,
    defaultWindow: (newestEnd) => ({ from: newestEnd - DAY, to: newestEnd }),
  });
  const files = monthsOf(call.span).flatMap((period): FileKey[] => [
    { dataset: 'load', period },
    { dataset: 'load_forecast', period },
  ]);
  const { areas, ensured } = await withFiles(ctx, files, async (ensured, read) => ({
    ensured,
    areas: await eachSlice(call.areas, ctx.signal, (window) =>
      read((db) => {
        const { record, span } = window;
        const only = [record.eic];
        const newestOf = (series: typeof LOAD | typeof FORECAST) =>
          newestInterval(
            db,
            { ...series, areas: only },
            filesRead([...call.searched, ensured]),
          ).get(record.eic)?.from ?? null;
        const load = readSeries(db, { ...LOAD, areas: only, span });
        const forecast = readSeries(db, { ...FORECAST, areas: only, span });
        return {
          window,
          grid: toTimeline([...load, ...forecast], span),
          load: toTimeline(load, span),
          forecast: toTimeline(forecast, span),
          newestLoad: newestOf(LOAD),
          newestForecast: newestOf(FORECAST),
        };
      }),
    ),
  }));

  const pending = isUnsettled(ensured);
  const now = getServices().now();
  const answers = await eachSlice(areas, ctx.signal, (area) => {
    const { record, zone } = area.window;
    const entry = (t: Timeline, dataset: 'load' | 'load_forecast', newest: number | null) => ({
      area: record,
      zone,
      entry: coverageOf(t, { area: record, dataset, column: 'load', newest, pending, now }),
    });
    const forecast = entry(area.forecast, 'load_forecast', area.newestForecast);
    const hasForecast = forecast.entry.outcome !== 'not_reported';
    return {
      code: record.code,
      coverage: [entry(area.load, 'load', area.newestLoad), ...(hasForecast ? [forecast] : [])],
      hasForecast,
      summary: loadSummary(area),
    };
  });
  const unforecast = answers.filter(({ hasForecast }) => !hasForecast);
  return {
    envelope: await buildSeriesEnvelope(ctx, {
      ...call,
      ensured: [ensured],
      gapsLimit: input.gaps_limit,
      coverage: answers.flatMap(({ coverage }) => coverage),
      notes: [
        ...(unforecast.length > 0
          ? [
              `No day-ahead load forecast is published for ${unforecast.map(({ code }) => code).join(', ')}.`,
            ]
          : []),
        ...zeroNote(
          'load',
          areas.map(({ load, window: { record, zone } }) =>
            timelineZeroSpan(record.code, load, zone),
          ),
        ),
        ...zeroNote(
          'load_forecast',
          areas.map(({ forecast, window: { record, zone } }) =>
            timelineZeroSpan(record.code, forecast, zone),
          ),
        ),
        ...overlapNotes(call.areas.map(({ record }) => record)),
      ],
    }),
    summary: answers.flatMap(({ summary }) => summary ?? []),
    sourcesAt: (to) => eachSlice(areas, ctx.signal, (area) => loadRows(area, to)),
  };
}

/** One area's load and forecast, each on its own intervals. `grid` holds the finer ones of the two. */
interface MeasuredArea {
  forecast: Timeline;
  grid: Timeline;
  load: Timeline;
  window: AreaWindow;
}

function loadSummary({
  forecast,
  load,
  window: { record, zone },
}: MeasuredArea): z.infer<typeof summarySchema> | undefined {
  const measured = statsOf(load);
  const expected = statsOf(forecast);
  if (!measured && !expected) return;
  const error = forecastError(load, forecast);
  const errors = statsOf(error);
  const sizes = statsOf({ ...error, value: error.value.map(Math.abs) });
  return {
    area: record.code,
    ...(measured && {
      energy_mwh: roundPower(measured.mean * measured.hours),
      mean_mw: roundPower(measured.mean),
      peak: point(measured.max, zone),
      low: point(measured.min, zone),
    }),
    ...(measured?.intervals !== load.value.length && {
      unreported_intervals: load.value.length - (measured?.intervals ?? 0),
    }),
    ...(expected && {
      forecast: {
        mean_mw: roundPower(expected.mean),
        peak: point(expected.max, zone),
        low: point(expected.min, zone),
        ...(errors &&
          sizes && {
            mean_error_mw: roundPower(errors.mean),
            mean_absolute_error_mw: roundPower(sizes.mean),
            largest_error: point(
              sizes.max.value > errors.max.value ? errors.min : errors.max,
              zone,
              roundPower,
            ),
          }),
      },
    }),
  };
}

/** Load minus forecast on the longer intervals of the two, so that a quarter-hour isn't held against an hourly forecast. */
function forecastError(load: Timeline, forecast: Timeline): Timeline {
  const grid = load.value.length < forecast.value.length ? load : forecast;
  return difference(regrid(load, grid), regrid(forecast, grid));
}

function loadRows(
  { forecast, grid, load, window: { record, zone } }: MeasuredArea,
  to: Resolution,
): RowSource<Row> {
  const [measured, expected] = [regrid(load, grid), regrid(forecast, grid)];
  const buckets = aggregate(measured, to, zone);
  const { absent, mean: loads, start } = buckets;
  const mwh = isLongerThanHour(to) ? energyOfBuckets(buckets) : undefined;
  const { mean: forecasts } = aggregate(expected, to, zone);
  const { mean: errors } = aggregate(difference(measured, expected), to, zone);
  const mean = (values: Float64Array, i: number) => {
    const value = values[i] as number;
    return to === 'native' ? value : roundPower(value);
  };
  return {
    start,
    has: (i) => !Number.isNaN(loads[i]) || !Number.isNaN(forecasts[i]),
    row: (i) => ({
      area: record.code,
      start: formatLocal(start[i] as number, zone),
      ...reported({
        duration_minutes: to === 'native' ? grid.minutes[i] : undefined,
        load_mw: mean(loads, i),
        energy_mwh: roundPower(mwh?.[i] ?? Number.NaN),
        forecast_mw: mean(forecasts, i),
        error_mw: roundPower(errors[i] as number),
        unreported_intervals: Number.isNaN(loads[i]) ? undefined : absent[i] || undefined,
      }),
    }),
  };
}

/** The published minimum and maximum per day or week of a longer horizon. */
async function forecastRanges(
  ctx: Context,
  input: Input,
  horizon: LongHorizon,
): Promise<LoadAnswer> {
  const call = await rangeWindows(ctx, input, horizon);
  // A week that began in the month before can reach into the window.
  const files = monthsOf({ from: call.span.from - 6 * DAY, to: call.span.to }).map(
    (period): FileKey => ({ dataset: 'load_forecast_long', period }),
  );
  const now = getServices().now();
  const { areas, ensured } = await withFiles(ctx, files, async (ensured, read) => ({
    ensured,
    areas: await eachSlice(call.areas, ctx.signal, (window) => {
      const { record, span, zone } = window;
      const onward = { from: span.from, to: NO_END };
      const from = filesRead([...call.searched, ensured]);
      const known = read((db) => readLoadRanges(db, horizon, onward, from, [record.eic]))
        .map((range) => localRange(range, zone))
        .filter(({ end, max, min }) => end > span.from && !Number.isNaN(max + min));
      return {
        window,
        ranges: known.filter(({ start }) => start < span.to),
        newest: known.at(-1)?.start ?? null,
      };
    }),
  }));

  const pending = isUnsettled(ensured);
  return {
    envelope: await buildSeriesEnvelope(ctx, {
      ...call,
      ensured: [ensured],
      gapsLimit: input.gaps_limit,
      coverage: areas.map(({ newest, ranges, window: { record, span, zone } }) => {
        const entry: CoverageEntry = coverageOf(rangeTimeline(ranges, span, zone, horizon), {
          area: record,
          dataset: 'load_forecast_long',
          column: 'max',
          // Nothing is due at a set time, but a forecast for a time that has begun won't come any more.
          newest: Math.max(newest ?? now, now),
          pending,
          now,
        });
        const days = ranges.at(-1)?.days;
        const intervalMinutes = days === undefined ? null : days * 24 * 60;
        return { area: record, zone, entry: { ...entry, intervalMinutes, newest } };
      }),
      notes: [
        ...zeroNote(
          'load_forecast_long',
          areas.map(({ ranges, window: { record, zone } }) =>
            timestampZeroSpan(
              record.code,
              ranges.filter(({ max, min }) => min === 0 || max === 0).map(({ start }) => start),
              zone,
            ),
          ),
        ),
        ...overlapNotes(call.areas.map(({ record }) => record)),
      ],
    }),
    summary: areas.flatMap(({ ranges, window }) => rangeSummary(ranges, window) ?? []),
    sourcesAt: async () =>
      areas.map(({ ranges, window: { record, zone } }) => ({
        start: Float64Array.from(ranges, ({ start }) => start),
        has: () => true,
        row: (i) => {
          const { end, max, min, start } = ranges[i] as LocalRange;
          return {
            area: record.code,
            start: formatLocal(start, zone),
            end: formatLocal(end, zone),
            min_mw: min,
            max_mw: max,
          };
        },
      })),
  };
}

/**
 * The areas and window of a longer horizon. `resolveAreaWindows()` reads series up to the newest published interval; these
 * ranges aren't kept as series and lie ahead, so without `to` the window runs to the last day any area has one for.
 */
async function rangeWindows(
  ctx: Context,
  input: Input,
  horizon: LongHorizon,
): Promise<AreaWindows> {
  const what = { use: 'national', dataset: 'load_forecast_long' } as const;
  const now = getServices().now();
  const named = resolveAreaInput(input.areas, what);
  const defaulted = input.to === undefined;
  const last = defaulted ? await lastPublishedDate(ctx, named.areas, horizon) : undefined;

  const windowOf = (zone: string): Span => {
    const newestEnd = last?.date ? startOfDay(last.date, zone) : null;
    const read = (maxDays: number) =>
      parseWindow(input, { zone, maxDays, newestEnd, now }) ?? {
        from: bucketStart(now, 'day', zone),
        to: Math.max(newestEnd ?? 0, bucketEnd(now, 'day', zone)),
      };
    if (!defaulted) return read(MAX_DAYS);
    // These forecasts reach further than one call does, so a window left open is cut. One from too long ago is refused.
    const open = read(TWO_CENTURIES);
    const longest = fromLocal(toLocal(open.from, zone) + MAX_DAYS * DAY, zone);
    return longest > now ? { from: open.from, to: Math.min(open.to, longest) } : read(MAX_DAYS);
  };
  const zones = [...new Set(named.areas.map(({ record }) => record.timeZone))];
  const windows = zones.map(windowOf);
  const span = spanOver(windows);
  const resolution = resolveAreaInput(input.areas, { ...what, window: span });
  return {
    areas: resolution.areas.map(({ input: name, record, span: valid }) => ({
      input: name,
      record,
      zone: record.timeZone,
      span: clipSpan(windowOf(record.timeZone), valid),
    })),
    defaulted,
    resolution,
    searched: last ? [last.ensured] : [],
    span,
    use: what.use,
    window: windowBounds(input, new Map(zones.map((zone) => [zone, windowOf(zone)]))),
  };
}

/** The local date on which the last published range ends in any of the areas, none when nothing is ahead, and the files read. */
async function lastPublishedDate(
  ctx: Context,
  areas: AreaWindows['resolution']['areas'],
  horizon: LongHorizon,
): Promise<{ date?: string; ensured: EnsureResult }> {
  const now = getServices().now();
  const files = monthsOf({ from: now, to: now + LOOKAHEAD_DAYS[horizon] * DAY }).map(
    (period): FileKey => ({ dataset: 'load_forecast_long', period }),
  );
  const zoneOf = new Map(areas.map(({ record }) => [record.eic, record.timeZone]));
  return await withFiles(ctx, files, (ensured, read) => {
    const onward = { from: now, to: NO_END };
    const ranges = read((db) =>
      readLoadRanges(db, horizon, onward, filesRead([ensured]), [...zoneOf.keys()]),
    );
    const dates = ranges.map((range) => {
      const zone = zoneOf.get(range.area) as string;
      return formatLocal(localRange(range, zone).end, zone).slice(0, 10);
    });
    const date = dates.sort().at(-1);
    return { ensured, ...(date && { date }) };
  });
}

/** A range with its end by the local clock, since a day can have 23 or 25 hours. A value that wasn't published is NaN. */
interface LocalRange {
  days: number;
  end: number;
  max: number;
  min: number;
  start: number;
}

function localRange({ maxMw, minMw, resolution, start }: LoadRange, zone: string): LocalRange {
  const days = resolution === 'P7D' ? 7 : 1;
  const end = fromLocal(toLocal(start, zone) + days * DAY, zone);
  return { days, start, end, min: minMw ?? Number.NaN, max: maxMw ?? Number.NaN };
}

function rangeSummary(
  ranges: readonly LocalRange[],
  { record, zone }: AreaWindow,
): z.infer<typeof summarySchema> | undefined {
  const lengths = Uint16Array.from(ranges, ({ days }) => days);
  const start = Float64Array.from(ranges, (range) => range.start);
  const figures = (value: Float64Array) => statsOf({ start, minutes: lengths, value });
  const highest = figures(Float64Array.from(ranges, ({ max }) => max));
  const lowest = figures(Float64Array.from(ranges, ({ min }) => min));
  if (!highest || !lowest) return;
  return { area: record.code, peak: point(highest.max, zone), low: point(lowest.min, zone) };
}

/** The window as one interval per range, and per day or week without one, for `coverageOf()`. */
function rangeTimeline(
  ranges: readonly LocalRange[],
  span: Span,
  zone: string,
  horizon: LongHorizon,
): Timeline {
  const unit = horizon === 'week_ahead' ? 'day' : 'week';
  const start: number[] = [];
  const minutes: number[] = [];
  const value: number[] = [];
  for (let at = span.from; at < span.to; ) {
    const here = ranges.find((range) => range.start <= at && range.end > at);
    const next = ranges.find((range) => range.start > at)?.start ?? span.to;
    const end = Math.min(here?.end ?? Math.min(next, bucketEnd(at, unit, zone)), span.to);
    start.push(at);
    minutes.push((end - at) / 60);
    value.push(here?.max ?? Number.NaN);
    at = end;
  }
  return {
    start: Float64Array.from(start),
    minutes: Uint16Array.from(minutes),
    value: Float64Array.from(value),
  };
}
