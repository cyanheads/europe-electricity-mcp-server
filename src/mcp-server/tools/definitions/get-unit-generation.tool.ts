/**
 * @fileoverview eurogrid_get_unit_generation: what named power plant units produced, against their registered capacity.
 * @module mcp-server/tools/definitions/get-unit-generation
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { countLimit } from '@/mcp-server/tools/count-limit.js';
import {
  buildSeriesEnvelope,
  gapsNotice,
  loadingNotice,
  notify,
  point,
  utcDate,
} from '@/mcp-server/tools/envelope.js';
import {
  LOAD_ERRORS,
  STAGING_ERRORS,
  sizeErrors,
  WINDOW_ERRORS,
} from '@/mcp-server/tools/errors.js';
import {
  gapsLimitInput,
  MAX_LIST,
  nameMisses,
  offsetInput,
  requiredListInput,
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
import { isUnsettled, spanOver, windowBounds } from '@/mcp-server/tools/windows.js';
import { getServices } from '@/services/app-services.js';
import { areaByEic } from '@/services/areas/resolve.js';
import { newestInterval, readSeries } from '@/services/cache/reader.js';
import {
  filesRead,
  newestPublished,
  type ReadSlice,
  withFiles,
} from '@/services/cache/serve-call.js';
import { roundPower, roundShare } from '@/services/rounding.js';
import {
  aggregate,
  energyOfBuckets,
  isLongerThanHour,
  onGrid,
} from '@/services/series/aggregate.js';
import { coverageOf } from '@/services/series/coverage.js';
import { checkRequestSize, eachSlice, pauser } from '@/services/series/slices.js';
import { statsOf } from '@/services/series/stats.js';
import { toTimeline } from '@/services/series/timeline.js';
import { dueAt } from '@/services/time/due.js';
import { monthsOf, parseWindow } from '@/services/time/window.js';
import { bucketStart, formatLocal } from '@/services/time/zones.js';
import type {
  AreaRecord,
  CoverageEntry,
  FileKey,
  Resolution,
  Span,
  Timeline,
  UnitRecord,
} from '@/services/types.js';
import { isPlantOnly, nameOf } from '@/services/units/match.js';
import type { UnitIndex } from '@/services/units/registry.js';

const DAY = 86_400;
const MAX_DAYS = 92;
const DEFAULT_DAYS = 7;
const MAX_CANDIDATES = 1000;
const CANDIDATES = countLimit({
  default: 25,
  cap: MAX_CANDIDATES,
  name: 'candidates_limit',
  noun: 'plants per ambiguous name',
  describe: (past) =>
    `Plants to list per ambiguous name. Default 25; ${past}. 0 returns counts only.`,
});
const LIMIT = countLimit({ default: 100, cap: 8000 });
const DATASET = 'unit_generation';
const SERIES = { dataset: DATASET, columns: ['output', 'consumption'] } as const;

const rowSchema = z
  .object({
    unit: z.string().describe('Unit name.'),
    code: z.string().describe('EIC code of the unit.'),
    start: z.string().describe('Start of the row, local time.'),
    duration_minutes: nativeDuration,
    output_mw: z
      .number()
      .optional()
      .describe(
        'Output. At native resolution it is absent where only consumption is published: the unit produced nothing then, and coarser rows count that as 0.',
      ),
    consumption_mw: z
      .number()
      .optional()
      .describe(
        'Power drawn: charging or pumping for storage, own use for other plants. Never subtracted from output.',
      ),
    output_mwh: z
      .number()
      .optional()
      .describe(
        'Energy produced, over the intervals with a value. Only on day, week and month rows; the first and last end with the window.',
      ),
    unreported_intervals: z
      .number()
      .int()
      .optional()
      .describe('Published intervals without a value in this row, which its means leave out.'),
  })
  .describe('One row.');
type Row = z.infer<typeof rowSchema>;

const summarySchema = z
  .object({
    unit: z.string().describe('Unit name.'),
    code: z.string().describe('EIC code of the unit.'),
    plant: z.string().describe('Plant it belongs to.'),
    fuel: z.string().describe('Fuel.'),
    area: z.string().describe('Area code.'),
    output_mwh: z.number().describe('Energy produced in the reported intervals.'),
    mean_mw: z.number().describe('Average output over the reported intervals.'),
    peak: pointField('Highest interval.'),
    hours_at_zero: z.number().describe('Hours in which the unit produced nothing.'),
    registered: z
      .array(
        z
          .object({
            mw: z.number().describe('Registered capacity.'),
            from: z.string().describe('First date (UTC) with it.'),
            to: z.string().nullable().describe('Date (UTC) it ends; null while it holds.'),
          })
          .describe('One value.'),
      )
      .describe('Capacity in force during the window. Empty when the registry has none.'),
    share_of_registered: z
      .number()
      .optional()
      .describe(
        'Energy produced over registered capacity times reported hours: 1 is full output throughout.',
      ),
    consumption_mwh: z.number().optional().describe('Energy drawn, when there was any.'),
  })
  .describe('One unit.');
type Summary = z.infer<typeof summarySchema>;

const { area: _area, ...coverageFields } = seriesEnvelopeFields.coverage.element.shape;
/** Coverage by unit: the code of a unit isn't one to pass as an area. */
const coverageSchema = z
  .object({ unit: z.string().describe('Code of the unit.'), ...coverageFields })
  .describe('One unit.');

