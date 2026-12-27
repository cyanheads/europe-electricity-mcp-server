/**
 * @fileoverview eurogrid_get_flows: metered flows and trade schedules across an area's borders, with their total.
 * @module mcp-server/tools/definitions/get-flows
 */

import { type Context, tool, z } from '@cyanheads/mcp-ts-core';
import { DATASETS } from '@/data/datasets.js';
import { countLimit } from '@/mcp-server/tools/count-limit.js';
import {
  AREA_TYPES,
  type AreaCoverage,
  buildSeriesEnvelope,
  gapsNotice,
  loadingNotice,
  notify,
  point,
  typeReadAs,
} from '@/mcp-server/tools/envelope.js';
import {
  AREA_ERRORS,
  LOAD_ERRORS,
  STAGING_ERRORS,
  WINDOW_ERRORS,
} from '@/mcp-server/tools/errors.js';
import {
  AREA_ALIASES,
  areaInput,
  choiceInput,
  gapsLimitInput,
  offsetInput,
  resolutionInput,
  resolveAreaInput,
  stageInput,
  textInput,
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
import { type AreaWindow, isUnsettled, resolveAreaWindows } from '@/mcp-server/tools/windows.js';
import { getServices } from '@/services/app-services.js';
import { areaByEic, publishedPart } from '@/services/areas/resolve.js';
import type { EnsureResult } from '@/services/cache/loader.js';
import { newestInterval, readSeries } from '@/services/cache/reader.js';
import {
  filesRead,
  type ReadSlice,
  withFiles,
  withOptionalFiles,
} from '@/services/cache/serve-call.js';
import { roundPower } from '@/services/rounding.js';
import { aggregate, energyOfBuckets, isLongerThanHour } from '@/services/series/aggregate.js';
import { coverageOf, overallOutcome } from '@/services/series/coverage.js';
import { difference, regrid, wholeMonths } from '@/services/series/side-by-side.js';
import { eachSlice } from '@/services/series/slices.js';
import { statsOf } from '@/services/series/stats.js';
import { toTimeline } from '@/services/series/timeline.js';
import { monthsOf } from '@/services/time/window.js';
import { formatLocal } from '@/services/time/zones.js';
import type {
  AreaRecord,
  AreaType,
  CoverageEntry,
  Eic,
  FileKey,
  Resolution,
  Span,
  StoredSeries,
  Timeline,
} from '@/services/types.js';

const DAY = 86_400;
const MAX_DAYS = 366;
const LIMIT = countLimit({ default: 100, cap: 8000 });
const FIRST_OFFERED_PERIOD = DATASETS.offered_capacity.firstPeriod;
const FIRST_OFFERED_EPOCH = Date.parse(`${FIRST_OFFERED_PERIOD}-01T00:00:00Z`) / 1000;
type BorderLevel = Exclude<AreaType, 'SCA'>;

/** The series behind each basis. */
const BASES = {
  physical: { dataset: 'flows', columns: ['flow'] },
  scheduled_day_ahead: { dataset: 'schedules', columns: ['day_ahead'] },
  scheduled_total: { dataset: 'schedules', columns: ['total'] },
} as const;
type Basis = (typeof BASES)[keyof typeof BASES];

/** What to try for an area that publishes nothing on a basis. */
const OTHER_BASES: Readonly<Record<keyof typeof BASES, string>> = {
  physical: 'basis "scheduled_total"',
  scheduled_day_ahead: 'basis "scheduled_total" or "physical"',
  scheduled_total: 'basis "physical"',
};

const rowSchema = z
  .object({
    counterpart: z.string().describe('Code of the neighbour, or "total" for all listed borders.'),
    start: z.string().describe('Start of the row, in local time.'),
    duration_minutes: nativeDuration,
    net_mw: z
      .number()
      .optional()
      .describe('Export minus import. Absent where one direction is not reported.'),
    export_mw: z.number().optional().describe('Power leaving the area.'),
    import_mw: z.number().optional().describe('Power entering the area.'),
    offered_export_mw: z
      .number()
      .optional()
      .describe(
        'Offered day-ahead transfer capacity leaving the area, for basis scheduled_day_ahead by border.',
      ),
    offered_import_mw: z
      .number()
      .optional()
      .describe(
        'Offered day-ahead transfer capacity entering the area, for basis scheduled_day_ahead by border.',
      ),
    net_mwh: z
      .number()
      .optional()
      .describe(
        'Energy of net_mw, over the intervals with both directions. This and the next two are only on day, week and month rows; the first and last end with the window.',
      ),
    export_mwh: z.number().optional().describe('Energy that left the area in the row.'),
    import_mwh: z.number().optional().describe('Energy that entered the area in the row.'),
    unreported_intervals: z
      .number()
      .int()
      .optional()
      .describe('Published intervals of the row without a net flow; net_mw leaves them out.'),
  })
  .describe('One row.');
type Row = z.infer<typeof rowSchema>;

const newestSchema = z
  .object({
    start: z.string().describe('Start of the interval, in local time.'),
    net_mw: z.number().describe('Net flow in it. Positive is export from the area.'),
  })
  .describe('One interval.');

const borderSchema = z
  .object({
    code: z.string().describe('Code of the neighbour.'),
    name: z.string().describe('Its name.'),
    export_mwh: z.number().optional().describe('Energy that left the area.'),
    import_mwh: z.number().optional().describe('Energy that entered the area.'),
    net_mwh: z
      .number()
      .optional()
      .describe('Export minus import, over the intervals with both directions.'),
    hours_exporting: z.number().optional().describe('Hours with a net export.'),
    hours_importing: z.number().optional().describe('Hours with a net import.'),
    peak_export: pointField('Highest net export.').optional(),
    peak_import: pointField('Highest net import, as a positive number.').optional(),
    hours_export_compared: z
      .number()
      .optional()
      .describe(
        'Hours with both a day-ahead export schedule and a positive export offer, for basis scheduled_day_ahead.',
      ),
    hours_export_at_offer: z
      .number()
      .optional()
      .describe('Hours in which the day-ahead export schedule equalled the positive export offer.'),
    hours_export_above_offer: z
      .number()
      .optional()
      .describe('Hours in which the day-ahead export schedule exceeded the positive export offer.'),
    hours_import_compared: z
      .number()
      .optional()
      .describe(
        'Hours with both a day-ahead import schedule and a positive import offer, for basis scheduled_day_ahead.',
      ),
    hours_import_at_offer: z
      .number()
      .optional()
      .describe('Hours in which the day-ahead import schedule equalled the positive import offer.'),
    hours_import_above_offer: z
      .number()
      .optional()
      .describe('Hours in which the day-ahead import schedule exceeded the positive import offer.'),
    unreported_intervals: z
      .number()
      .int()
      .optional()
      .describe('Intervals of the window without a net flow, so far or for good.'),
    newest: newestSchema.optional().describe('The newest interval of the window with a net flow.'),
  })
  .describe('One border.');

export const getFlows = tool('eurogrid_get_flows', {
  title: 'eurogrid_get_flows',
  description:
    "Get the power crossing an area's borders: exports, imports and net flow per neighbour, the newest interval, and the area's total. basis physical is where power actually flowed; the scheduled bases are what was traded, which often differs, and scheduled_day_ahead also returns offered day-ahead transfer capacity beside each border's schedule. Positive net is export from the area.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    area: areaInput(
      'Country or price zone whose borders to read. A country lists neighbouring countries, a price zone neighbouring zones.',
    ),
    counterpart: textInput(
      'One neighbour, as a country or zone, or "total" for one row per interval over all borders together. Default: one row per interval and border.',
    ),
    basis: choiceInput(
      ['physical', 'scheduled_day_ahead', 'scheduled_total'],
      'physical',
      'physical is metered flow. scheduled_day_ahead is trade from the day-ahead market, with offered day-ahead transfer capacity per border where published. scheduled_total includes intraday trade.',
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
  inputAliases: { ...AREA_ALIASES, ...WINDOW_ALIASES },
  output: z.object({
    ...seriesEnvelopeFields,
    counterpart_level: z
      .enum(['country', 'price_zone', 'control_area'])
      .describe('What the listed neighbours are.'),
    latest: newestSchema
      .nullable()
      .describe(
        'Net flow over the listed borders in the newest interval of the window that all of them reported; null when there is none.',
      ),
    net_position: z
      .object({
        net_mwh: z.number().describe('Net export over the window; negative is import.'),
        mean_mw: z.number().describe('Its average.'),
        method: z
          .enum(['published', 'sum_of_borders'])
          .describe(
            'published: the net position the platform gives for the area. sum_of_borders: added up here, over the intervals every listed border reported.',
          ),
      })
      .nullable()
      .describe("The area's total. Null for a single counterpart, and when no interval has one."),
    borders: z.array(borderSchema).describe('One entry per border, largest net export first.'),
    ...pagedFields(rowSchema, 'One row per interval and border, by start, then code.'),
    ...stagedFields,
  }),
  enrichment: noticeFields,
  enrichmentTrailer: noticeTrailer,
  errors: [
    { ...AREA_ERRORS[0], when: 'The area or the counterpart matched nothing.' },
    ...WINDOW_ERRORS,
    ...LOAD_ERRORS,
    ...STAGING_ERRORS,
  ],

  async handler(input, ctx) {
    checkStaging(input.stage);
    const { limit, notice: lowered } = LIMIT.apply(input.limit);
    const basis = BASES[input.basis];
    const { dataset } = basis;
    const call = await resolveAreaWindows(
      ctx,
      { areas: [input.area], from: input.from, to: input.to },
      {
        use: 'flow',
        maxDays: MAX_DAYS,
        newest: basis,
        defaultWindow: (newestEnd) => ({ from: newestEnd - DAY, to: newestEnd }),
      },
    );
    const area = call.areas[0] as AreaWindow;
    const { record, span, zone } = area;
    const wantsTotal = input.counterpart?.toLowerCase() === 'total';
    const named =
      input.counterpart === undefined || wantsTotal
        ? undefined
        : resolveAreaInput([input.counterpart], { use: 'flow', dataset }).areas[0]?.record;
    // Net positions are published for schedules only, and one border's net isn't the area's position.
    const positionColumn = basis.dataset === 'schedules' && !named ? basis.columns[0] : undefined;
    const files = monthsOf(span).flatMap((period): FileKey[] => [
      { dataset, period },
      ...(positionColumn ? [{ dataset: 'net_positions', period } as const] : []),
    ]);

    const {
      borders: rawBorders,
      choice,
      ensured,
      newestExport,
      published,
    } = await withFiles(ctx, files, async (ensured, read) => {
      const months = await eachSlice(wholeMonths(span), ctx.signal, (month) =>
        read((db) => {
          const own = [record.eic];
          return [
            ...readSeries(db, { ...basis, areas: own, span: month }),
            ...readSeries(db, { ...basis, partners: own, span: month }),
          ];
        }),
      );
      const stored = Map.groupBy(months.flat(), (series) =>
        series.area === record.eic ? (series.partner as Eic) : series.area,
      );
      const listed = [...stored.keys()].flatMap((eic) => areaByEic(eic) ?? []);
      const choice = chooseCounterparts(record, listed, named);
      const since = firstDayOf([...stored.values()].flat());
      const from = filesRead([...call.searched, ensured]);
      const own = read((db) => newestInterval(db, { ...basis, areas: [record.eic] }, from));
      return {
        ensured,
        choice,
        newestExport: own.get(record.eic)?.from ?? null,
        borders: await eachSlice(choice.partners, ctx.signal, (partner) =>
          readBorder(area, partner, stored.get(partner.eic) ?? [], {
            basis,
            files: from,
            read,
            since,
          }),
        ),
        published: positionColumn && readPosition(area, positionColumn, from, read),
      };
    });

    const includeOffered = input.basis === 'scheduled_day_ahead' && !wantsTotal;
    const offered =
      includeOffered && rawBorders.length > 0 && !isUnsettled(ensured)
        ? await loadOfferedCapacity(ctx, area, rawBorders)
        : undefined;
    const borders = offered?.borders ?? rawBorders;

    const total = await sumOfBorders(borders, span, ctx.signal);
    const summaries = await eachSlice(borders, ctx.signal, (border) => borderSummary(border, zone));
    const sum = statsOf(total.net);
    const position = published && statsOf(published.position);
    const best = position ?? sum;

    const shared = {
      now: getServices().now(),
      pending: isUnsettled(ensured),
      column: basis.columns[0],
      files: filesRead([...call.searched, ensured]),
    };
    const coverage: AreaCoverage[] = borders.map(({ net, newest, partner }) => ({
      area: partner,
      zone,
      entry: coverageOf(net, { ...shared, area: partner, dataset, newest }),
    }));
    if (choice.isEmpty) {
      const nothing = toTimeline([], span);
      const entry = coverageOf(nothing, { ...shared, area: record, dataset, newest: newestExport });
      coverage.push({ area: record, zone, entry });
    } else if (published) {
      const { newest, position: t } = published;
      const entry = coverageOf(t, { ...shared, area: record, dataset: 'net_positions', newest });
      if (entry.outcome !== 'not_reported') coverage.push({ area: record, zone, entry });
    }
    const entries = coverage.map(({ entry }) => entry);
    // Without a file for the window, a note says where the data begins, and the other bases have no more.
    const hasNoSuchSeries =
      choice.isEmpty &&
      record.reports.includes(dataset) &&
      ensured.ready.some(({ file }) => file.dataset === dataset) &&
      entries.every(({ outcome }) => outcome === 'not_reported');
    const envelope = await buildSeriesEnvelope(ctx, {
      ...call,
      ensured: [
        ensured,
        ...(offered && offered.ready.length > 0
          ? [{ absent: [], failed: [], pending: [], ready: offered.ready, [Symbol.dispose]() {} }]
          : []),
      ],
      gapsLimit: input.gaps_limit,
      coverage,
      // While a file is loading, what is absent says nothing about what is published.
      notes: shared.pending
        ? choice.reading
        : [
            ...choice.reading,
            ...choice.notes,
            ...(hasNoSuchSeries
              ? [
                  `Nothing is published for ${record.name} with basis "${input.basis}". Call again with ${OTHER_BASES[input.basis]}.`,
                ]
              : []),
            ...(overallOutcome(entries) === 'not_yet_published'
              ? [
                  `Nothing is published for this window yet. When to expect it: ${DATASETS[dataset].due}`,
                ]
              : []),
            // The entries of the borders come first, in the same order.
            ...borderNotes(borders, total, entries, { hasPosition: Boolean(position), zone }),
            ...(published && !position && sum
              ? [
                  `No net position is published for ${record.name} in this window, so net_position adds up the borders.`,
                ]
              : []),
            ...(offered?.notes ?? []),
          ],
    });

    const sourcesAt = (to: Resolution) =>
      wantsTotal
        ? eachSlice([total], ctx.signal, (flow) => flowRows('total', flow, to, zone))
        : eachSlice(borders, ctx.signal, (border) =>
            flowRows(border.partner.code, border, to, zone),
          );
    const rows = await sourcesAt(input.resolution);
    const page = await pageOfSources(rows, input.offset, limit, ctx.signal);
    const { notice: unstaged, ...staged } = await stageWindow(ctx, {
      tool: 'eurogrid_get_flows',
      input,
      envelope,
      sources: input.stage ? await sourcesAt('native') : [],
      columns: {
        duration_minutes: 'INTEGER',
        counterpart: 'VARCHAR',
        net_mw: 'DOUBLE',
        export_mw: 'DOUBLE',
        import_mw: 'DOUBLE',
        ...(includeOffered && {
          offered_export_mw: 'DOUBLE',
          offered_import_mw: 'DOUBLE',
        }),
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
      counterpart_level: AREA_TYPES[choice.level],
      latest: newestOf(total.net, zone) ?? null,
      net_position:
        named || !best
          ? null
          : {
              net_mwh: roundPower(best.mean * best.hours),
              mean_mw: roundPower(best.mean),
              method: position ? ('published' as const) : ('sum_of_borders' as const),
            },
      borders: summaries.toSorted(
        (a, b) => (b.net_mwh ?? Number.NEGATIVE_INFINITY) - (a.net_mwh ?? Number.NEGATIVE_INFINITY),
      ),
      ...page,
      ...staged,
    };
  },
  format: (result) => formatAnswer(result),
});

/** Power across one border or several, seen from the area. `net` is NaN where either direction is. */
interface Flow {
  exports: Timeline;
  imports: Timeline;
  net: Timeline;
  offeredExports?: Timeline;
  offeredImports?: Timeline;
}

/** One border on its own intervals, over the part of the window in which the partner exists. */
interface Border extends Flow {
  /** When the border counts towards a total: not on days before its first value on which others have one, since the link may be new. */
  counted: Span;
  /** The part of the window in which the partner exists and publishes the schedule dataset. */
  existing: Span;
  /** Start of the newest interval with both directions in the files read, inside the window or not. */
  newest: number | null;
  partner: AreaRecord;
  series: readonly StoredSeries[];
}

/** Which neighbours an answer lists. */
interface CounterpartChoice {
  /** Nothing at all is published for the area in these months. */
  isEmpty: boolean;
  level: BorderLevel;
  notes: string[];
  /** By code. */
  partners: AreaRecord[];
  /** What the area the caller named stands for in the rows, where that is another one. */
  reading: string[];
}

const isWithin = (area: AreaRecord, around: AreaRecord): boolean =>
  around.zones?.includes(area.eic) === true || area.parent === around.eic;

/**
 * Picks from the partners the files list, which are at overlapping levels, so that each neighbour is there once (R12).
 * `named` is the one the caller asked for.
 */
function chooseCounterparts(
  area: AreaRecord,
  listed: readonly AreaRecord[],
  named: AreaRecord | undefined,
): CounterpartChoice {
  const level = typeReadAs(area, 'flow');
  const isEmpty = listed.length === 0;
  const answer = (
    partners: readonly AreaRecord[],
    { notes = [], reading = [] }: Partial<Pick<CounterpartChoice, 'notes' | 'reading'>> = {},
  ): CounterpartChoice => ({
    isEmpty,
    level,
    notes,
    reading,
    partners: partners.toSorted((a, b) => a.code.localeCompare(b.code)),
  });
  const all = [...listed.filter(({ types }) => types.includes(level)), ...standIns(listed, level)];
  const partners = all.filter(({ parent }) => !all.some(({ eic }) => eic === parent));
  if (isEmpty || !named) {
    const parts = partners.filter(({ types }) => !types.includes(level));
    const names = parts.map(({ code, name }) => `${code} (${name})`).join(', ');
    return answer(partners, {
      notes:
        parts.length > 0
          ? [`Listed by zone or control area, because nothing is published by country: ${names}.`]
          : [],
    });
  }

  const ownLevel = (partner: AreaRecord): BorderLevel =>
    partner.types.includes(level) ? level : partner.types.includes('BZN') ? 'BZN' : 'CTA';
  if (listed.includes(named)) return { ...answer([named]), level: ownLevel(named) };
  const inside = partsOf(named, listed);
  const [first] = inside;
  if (first) {
    const codes = inside.map(({ code }) => code).join(', ');
    const note = `${named.name} is read as ${codes}: borders of ${area.code} are published by ${ownLevel(first) === 'BZN' ? 'price zone' : 'control area'}.`;
    return { ...answer(inside, { reading: [note] }), level: ownLevel(first) };
  }
  const around = listed.find((partner) => isWithin(named, partner));
  if (around) {
    return answer([around], {
      reading: [
        `${named.code} is read as ${around.name}, all of it: borders of ${area.code} are published by country. For ${named.code} alone pass a price zone as area.`,
      ],
    });
  }
  return answer([], {
    notes: [
      `No border between ${area.name} and ${named.name} is published. ${area.name} has: ${partners.map(({ code }) => code).join(', ')}.`,
    ],
  });
}

/** The listed price zones inside an area, else its listed control areas: either way each part once. */
function partsOf(whole: AreaRecord, listed: readonly AreaRecord[]): AreaRecord[] {
  const inside = listed.filter((area) => isWithin(area, whole));
  const zones = inside.filter(({ types }) => types.includes('BZN'));
  return zones.length > 0 ? zones : inside;
}

/** For a country's borders: the parts of neighbouring countries that aren't listed themselves. */
function standIns(listed: readonly AreaRecord[], level: AreaType): AreaRecord[] {
  if (level !== 'CTY') return [];
  const countries = new Set(
    listed.flatMap((area) => (area.parent ? (areaByEic(area.parent) ?? []) : [])),
  );
  return [...countries]
    .filter((country) => country.types.includes('CTY') && !listed.includes(country))
    .flatMap((country) => partsOf(country, listed));
}

/** Lays out both directions of a border. `series` are those between the two areas, over the whole months of the window. */
function readBorder(
  { record, span }: AreaWindow,
  partner: AreaRecord,
  series: readonly StoredSeries[],
  {
    basis,
    files,
    read,
    since,
  }: { basis: Basis; files: readonly FileKey[]; read: ReadSlice; since: number },
): Border {
  const existing = publishedPart(partner, span, basis.dataset) ?? span;
  const grid = toTimeline(series, existing);
  const [out = [], back = []] = [record.eic, partner.eic].map((from) =>
    series.filter(({ area }) => area === from),
  );
  const exports = regrid(toTimeline(out, existing), grid);
  const imports = regrid(toTimeline(back, existing), grid);
  const newest = read((db) =>
    [
      newestInterval(db, { ...basis, areas: [record.eic], partners: [partner.eic] }, files),
      newestInterval(db, { ...basis, areas: [partner.eic], partners: [record.eic] }, files),
    ].flatMap((found) => [...found.values()].map(({ from }) => from)),
  );
  const firstDay = firstDayOf(series);
  const from = firstDay > since ? Math.max(existing.from, firstDay) : existing.from;
  return {
    partner,
    series,
    existing,
    exports,
    imports,
    net: difference(exports, imports),
    newest: newest.length > 0 ? Math.min(...newest) : null,
    counted: { from, to: existing.to },
  };
}

/**
 * Loads optional day-ahead offered transfer capacity beside settled schedules, aligns each exact `(area, partner)` pair to
 * the border's schedule grid, and returns any notes plus ready file entries for source attribution.
 */
async function loadOfferedCapacity(
  ctx: Context,
  { record, span }: AreaWindow,
  borders: readonly Border[],
): Promise<{ borders: readonly Border[]; notes: string[]; ready: EnsureResult['ready'] }> {
  const months = monthsOf(span);
  const files = months
    .filter((period) => period >= FIRST_OFFERED_PERIOD)
    .map((period): FileKey => ({ dataset: 'offered_capacity', period }));
  const notes: string[] = months.some((period) => period < FIRST_OFFERED_PERIOD)
    ? [`${DATASETS.offered_capacity.title}: the published data begins in ${FIRST_OFFERED_PERIOD}.`]
    : [];
  if (files.length === 0) return { borders, notes, ready: [] };

  const alternatives = new Map(
    borders.map(({ partner }) => [partner, offerAlternatives(record, partner, span)]),
  );
  const pairs = [...alternatives.values()].flat();
  const partnerEics = [
    ...new Set([...borders.map(({ partner }) => partner.eic), ...pairs.map(({ to }) => to.eic)]),
  ];
  const loaded = await withOptionalFiles(ctx, files, async (ensured, read) => {
    if (ensured.ready.length === 0) return [];
    const readyPeriods = new Set(ensured.ready.map(({ file }) => file.period));
    const readyMonths = wholeMonths(span).filter((month) =>
      readyPeriods.has(new Date(month.from * 1000).toISOString().slice(0, 7)),
    );
    const query = { dataset: 'offered_capacity', columns: ['offered'] } as const;
    const own = [...new Set([record.eic, ...pairs.map(({ from }) => from.eic)])];
    const chunks = await eachSlice(readyMonths, ctx.signal, (month) =>
      read((db) => [
        ...readSeries(db, { ...query, areas: own, partners: partnerEics, span: month }),
        ...readSeries(db, { ...query, areas: partnerEics, partners: own, span: month }),
      ]),
    );
    const series = chunks.flat();
    if (!isUnsettled(ensured)) {
      await eachSlice(pairs, ctx.signal, (pair) => {
        const { from, to } = pair;
        const directions = [
          [from.eic, to.eic],
          [to.eic, from.eic],
        ] as const;
        for (const [a, b] of directions) {
          const offers = series.filter((s) => s.area === a && s.partner === b);
          if (!offers.length) continue;
          const offered = toTimeline(offers, span);
          if (!hasValue(offered)) continue;
          // The suggested call needs a schedule on the same border to return the offer.
          pair.available = read((db) =>
            directions.some(([area, partner]) => {
              const schedules = readSeries(db, {
                ...BASES.scheduled_day_ahead,
                areas: [area],
                partners: [partner],
                span,
              });
              const grid = toTimeline(schedules, span);
              return regrid(offered, grid).value.some(
                (mw, i) => !Number.isNaN(mw) && !Number.isNaN(grid.value[i]),
              );
            }),
          );
          if (pair.available) break;
        }
      });
    }
    return series;
  });

  if ('error' in loaded) {
    notes.push(`${DATASETS.offered_capacity.title} could not be loaded: ${loaded.error.message}`);
    return { borders, notes, ready: [] };
  }

  const { ensured, value: series } = loaded;
  const enriched =
    ensured.ready.length === 0
      ? borders
      : borders.map((border): Border => {
          const out = series.filter(
            (each) => each.area === record.eic && each.partner === border.partner.eic,
          );
          const back = series.filter(
            (each) => each.area === border.partner.eic && each.partner === record.eic,
          );
          return {
            ...border,
            offeredExports: regrid(toTimeline(out, border.existing), border.exports),
            offeredImports: regrid(toTimeline(back, border.existing), border.exports),
          };
        });

  if (ensured.pending.length > 0) {
    const periods = ensured.pending.map(({ period }) => period).join(', ');
    notes.push(
      `Offered day-ahead transfer capacity (${periods}) was still loading, so offered fields are left out for those periods. Repeat the call to include them.`,
    );
  }
  for (const { error, file } of ensured.failed) {
    notes.push(
      `${DATASETS.offered_capacity.title}, ${file.period}, could not be loaded: ${error.message}`,
    );
  }
  if (ensured.absent.length > 0) {
    if (ensured.ready.length === 0 && !isUnsettled(ensured)) {
      notes.push(
        'No offered day-ahead transfer capacity file is published for this window, so offered fields are left out.',
      );
    } else {
      const periods = ensured.absent.map(({ period }) => period).join(', ');
      notes.push(`No offered day-ahead transfer capacity file is published for ${periods}.`);
    }
  }
  if (ensured.ready.length > 0 && !isUnsettled(ensured)) {
    const missing = enriched.flatMap(({ existing, offeredExports, offeredImports, partner }) => {
      if (existing.to <= FIRST_OFFERED_EPOCH) return [];
      return hasValue(offeredExports) || hasValue(offeredImports) ? [] : [partner];
    });
    if (missing.length > 0) {
      const hints = missing.flatMap((partner) =>
        (alternatives.get(partner) ?? []).flatMap(({ from, to, available }) => {
          if (!available) return [];
          const changes = [];
          if (from !== record)
            changes.push(`${from.code === 'IT' ? '"Italy"' : from.code} as area`);
          if (to !== partner)
            changes.push(`${to.code === 'IT' ? '"Italy"' : to.code} as counterpart`);
          return [`For ${partner.code}, pass ${changes.join(' and ')}.`];
        }),
      );
      const hint = hints.length > 0 ? ` ${hints.join(' ')}` : '';
      notes.push(
        `No offered day-ahead transfer capacity is published for ${missing.map(({ code }) => code).join(', ')} in this window.${hint}`,
      );
    }
  }
  return { borders: enriched, notes, ready: ensured.ready };
}

/** Alternate levels are only candidates for advice. They never supply figures for another border. */
function offerAlternatives(record: AreaRecord, partner: AreaRecord, span: Span) {
  if (record.country === partner.country) return [];
  const levels = (area: AreaRecord) => {
    if (area.country === 'IT' && area.parent) {
      const country = areaByEic(area.parent);
      if (country?.code === 'IT') return [area, country];
    }
    if (area.types.includes('BZN') || area.code === 'IT') return [area];
    return [
      area,
      ...(area.zones ?? []).flatMap((eic) => {
        const zone = areaByEic(eic);
        return zone && zone !== area && publishedPart(zone, span, 'schedules') ? [zone] : [];
      }),
    ];
  };
  const partners = levels(partner);
  return levels(record).flatMap((from) =>
    partners.flatMap((to) => {
      if (from === to || (from === record && to === partner)) return [];
      if (from === record && !record.types.includes('BZN')) return [];
      return [{ from, to, available: false }];
    }),
  );
}

/** Start of the first UTC day on which any of the series has a value. */
function firstDayOf(series: readonly StoredSeries[]): number {
  return Math.min(...series.map(({ days }) => Math.min(...days.keys()))) * DAY;
}

/** The net position the platform publishes for the area's schedules. */
function readPosition(
  { record, span }: AreaWindow,
  column: 'day_ahead' | 'total',
  files: readonly FileKey[],
  read: ReadSlice,
): { newest: number | null; position: Timeline } {
  const query = { dataset: 'net_positions', columns: [column], areas: [record.eic] } as const;
  return read((db) => ({
    position: toTimeline(readSeries(db, { ...query, span }), span),
    newest: newestInterval(db, query, files).get(record.eic)?.from ?? null,
  }));
}

/** The borders added up, NaN where one that counts at the time has no value. */
async function sumOfBorders(
  borders: readonly Border[],
  span: Span,
  signal: AbortSignal,
): Promise<Flow> {
  const grid = toTimeline(
    borders.flatMap(({ series }) => series),
    span,
  );
  const added = new Uint8Array(grid.start.length);
  const empty = () => new Float64Array(grid.start.length);
  const sums = { exports: empty(), imports: empty(), net: empty() };
  await eachSlice(borders, signal, ({ counted, exports, imports, net }) => {
    const own = [
      { sum: sums.exports, value: regrid(exports, grid).value },
      { sum: sums.imports, value: regrid(imports, grid).value },
      { sum: sums.net, value: regrid(net, grid).value },
    ];
    for (const [i, start] of grid.start.entries()) {
      if (start < counted.from || start >= counted.to) continue;
      added[i] = 1;
      for (const { sum, value } of own) sum[i] = (sum[i] as number) + (value[i] as number);
    }
  });
  const flow = (sum: Float64Array): Timeline => ({
    ...grid,
    value: sum.map((value, i) => (added[i] ? value : Number.NaN)),
  });
  return { exports: flow(sums.exports), imports: flow(sums.imports), net: flow(sums.net) };
}

function borderSummary(
  { exports, imports, net, offeredExports, offeredImports, partner }: Border,
  zone: string,
): z.infer<typeof borderSchema> {
  const [out, back, both] = [statsOf(exports), statsOf(imports), statsOf(net)];
  const reversed = statsOf({ ...net, value: net.value.map((value) => -value) });
  const exportOffer = offerComparison(exports, offeredExports);
  const importOffer = offerComparison(imports, offeredImports);
  const absent = net.value.length - (both?.intervals ?? 0);
  return {
    code: partner.code,
    name: partner.name,
    ...(out && { export_mwh: roundPower(out.mean * out.hours) }),
    ...(back && { import_mwh: roundPower(back.mean * back.hours) }),
    ...(both &&
      reversed && {
        net_mwh: roundPower(both.mean * both.hours),
        hours_exporting: reversed.negativeHours,
        hours_importing: both.negativeHours,
        ...(both.max.value > 0 && { peak_export: point(both.max, zone, roundPower) }),
        ...(reversed.max.value > 0 && { peak_import: point(reversed.max, zone, roundPower) }),
      }),
    ...(exportOffer && {
      hours_export_compared: exportOffer.compared,
      hours_export_at_offer: exportOffer.at,
      hours_export_above_offer: exportOffer.above,
    }),
    ...(importOffer && {
      hours_import_compared: importOffer.compared,
      hours_import_at_offer: importOffer.at,
      hours_import_above_offer: importOffer.above,
    }),
    ...(absent > 0 && { unreported_intervals: absent }),
    newest: newestOf(net, zone),
  };
}

/**
 * Duration-weighted comparison of a direction's schedule against its positive offered transfer capacity, using unrounded
 * published/regridded values. Returns undefined when no interval has both a schedule and an offer above 0.
 */
function offerComparison(
  schedule: Timeline,
  offered: Timeline | undefined,
): { above: number; at: number; compared: number } | undefined {
  if (!offered) return;
  let comparedMinutes = 0;
  let atMinutes = 0;
  let aboveMinutes = 0;
  for (const [i, mw] of schedule.value.entries()) {
    const offer = offered.value[i] as number;
    if (Number.isNaN(mw) || !(offer > 0)) continue;
    const minutes = schedule.minutes[i] as number;
    comparedMinutes += minutes;
    if (mw === offer) atMinutes += minutes;
    else if (mw > offer) aboveMinutes += minutes;
  }
  if (comparedMinutes === 0) return;
  return {
    compared: comparedMinutes / 60,
    at: atMinutes / 60,
    above: aboveMinutes / 60,
  };
}

/** Start of the newest interval with a value, before all time when there is none. */
function newestStart({ start, value }: Timeline): number {
  return start[value.findLastIndex((one) => !Number.isNaN(one))] ?? Number.NEGATIVE_INFINITY;
}

/** The newest interval with a value. */
function newestOf(net: Timeline, zone: string): z.infer<typeof newestSchema> | undefined {
  const last = net.value.findLastIndex((value) => !Number.isNaN(value));
  if (last < 0) return;
  return {
    start: formatLocal(net.start[last] as number, zone),
    net_mw: roundPower(net.value[last] as number),
  };
}

/** Whether `timeline` has at least one published value. */
function hasValue(timeline: Timeline | undefined): boolean {
  return timeline?.value.some((one) => !Number.isNaN(one)) ?? false;
}

/** What makes a border's figures or the total incomplete. `entries` has the coverage of each border. */
function borderNotes(
  borders: readonly Border[],
  total: Flow,
  entries: readonly CoverageEntry[],
  { hasPosition, zone }: { hasPosition: boolean; zone: string },
): string[] {
  const oneWay = borders.flatMap(({ exports, imports, partner }) => {
    if (hasValue(exports) === hasValue(imports)) return [];
    return `${partner.code} (${hasValue(exports) ? 'exports' : 'imports'} only)`;
  });
  const notes =
    oneWay.length > 0
      ? [
          `One direction is missing for ${oneWay.join(', ')}, so there is no net flow. The missing direction is not zero${hasPosition ? ', and the published net position may leave it out' : ''}.`,
        ]
      : [];
  if (borders.length < 2) return notes;

  const late = borders.flatMap(({ counted, net, partner }) =>
    counted.from > (net.start[0] ?? counted.from)
      ? `${partner.code} from ${formatLocal(counted.from, zone)}`
      : [],
  );
  // What no border has published yet isn't left out: there is nothing of that time to add up.
  const published = Math.max(...borders.map(({ net }) => newestStart(net)));
  const holes = borders.map(({ counted }, i) =>
    (entries[i]?.gaps ?? []).flatMap(({ span, state }) => {
      const from = Math.max(span.from, counted.from);
      const to = state === 'missing' ? span.to : Math.min(span.to, published + 1);
      return from < to ? { from, to } : [];
    }),
  );
  const isIn = (start: number, spans: readonly Span[]) =>
    spans.some(({ from, to }) => start >= from && start < to);
  const all = holes.flat();
  const absent = total.net.start.filter((start) => isIn(start, all)).length;
  const holders = borders.flatMap(({ net, partner }, i) => {
    const own = net.start.filter((start) => isIn(start, holes[i] ?? [])).length;
    return own > 0 ? `${partner.code} (${own})` : [];
  });
  return [
    ...notes,
    ...(late.length > 0
      ? [
          `Figures over all borders include these only from their first day with values: ${late.join(', ')}.`,
        ]
      : []),
    ...(holders.length > 0
      ? [
          `Figures over all borders leave out ${absent} of ${total.net.value.length} intervals, in which a border has no net flow. Intervals without one: ${holders.join(', ')}.`,
        ]
      : []),
  ];
}

/** The rows of one border, or of the total. */
function flowRows(counterpart: string, flow: Flow, to: Resolution, zone: string): RowSource<Row> {
  const both = aggregate(flow.net, to, zone);
  const out = aggregate(flow.exports, to, zone);
  const back = aggregate(flow.imports, to, zone);
  const offeredOut = flow.offeredExports && aggregate(flow.offeredExports, to, zone).mean;
  const offeredBack = flow.offeredImports && aggregate(flow.offeredImports, to, zone).mean;
  const { absent, mean: net, start } = both;
  const { mean: exports } = out;
  const { mean: imports } = back;
  const [netMwh, exportMwh, importMwh] = isLongerThanHour(to)
    ? [both, out, back].map(energyOfBuckets)
    : [];
  const energy = (mwh: Float64Array | undefined, i: number) => roundPower(mwh?.[i] ?? Number.NaN);
  const isPublished = to === 'native' && counterpart !== 'total';
  const mean = (values: Float64Array, i: number) => {
    const value = values[i] as number;
    return isPublished ? value : roundPower(value);
  };
  return {
    start,
    has: (i) => [net, exports, imports].some((values) => !Number.isNaN(values[i])),
    row: (i) => ({
      counterpart,
      start: formatLocal(start[i] as number, zone),
      ...reported({
        duration_minutes: to === 'native' ? flow.net.minutes[i] : undefined,
        net_mw: roundPower(net[i] as number),
        export_mw: mean(exports, i),
        import_mw: mean(imports, i),
        offered_export_mw: offeredOut && mean(offeredOut, i),
        offered_import_mw: offeredBack && mean(offeredBack, i),
        net_mwh: energy(netMwh, i),
        export_mwh: energy(exportMwh, i),
        import_mwh: energy(importMwh, i),
        unreported_intervals: Number.isNaN(net[i]) ? undefined : absent[i] || undefined,
      }),
    }),
  };
}
