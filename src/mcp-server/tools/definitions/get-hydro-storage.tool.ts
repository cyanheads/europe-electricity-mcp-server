/**
 * @fileoverview eurogrid_get_hydro_storage: energy in reservoirs by ISO week, against the same week of earlier years.
 * @module mcp-server/tools/definitions/get-hydro-storage
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, validationError } from '@cyanheads/mcp-ts-core/errors';
import { DATASETS } from '@/data/datasets.js';
import { countLimit } from '@/mcp-server/tools/count-limit.js';
import {
  buildSeriesEnvelope,
  gapsNotice,
  loadingNotice,
  notify,
  utcDate,
} from '@/mcp-server/tools/envelope.js';
import { AREA_ERRORS, LOAD_ERRORS } from '@/mcp-server/tools/errors.js';
import {
  AREAS_ALIASES,
  areasInput,
  gapsLimitInput,
  offsetInput,
  resolveAreaInput,
  textInput,
} from '@/mcp-server/tools/inputs.js';
import {
  noticeFields,
  noticeTrailer,
  pagedFields,
  seriesEnvelopeFields,
} from '@/mcp-server/tools/output-schemas.js';
import { pageNotice, pageOfSources, type RowSource, reported } from '@/mcp-server/tools/page.js';
import { formatAnswer } from '@/mcp-server/tools/render.js';
import { isUnsettled } from '@/mcp-server/tools/windows.js';
import { type ZeroSpan, zeroNote } from '@/mcp-server/tools/zero-notes.js';
import { getServices } from '@/services/app-services.js';
import { readStorageLevels } from '@/services/cache/reader.js';
import { withFiles } from '@/services/cache/serve-call.js';
import { roundPower } from '@/services/rounding.js';
import { coverageOf } from '@/services/series/coverage.js';
import { eachSlice } from '@/services/series/slices.js';
import { dueAt } from '@/services/time/due.js';
import { startOfDay, toLocal } from '@/services/time/zones.js';
import type { AreaRecord, CoverageEntry, FileKey, StorageRow, Timeline } from '@/services/types.js';

const DAY = 86_400;
const WEEK_MINUTES = 7 * 24 * 60;
const FIRST_YEAR = Number(DATASETS.hydro_storage.firstPeriod);
const LIMIT = countLimit({ default: 60, cap: 4000 });
const WEEK_ALIASES = {
  date: 'to_week',
  end: 'to_week',
  from: 'from_week',
  start: 'from_week',
  to: 'to_week',
  week: 'to_week',
} as const;

const rowSchema = z
  .object({
    area: z.string().describe('Area code.'),
    week: z.string().describe('ISO week.'),
    week_start: z.string().describe('Its Monday.'),
    stored_mwh: z.number().describe('Energy stored, as published for the week.'),
    change_mwh: z
      .number()
      .optional()
      .describe('Change from the week before. Absent where that week has no value.'),
    last_year_mwh: z
      .number()
      .optional()
      .describe('The same ISO week a year earlier. Absent where it has no value.'),
    earlier: z
      .object({
        min: z.number().describe('Lowest.'),
        median: z.number().describe('Median.'),
        max: z.number().describe('Highest.'),
        years: z.array(z.number().int()).describe('Years with a value for that week.'),
      })
      .optional()
      .describe('The same ISO week in all earlier years on file, in MWh.'),
  })
  .describe('One area in one week.');
type Row = z.infer<typeof rowSchema>;

export const getHydroStorage = tool('eurogrid_get_hydro_storage', {
  title: 'eurogrid_get_hydro_storage',
  description:
    'Get the energy stored in water reservoirs and hydro storage plants, by week, with the change on the week and the same week in earlier years (last year, lowest, median and highest). Published in MWh; the platform gives no total capacity, so there is no percentage full.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    areas: areasInput('Omit for every country that reports.'),
    from_week: textInput(
      `First ISO week (2026-W51), or a date in the week, from ${FIRST_YEAR} on. Without to_week, the window runs to the newest published week. Omit both for each area's newest published week.`,
    ),
    to_week: textInput(
      'Last ISO week, or a date in the week, included whole. Without from_week, only that week is read.',
    ),
    limit: LIMIT.schema,
    offset: offsetInput.describe(
      'Rows to skip. For the next page pass `next_offset` with the same arguments. When from_week and to_week were both left out, keep them left out.',
    ),
    gaps_limit: gapsLimitInput,
  }),
  // A date stands for its week here, so the names of a window's ends in the other tools fit too.
  inputAliases: { ...AREAS_ALIASES, ...WEEK_ALIASES },
  output: z.object({
    ...seriesEnvelopeFields,
    window: z
      .object({ from: z.string().describe('First week.'), to: z.string().describe('Last week.') })
      .describe(
        "The ISO weeks as read. When both were left out, the weeks between which the areas' newest ones lie.",
      ),
    ...pagedFields(rowSchema, 'One row per week and area with a value, by week, then area.'),
  }),
  enrichment: noticeFields,
  enrichmentTrailer: noticeTrailer,
  errors: [
    ...AREA_ERRORS,
    {
      reason: 'invalid_window',
      code: JsonRpcErrorCode.ValidationError,
      thrownBy: 'service',
      when: "A week can't be read, or from_week lies after to_week.",
      recovery:
        'Pass ISO weeks like 2026-W51 or dates like 2026-12-16, with from_week not after to_week.',
    },
    ...LOAD_ERRORS,
  ],

  async handler(input, ctx) {
    const { limit, notice: lowered } = LIMIT.apply(input.limit);
    const asked = {
      from: input.from_week === undefined ? undefined : readWeek('from_week', input.from_week),
      to: input.to_week === undefined ? undefined : readWeek('to_week', input.to_week),
    };
    const now = getServices().now();
    const what = { use: 'national', dataset: 'hydro_storage' } as const;
    const named = resolveAreaInput(input.areas, what).areas.map(({ record }) => record);

    // Every year is read, since each row is held against all the years before it.
    const years = new Date(now * 1000).getUTCFullYear() - FIRST_YEAR + 1;
    const files = Array.from(
      { length: years },
      (_, i): FileKey => ({ dataset: 'hydro_storage', period: String(FIRST_YEAR + i) }),
    );
    const { ensured, levels } = await withFiles(ctx, files, (ensured, read) => ({
      ensured,
      levels: levelsByArea(
        read((db) =>
          readStorageLevels(
            db,
            named.map(({ eic }) => eic),
          ),
        ),
      ),
    }));

    const pending = isUnsettled(ensured);
    const newestOf = ({ eic }: AreaRecord) => newestWeek(levels.get(eic));
    const window = weeksToRead(
      asked,
      named.flatMap((record) => newestOf(record) ?? []),
      weekAt(now, 'UTC'),
    );
    const resolution = resolveAreaInput(input.areas, {
      ...what,
      window: { from: mondayOf(window.from), to: mondayOf(window.to + 1) },
    });
    const areas = resolution.areas.map(({ record }) => {
      const newest = newestOf(record);
      // Without a window, each area answers for its own newest week.
      const span = window.isDefault && newest !== undefined ? { from: newest, to: newest } : window;
      return { record, newest, span, stored: levels.get(record.eic) ?? new Map() };
    });

    const envelope = await buildSeriesEnvelope(ctx, {
      ...what,
      resolution,
      ensured: [ensured],
      searched: [ensured],
      gapsLimit: input.gaps_limit,
      defaulted: input.to_week === undefined,
      window: { from: weekLabel(window.from), to: weekLabel(window.to) },
      coverage: await eachSlice(areas, ctx.signal, (area) => ({
        area: area.record,
        zone: area.record.timeZone,
        entry: weeklyCoverage(area, { now, pending }),
      })),
      notes: [
        ...((asked.from ?? window.from) < firstWeekOf(FIRST_YEAR)
          ? [`The published data begins in ${FIRST_YEAR}.`]
          : []),
        ...zeroNote('hydro_storage', areas.flatMap(hydroZeroSpans)),
        ...(pending || !window.isOpen ? [] : overdueNotes(areas, now)),
      ],
    });
    const page = await pageOfSources(areas.map(weekRows), input.offset, limit, ctx.signal);
    const isOpenPage = page.next_offset !== undefined && window.isOpen && !window.isDefault;
    notify(
      ctx,
      loadingNotice(envelope),
      lowered,
      pageNotice(page, input.offset),
      isOpenPage
        ? `Also pass to_week ${envelope.window.to}, so that a new week can't shift the rows.`
        : undefined,
      gapsNotice(envelope),
    );
    return { ...envelope, ...page };
  },
  format: (result) => formatAnswer(result),
});

/** An ISO week as a number that grows by one from week to week. Its Thursday is 7 times that many days after 1970-01-01. */
type Week = number;