export const getUnitGeneration = tool('eurogrid_get_unit_generation', {
  title: 'eurogrid_get_unit_generation',
  description:
    'Get what named power plant units produced, with average output as a share of registered capacity and hours at zero. Takes unit or plant names or EIC codes; a plant name covers all its units. Values come within hours in some areas, such as France and Poland, and after up to five days in most. Covers larger units, as a rule from 100 MW. To learn why a unit was off use eurogrid_search_outages.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    units: requiredListInput(
      'Unit or plant names, or EIC codes: "Flamanville 3", "Flamanville", "17W100P100P03639".',
    ),
    ...windowInputs({
      clock: "the unit's own time",
      defaultWindow: `the newest ${DEFAULT_DAYS} published days`,
      maxDays: MAX_DAYS,
    }),
    resolution: resolutionInput(),
    candidates_limit: CANDIDATES.schema,
    limit: LIMIT.schema,
    offset: offsetInput,
    gaps_limit: gapsLimitInput,
    stage: stageInput,
  }),
  inputAliases: { ...WINDOW_ALIASES, plant: 'units', plants: 'units', unit: 'units' },
  output: z.object({
    ...seriesEnvelopeFields,
    coverage: z.array(coverageSchema).describe('How complete each unit is.'),
    summary: z
      .array(summarySchema)
      .describe('Figures over published intervals, one entry per unit with a value.'),
    remaining_units: z
      .array(z.string())
      .optional()
      .describe('Unserved names. Pass as units with the returned window for the next batch.'),
    ambiguous: z
      .array(
        z
          .object({
            input: z.string().describe('The name as given.'),
            total_candidates: z.number().int().describe('Distinct plants before candidates_limit.'),
            candidates: z
              .array(
                z
                  .object({
                    name: z.string().describe('Plant name.'),
                    code: z.string().describe('Code to pass in units.'),
                    area: z.string().describe('Area code.'),
                    fuel: z.string().describe('Fuel.'),
                    location: z.string().optional().describe('Location, as the operator wrote it.'),
                  })
                  .describe('One plant.'),
              )
              .describe('Plants it fits, up to candidates_limit.'),
          })
          .describe('One name.'),
      )
      .describe('Names that fit several plants and are not in the answer. Pass a code instead.'),
    ...pagedFields(rowSchema, 'One row per interval and unit, by start, then unit.'),
    ...stagedFields,
  }),
  enrichment: noticeFields,
  enrichmentTrailer: noticeTrailer,
  errors: [
    {
      reason: 'unit_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'No name or code matched and no names remain to try.',
      recovery:
        'Call eurogrid_get_installed_capacity with by "unit" and part of the name as unit, then pass a returned unit_code.',
    },
    ...WINDOW_ERRORS,
    ...sizeErrors('units'),
    ...LOAD_ERRORS,
    ...STAGING_ERRORS,
  ],

  async handler(input, ctx) {
    checkStaging(input.stage);
    const { limit, notice: lowered } = LIMIT.apply(input.limit);
    const candidates = CANDIDATES.apply(input.candidates_limit);
    const served = input.units.slice(0, MAX_LIST);
    const remaining = input.units.slice(MAX_LIST);
    const now = getServices().now();
    const registry = await withFiles(
      ctx,
      [{ dataset: 'units', period: 'all' }],
      async (ensured) => ({
        ensured,
        ...(await namedUnits(served, getServices().units(), candidates.limit, ctx.signal)),
      }),
    );
    const { ambiguous, units: named, unresolved } = registry;
    const isLoaded = registry.ensured.ready.length > 0;
    if (isLoaded && named.length === 0 && ambiguous.length === 0 && remaining.length === 0) {
      throw ctx.fail('unit_not_found', `No plant or unit is called ${nameMisses(unresolved)}.`, {
        unresolved,
      });
    }

    const search =
      input.to === undefined && named.length > 0
        ? await newestPublished(ctx, { ...SERIES, items: named.map(({ code }) => code) })
        : undefined;
    const searched = search ? [search.ensured] : [];
    const last = [...(search?.newest.values() ?? [])].reduce<Span | undefined>(
      (best, each) => (best && best.to >= each.to ? best : each),
      undefined,
    );
    const windowOf = (zone: string): Span => {
      const newestEnd = last?.to ?? now;
      return (
        parseWindow(input, { zone, now, maxDays: MAX_DAYS, newestEnd }) ??
        newestDays(newestEnd, zone)
      );
    };
    const zones = [...new Set(named.map(({ area }) => area.timeZone))];
    if (zones.length === 0) zones.push('UTC');
    const windows = new Map(zones.map((zone) => [zone, windowOf(zone)]));
    const span = spanOver([...windows.values()]);
    checkRequestSize(named, (span.to - span.from) / DAY, 'units');

    // While the registry itself is loading, the months can load beside it. Once it is there, no unit means nothing to read.
    const months = isLoaded && named.length === 0 ? [] : monthsOf(span);
    const files = months.map((period): FileKey => ({ dataset: DATASET, period }));
    const { ensured, found } = await withFiles(ctx, files, async (ensured, read) => ({
      ensured,
      found: await eachSlice(named, ctx.signal, (unit) =>
        readUnit(read, unit, windows.get(unit.area.timeZone) ?? span, {
          files: filesRead([...searched, ensured]),
          index: getServices().units(),
        }),
      ),
    }));

    const { left, units } = withoutRetired(found);
    const pending = isUnsettled(ensured);
    const areas = new Map(units.map(({ area }) => [area.eic, area]));
    const whole = await buildSeriesEnvelope(ctx, {
      use: 'unit',
      defaulted: input.to === undefined,
      searched,
      window: windowBounds(input, windows),
      ensured: [registry.ensured, ensured],
      gapsLimit: input.gaps_limit,
      resolution: {
        areas: [...areas.values()].map((record) => ({ input: null, record })),
        notes: [],
        unresolved,
      },
      coverage: units.map((unit) => ({
        area: unit.area,
        entry: coverageOfUnit(unit, { now, pending }),
        zone: unit.area.timeZone,
      })),
      notes: [
        last && !searched.some(isUnsettled) && isOverdue(last, now)
          ? `Newer values are overdue. The newest published interval ended at ${formatLocal(last.to, zones[0] ?? 'UTC')}.`
          : '',
        ...(pending ? [] : unitNotes(units, left)),
      ].filter(Boolean),
    });
    // Without a unit there is no coverage to take the outcome from, and the names are what is missing.
    const envelope =
      units.length === 0 && whole.outcome === 'not_reported'
        ? { ...whole, outcome: 'partial' as const }
        : whole;

    const sourcesAt = (to: Resolution) => units.map((unit) => rowsOf(unit, to));
    const rows = sourcesAt(input.resolution);
    const page = await pageOfSources(rows, input.offset, limit, ctx.signal);
    const { notice: unstaged, ...staged } = await stageWindow(ctx, {
      tool: 'eurogrid_get_unit_generation',
      input: { ...input, units: served },
      envelope,
      sources: input.stage ? sourcesAt('native') : [],
      columns: {
        duration_minutes: 'INTEGER',
        unit: 'VARCHAR',
        code: 'VARCHAR',
        output_mw: 'DOUBLE',
        consumption_mw: 'DOUBLE',
      },
    });
    notify(
      ctx,
      loadingNotice(envelope),
      lowered,
      candidates.notice,
      remaining.length > 0
        ? `Rows, summary, coverage and any staged table cover only the first ${MAX_LIST} names. Pass remaining_units as units with the returned window for the next batch.`
        : undefined,
      ...ambiguous.map(({ candidates: listed, input: name, total_candidates: total }) => {
        if (total === listed.length)
          return `"${name}" fits ${total} plants. Pass the code of the one you mean.`;
        const hint =
          total > MAX_CANDIDATES
            ? 'Use a longer name to narrow the list.'
            : `Pass candidates_limit ${total} to list them all.`;
        return `"${name}" fits ${total} plants, of which ambiguous lists ${listed.length}. ${hint} Pass the code of the one you mean.`;
      }),
      pageNotice(page, input.offset, envelope.window),
      gapsNotice(envelope),
      unstaged,
    );
    return {
      ...envelope,
      coverage: envelope.coverage.map(({ area: unit, ...entry }) => ({ unit, ...entry })),
      summary: units.flatMap((unit) => summaryOf(unit) ?? []),
      ...(remaining.length > 0 && { remaining_units: remaining }),
      ambiguous,
      ...page,
      ...staged,
    };
  },
  format: (result) => formatAnswer(result),
});

/** A unit that was asked for. */
interface NamedUnit {
  area: AreaRecord;
  code: string;
  /** The first name it was asked for by. */
  input: string;
  name: string;
  record: UnitRecord;
}

interface Names {
  ambiguous: {
    candidates: { area: string; code: string; fuel: string; location?: string; name: string }[];
    input: string;
    /** How many plants the name fits; `candidates` lists the first of them. */
    total_candidates: number;
  }[];
  units: NamedUnit[];
  unresolved: { closest: string[]; input: string }[];
}

/** What the names stand for. A unit named twice comes once. */
async function namedUnits(
  inputs: readonly string[],
  index: UnitIndex,
  candidatesLimit: number,
  signal: AbortSignal,
): Promise<Names> {
  const units = new Map<string, NamedUnit>();
  const names: Omit<Names, 'units'> = { ambiguous: [], unresolved: [] };
  // Each name is looked for among all those in the registry.
  const pause = pauser(signal);
  for (const input of inputs) {
    await pause();
    const match = index.match(input);
    if (match.kind === 'none') {
      names.unresolved.push({ input, closest: index.closest(input) });
    } else if (match.kind === 'ambiguous') {
      const plants = plantsOf(match.units);
      names.ambiguous.push({
        input,
        total_candidates: plants.length,
        candidates: plants.slice(0, candidatesLimit).map((record) => ({
          name: record.plantName ?? nameOf(record),
          code: record.plantCode ?? record.unitCode,
          area: areaOf(record)?.code ?? 'unknown',
          fuel: record.fuel ?? 'unknown',
          ...(record.location !== null && { location: record.location }),
        })),
      });
    } else {
      for (const record of match.units) {
        const area = areaOf(record);
        const code = record.unitCode;
        if (area && !units.has(code)) {
          units.set(code, { area, code, input, name: nameOf(record), record });
        }
      }
    }
  }
  return { ...names, units: [...units.values()] };
}