/** Stored energy by week. */
type Levels = ReadonlyMap<Week, number>;

/** One area with the weeks to return. `stored` holds every week on file. */
interface AreaLevels {
  newest: Week | undefined;
  record: AreaRecord;
  span: { from: Week; to: Week };
  stored: Levels;
}

/** Midnight of a week's Monday, in UTC. */
function mondayOf(week: Week): number {
  return (week * 7 - 3) * DAY;
}

/** The week in which a moment falls on a clock in the zone. */
function weekAt(sec: number, zone: string): Week {
  return Math.floor((toLocal(sec, zone) / DAY + 3) / 7);
}

/** Week 1 is the one with 4 January. */
function firstWeekOf(year: number): Week {
  return weekAt(Date.UTC(year, 0, 4) / 1000, 'UTC');
}

/** The year and number of a week. A week belongs to the year that holds its Thursday. */
function yearAndNumber(week: Week): { number: number; year: number } {
  const year = new Date(week * 7 * DAY * 1000).getUTCFullYear();
  return { year, number: week - firstWeekOf(year) + 1 };
}

/** `2026-W51` */
function weekLabel(week: Week): string {
  const { number, year } = yearAndNumber(week);
  return `${year}-W${String(number).padStart(2, '0')}`;
}

/** Undefined when that year has no week 53. */
function weekOf(year: number, number: number): Week | undefined {
  const week = firstWeekOf(year) + number - 1;
  return number >= 1 && week < firstWeekOf(year + 1) ? week : undefined;
}