/** One record for each plant. */
function plantsOf(units: readonly UnitRecord[]): UnitRecord[] {
  return [
    ...new Map(units.map((record) => [record.plantCode ?? record.unitCode, record])).values(),
  ];
}

const areaOf = ({ area }: UnitRecord): AreaRecord | undefined =>
  area === null ? undefined : areaByEic(area);

/** The local day that holds the newest interval, and the days before it. */
function newestDays(newestEnd: number, zone: string): Span {
  const newestDay = bucketStart(newestEnd - 1, 'day', zone);
  // Noon of the first day, so that a clock change in between doesn't move it to another date.
  const first = newestDay - (DEFAULT_DAYS - 1) * DAY + DAY / 2;
  return { from: bucketStart(first, 'day', zone), to: newestEnd };
}

/** Whether the interval after the newest published one should be there by now. */
function isOverdue(last: Span, now: number): boolean {
  const due = dueAt(DATASET, 'output', last.to, (last.to - last.from) / 60, 'UTC');
  return due !== null && due < now;
}

/** One unit's series over the window. All timelines share their intervals. */
interface UnitOutput extends NamedUnit {
  /** As published, NaN where blank. */
  drawn: Timeline;
  /** Start of the newest interval with a value of either kind in the files read. */
  newest: number | null;
  output: Timeline;
  /**
   * Output with 0 where only consumption is published. The files leave output blank for a unit that draws power, and never
   * leave out both, so such an interval is reported: the unit produced nothing.
   */
  produced: Timeline;
  /** Its registry records in the window. */
  registered: UnitRecord[];
}

function readUnit(
  read: ReadSlice,
  unit: NamedUnit,
  span: Span,
  { files, index }: { files: readonly FileKey[]; index: UnitIndex },
): UnitOutput {
  const query = { ...SERIES, items: [unit.code] };
  const { newest, series } = read((db) => ({
    // A unit can be filed under its zone and its control area, or change areas (R11), so it is read by code alone.
    series: readSeries(db, { ...query, span }),
    newest: Math.max(...[...newestInterval(db, query, files).values()].map(({ from }) => from)),
  }));
  const grid = toTimeline(series, span);
  const valuesOf = (column: string) => {
    const own = series.filter((each) => each.column === column);
    return { ...grid, value: onGrid(toTimeline(own, span), grid) };
  };
  const output = valuesOf('output');
  const drawn = valuesOf('consumption');
  return {
    ...unit,
    drawn,
    output,
    newest: Number.isFinite(newest) ? newest : null,
    produced: orZero(output, drawn),
    registered: index.inService(unit.code, span),
  };
}

/** `t` with 0 where only the other series has a value. */
function orZero(t: Timeline, other: Timeline): Timeline {
  const value = t.value.map((own, i) =>
    Number.isNaN(own) && !Number.isNaN(other.value[i] ?? Number.NaN) ? 0 : own,
  );
  return { ...t, value };
}

const hasOutput = ({ produced }: UnitOutput): boolean =>
  produced.value.some((value) => !Number.isNaN(value));

/**
 * Leaves out units that weren't in service in the window and have no output in it, such as the closed ones of a plant that
 * was asked for by name. When that would leave nothing, they stay, and coverage says that they report nothing.
 */
function withoutRetired(found: readonly UnitOutput[]): {
  left: UnitOutput[];
  units: UnitOutput[];
} {
  const isActive = (unit: UnitOutput) =>
    hasOutput(unit) || (unit.registered.length > 0 && !isPlantOnly(unit.record));
  const units = found.filter(isActive);
  if (units.length === 0) return { left: [], units: [...found] };
  return { units, left: found.filter((unit) => !isActive(unit)) };
}

function coverageOfUnit(
  unit: UnitOutput,
  { now, pending }: { now: number; pending: boolean },
): CoverageEntry {
  const entry = coverageOf(unit.produced, {
    area: unit.area,
    column: 'output',
    dataset: DATASET,
    newest: unit.newest,
    now,
    pending,
  });
  const reportsNothing =
    !pending && !hasOutput(unit) && (unit.registered.length === 0 || isPlantOnly(unit.record));
  return {
    ...entry,
    area: unit.code,
    ...(reportsNothing && { outcome: 'not_reported', expected: 0, gaps: [] }),
  };
}

function unitNotes(units: readonly UnitOutput[], left: readonly UnitOutput[]): string[] {
  const listed = (some: readonly UnitOutput[]) =>
    some.map(({ code, name }) => `${name} (${code})`).join(', ');
  const silent = units.filter((unit) => !hasOutput(unit));
  const plants = silent.filter(({ record }) => isPlantOnly(record));
  const closed = silent.filter(
    ({ record, registered }) => !isPlantOnly(record) && registered.length === 0,
  );
  const unrated = units.filter((unit) => hasOutput(unit) && ratedPeriods(unit).length === 0);
  return [
    left.length > 0 &&
      `Left out, because the registry has them as not in service or without units in this window, and no output is published: ${listed(left)}.`,
    plants.length > 0 &&
      `Registered as a plant without units, while output is published by unit only: ${listed(plants)}.`,
    closed.length > 0 &&
      `Not in service in this window according to the registry, and without published output: ${listed(closed)}.`,
    unrated.length > 0 &&
      `The registry has no usable capacity in this window for ${listed(unrated)}, so there is no share_of_registered.`,
  ].filter((note) => note !== false);
}