/** Reads `2026-W51`, `2026W51` or a date. */
function readWeek(name: string, text: string): Week {
  const invalid = (problem: string) =>
    validationError(`${name} is "${text}", ${problem}.`, { reason: 'invalid_window' });

  const [, year, number] = /^(20\d{2})[-\s]?W(\d{1,2})$/i.exec(text) ?? [];
  if (year && number) {
    const week = weekOf(Number(year), Number(number));
    if (week === undefined) throw invalid(`and ${year} has no week ${Number(number)}`);
    return week;
  }
  const date = /^20\d{2}-\d{2}-\d{2}$/.test(text) ? Date.parse(text) / 1000 : Number.NaN;
  // A day that doesn't exist, such as 30 February, would be read as one of the next month.
  if (Number.isNaN(date) || utcDate(date) !== text) {
    throw invalid("which isn't an ISO week (2026-W51) or a date (2026-12-16)");
  }
  return weekAt(date, 'UTC');
}

/**
 * The window to read. Without `to` it is open: it ends at the newest week any area has published, or at the current one
 * when it starts after that, so that coverage can say why it is empty. It doesn't start before the files do, unless it also
 * ends before.
 */
function weeksToRead(
  asked: { from: Week | undefined; to: Week | undefined },
  newest: readonly Week[],
  current: Week,
): { from: Week; isDefault: boolean; isOpen: boolean; to: Week } {
  const { from, to } = asked;
  if (to !== undefined) {
    if (from !== undefined && from > to) {
      throw validationError(
        `The window has to start before it ends, but from_week is ${weekLabel(from)} and to_week is ${weekLabel(to)}.`,
        { reason: 'invalid_window' },
      );
    }
    return { from: sinceFirst(from ?? to, to), to, isDefault: false, isOpen: false };
  }
  const last = newest.length > 0 ? Math.max(...newest) : current;
  if (from === undefined) {
    const first = newest.length > 0 ? Math.min(...newest) : current;
    return { from: first, to: last, isDefault: true, isOpen: true };
  }
  const end = from <= last ? last : Math.max(from, current);
  return { from: sinceFirst(from, end), to: end, isDefault: false, isOpen: true };
}

function sinceFirst(from: Week, to: Week): Week {
  const first = firstWeekOf(FIRST_YEAR);
  return to < first ? from : Math.max(from, first);
}

/**
 * Stored energy by area and week. The files give the week from 29 December 2025 as week 1 of 2026, which fits both the ISO
 * year and the year a week ends in. The two differ for a week 53, so one in a year that has none belongs to the year before.
 */
function levelsByArea(rows: readonly StorageRow[]): Map<string, Map<Week, number>> {
  const levels = new Map<string, Map<Week, number>>();
  for (const { area, mwh, week: number, year } of rows) {
    const week = weekOf(year, number) ?? weekOf(year - 1, number);
    if (mwh === null || week === undefined) continue;
    const stored = levels.get(area) ?? new Map<Week, number>();
    levels.set(area, stored.set(week, mwh));
  }
  return levels;
}

function newestWeek(stored: Levels | undefined): Week | undefined {
  return stored && stored.size > 0 ? Math.max(...stored.keys()) : undefined;
}

function weeklyCoverage(
  { newest, record, span, stored }: AreaLevels,
  { now, pending }: { now: number; pending: boolean },
): CoverageEntry {
  const startOf = (week: Week) => startOfDay(utcDate(mondayOf(week)), record.timeZone);
  const weeks = weeksOf(span);
  const timeline: Timeline = {
    start: Float64Array.from(weeks, startOf),
    minutes: Uint16Array.from(weeks, (week) => (startOf(week + 1) - startOf(week)) / 60),
    value: Float64Array.from(weeks, (week) => stored.get(week) ?? Number.NaN),
  };
  const entry = coverageOf(timeline, {
    area: record,
    dataset: 'hydro_storage',
    column: 'stored',
    newest: newest === undefined ? null : startOf(newest),
    pending,
    now,
  });
  // A week in which the clock changes is an hour shorter or longer, which is not another resolution.
  return { ...entry, intervalMinutes: entry.intervalMinutes === null ? null : WEEK_MINUTES };
}

function weeksOf({ from, to }: { from: Week; to: Week }): Week[] {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

/** A week used for both a change and a comparison counts only once, in the window if possible. */
function hydroZeroSpans({ record, span, stored }: AreaLevels): ZeroSpan[] {
  const current = new Set<Week>();
  const comparisons = new Set<Week>();
  const note = (week: Week) => {
    (week < span.from ? comparisons : current).add(week);
  };
  for (const week of weeksOf(span)) {
    if (!stored.has(week)) continue;
    if (stored.get(week) === 0) note(week);
    if (stored.get(week - 1) === 0) note(week - 1);
    const { number, year } = yearAndNumber(week);
    for (let past = FIRST_YEAR; past < year; past++) {
      const earlier = weekOf(past, number);
      if (earlier !== undefined && stored.get(earlier) === 0) note(earlier);
    }
  }
  return [current, comparisons].flatMap((weeks) =>
    weeks.size === 0
      ? []
      : [
          {
            area: record.code,
            comparison: weeks === comparisons,
            count: weeks.size,
            first: weekLabel(Math.min(...weeks)),
            last: weekLabel(Math.max(...weeks)),
          },
        ],
  );
}

/** Says which areas have fallen behind, since their newest week stands beside newer ones of others. */
function overdueNotes(areas: readonly AreaLevels[], now: number): string[] {
  const late = areas.flatMap(({ newest, record }) => {
    if (newest === undefined) return [];
    const next = startOfDay(utcDate(mondayOf(newest + 1)), record.timeZone);
    const due = dueAt('hydro_storage', 'stored', next, WEEK_MINUTES, record.marketZone);
    return due !== null && due < now ? `${record.name} ${weekLabel(newest)}` : [];
  });
  return late.length > 0
    ? [`Newer values are overdue. The newest published week: ${late.join(', ')}.`]
    : [];
}

function weekRows({ record, span, stored }: AreaLevels): RowSource<Row> {
  const weeks = weeksOf(span);
  return {
    // Mondays in UTC, so that a week's rows stay together however the areas' clocks differ.
    start: Float64Array.from(weeks, mondayOf),
    has: (i) => stored.has(weeks[i] as Week),
    row: (i) => {
      const week = weeks[i] as Week;
      const value = stored.get(week) as number;
      const before = stored.get(week - 1);
      return {
        area: record.code,
        week: weekLabel(week),
        week_start: utcDate(mondayOf(week)),
        stored_mwh: value,
        ...reported({
          change_mwh: before === undefined ? undefined : roundPower(value - before),
          ...sameWeekBefore(stored, week),
        }),
      };
    },
  };
}

/** The same ISO week in the years before. Week 53 is compared only with years that have one. */
function sameWeekBefore(
  stored: Levels,
  week: Week,
): Pick<Row, 'earlier'> & { last_year_mwh: number | undefined } {
  const { number, year } = yearAndNumber(week);
  const byYear = new Map<number, number>();
  for (let past = FIRST_YEAR; past < year; past++) {
    const value = stored.get(weekOf(past, number) ?? Number.NaN);
    if (value !== undefined) byYear.set(past, value);
  }
  const sorted = [...byYear.values()].sort((a, b) => a - b);
  const [min] = sorted;
  const max = sorted.at(-1);
  if (min === undefined || max === undefined) return { last_year_mwh: undefined };
  const lower = sorted[Math.ceil(sorted.length / 2) - 1] as number;
  const upper = sorted[Math.floor(sorted.length / 2)] as number;
  return {
    last_year_mwh: byYear.get(year - 1),
    earlier: {
      min,
      // Of an odd number of years it is a published value, which isn't rounded.
      median: lower === upper ? lower : roundPower((lower + upper) / 2),
      max,
      years: [...byYear.keys()],
    },
  };
}