/** Registered capacity over the window, with neighbouring periods of the same value as one. */
function ratedPeriods({ registered }: UnitOutput): { mw: number; span: Span }[] {
  const periods: { mw: number; span: Span }[] = [];
  for (const { unitMw, validFrom, validTo } of registered) {
    if (unitMw === null) continue;
    const last = periods.at(-1);
    const to = validTo ?? Number.POSITIVE_INFINITY;
    if (last?.mw === unitMw) last.span.to = Math.max(last.span.to, to);
    else periods.push({ mw: unitMw, span: { from: validFrom, to } });
  }
  return periods;
}

function summaryOf(unit: UnitOutput): Summary | undefined {
  const { area, code, drawn, name, produced, record } = unit;
  const stats = statsOf(produced);
  if (!stats) return;
  const rated = ratedPeriods(unit);
  const share = shareOfRated(produced, rated);
  const charged = statsOf(drawn);
  const consumptionMwh = charged ? roundPower(charged.mean * charged.hours) : 0;
  return {
    unit: name,
    code,
    plant: record.plantName ?? name,
    fuel: record.fuel ?? 'unknown',
    area: area.code,
    output_mwh: roundPower(stats.mean * stats.hours),
    mean_mw: roundPower(stats.mean),
    peak: point(stats.max, area.timeZone),
    hours_at_zero: hoursAtZero(produced),
    registered: rated.map(({ mw, span: { from, to } }) => ({
      mw,
      from: utcDate(from),
      to: Number.isFinite(to) ? utcDate(to) : null,
    })),
    ...(share !== undefined && { share_of_registered: share }),
    ...(consumptionMwh > 0 && { consumption_mwh: consumptionMwh }),
  };
}

function hoursAtZero({ minutes, value }: Timeline): number {
  let total = 0;
  for (const [i, mw] of value.entries()) if (mw === 0) total += minutes[i] ?? 0;
  return total / 60;
}

/** Energy over capacity times hours, both over the reported intervals for which a capacity is registered. */
function shareOfRated(
  { minutes, start, value }: Timeline,
  rated: readonly { mw: number; span: Span }[],
): number | undefined {
  let energy = 0;
  let possible = 0;
  for (const [i, mw] of value.entries()) {
    if (Number.isNaN(mw)) continue;
    const at = start[i] ?? 0;
    const capacity = rated.findLast(({ span }) => span.from <= at && at < span.to)?.mw;
    if (capacity === undefined) continue;
    const hours = (minutes[i] ?? 0) / 60;
    energy += mw * hours;
    possible += capacity * hours;
  }
  return possible > 0 ? roundShare(energy / possible) : undefined;
}

function rowsOf(unit: UnitOutput, to: Resolution): RowSource<Row> {
  const { area, code, drawn, name, output, produced } = unit;
  const rowAt = (start: number, values: Omit<Row, 'code' | 'start' | 'unit'>): Row => ({
    unit: name,
    code,
    start: formatLocal(start, area.timeZone),
    ...values,
  });
  if (to === 'native') {
    const { start } = output;
    return {
      start,
      has: (i) => !Number.isNaN(produced.value[i]),
      row: (i) =>
        rowAt(
          start[i] ?? 0,
          reported({
            duration_minutes: output.minutes[i],
            output_mw: output.value[i],
            consumption_mw: drawn.value[i],
          }),
        ),
    };
  }
  const buckets = aggregate(produced, to, area.timeZone);
  const { absent, mean, start } = buckets;
  const mwh = isLongerThanHour(to) ? energyOfBuckets(buckets) : undefined;
  const consumption = aggregate(orZero(drawn, output), to, area.timeZone).mean;
  return {
    start,
    has: (i) => !Number.isNaN(mean[i]),
    row: (i) =>
      rowAt(
        start[i] ?? 0,
        reported({
          output_mw: roundPower(mean[i] ?? Number.NaN),
          consumption_mw: roundPower(consumption[i] ?? Number.NaN) || undefined,
          output_mwh: roundPower(mwh?.[i] ?? Number.NaN),
          unreported_intervals: absent[i] || undefined,
        }),
      ),
  };
}
