/**
 * @fileoverview eurogrid_search_outages: outages of power plants, borders and offshore grid links, now or over a window.
 * @module mcp-server/tools/definitions/search-outages
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { COAL_AND_GAS } from '@/data/fuels.js';
import { countLimit } from '@/mcp-server/tools/count-limit.js';
import { buildEnvelope, loadingNotice, notify } from '@/mcp-server/tools/envelope.js';
import {
  AREA_ERRORS,
  FUEL_ERRORS,
  LOAD_ERRORS,
  STAGING_ERRORS,
  WINDOW_ERRORS,
} from '@/mcp-server/tools/errors.js';
import {
  AREAS_ALIASES,
  areasInput,
  choiceInput,
  flagInput,
  listInput,
  numberInput,
  offsetInput,
  optionalChoiceInput,
  resolveAreaInput,
  resolveFuelInput,
  textInput,
  WINDOW_ALIASES,
  windowInputs,
  wordInput,
} from '@/mcp-server/tools/inputs.js';
import {
  envelopeFields,
  fuelTotalSchema,
  noticeFields,
  noticeTrailer,
  pagedFields,
  seriesEnvelopeFields,
  stagedFields,
  unitLossSchema,
} from '@/mcp-server/tools/output-schemas.js';
import { pageNotice, pageOf, type RowSource, reported } from '@/mcp-server/tools/page.js';
import { formatAnswer } from '@/mcp-server/tools/render.js';
import { checkStaging, stageWindow } from '@/mcp-server/tools/staging.js';
import {
  isUnsettled,
  type SentWindow,
  spanOver,
  windowBounds,
} from '@/mcp-server/tools/windows.js';
import { getServices } from '@/services/app-services.js';
import { areaByEic } from '@/services/areas/resolve.js';
import { withFiles } from '@/services/cache/serve-call.js';
import { type EndFinder, endFinder } from '@/services/outages/ends.js';
import {
  type Filter,
  filtersOf,
  keptWithout,
  type OutageFilters,
} from '@/services/outages/filters.js';
import { isLive, type Match, ORDERS, unavailableMw } from '@/services/outages/match.js';
import { lowestMw } from '@/services/outages/merge.js';
import { absentNotes, outcomeOf } from '@/services/outages/months.js';
import { findOutages } from '@/services/outages/search.js';
import { outageTotalsInSlices, withMemory } from '@/services/outages/totals.js';
import { roundPower } from '@/services/rounding.js';
import { chunksOf, eachSlice } from '@/services/series/slices.js';
import { isNow, monthsOf, parseWindow } from '@/services/time/window.js';
import { formatLocal } from '@/services/time/zones.js';
import type {
  AreaResolution,
  DatasetId,
  Eic,
  FileKey,
  NoticeVersion,
  Segment,
  Span,
  StoredNotice,
} from '@/services/types.js';
import { closestPlants, nameOf } from '@/services/units/match.js';
import type { UnitIndex } from '@/services/units/registry.js';

const MAX_DAYS = 92;
const LIMIT = countLimit({ default: 25, cap: 1000 });
const LIMIT_WITH_VERSIONS = 100;
const LARGEST_UNITS = 25;
const UNITS_LIMIT = countLimit({
  default: LARGEST_UNITS,
  cap: 5000,
  name: 'units_limit',
  noun: 'units',
  describe: (past) =>
    `Units to list in totals.largest_units. Default ${LARGEST_UNITS}; ${past}. 0 returns totals without largest_units. Generation only; no effect on transmission or offshore_grid.`,
});
/** Rows written out in one go. */
const ROWS_PER_SLICE = 250;

const KINDS = ['generation', 'transmission', 'offshore_grid'] as const;
type Kind = (typeof KINDS)[number];

const DATASETS_OF: Readonly<Record<Kind, readonly [DatasetId, ...DatasetId[]]>> = {
  generation: ['generation_outages'],
  transmission: ['transmission_outages', 'transmission_asset_outages'],
  offshore_grid: ['offshore_grid_outages'],
};

/** The filters that not every kind of outage has data for, with the kinds that do. */
const KINDS_WITH: ReadonlyMap<
  'counterpart' | 'fuels' | 'min_unavailable_mw' | 'type',
  readonly Kind[]
> = new Map([
  ['counterpart', ['transmission']],
  ['fuels', ['generation']],
  ['min_unavailable_mw', ['generation']],
  ['type', ['generation', 'transmission']],
]);

const segmentSchema = z
  .object({
    start: z.string().describe('Start, local time.'),
    end: z.string().describe('End.'),
    mw: z.number().nullable().describe('Capacity left in this step; null when not published.'),
  })
  .describe('One step.');

const versionSchema = z
  .object({
    version: z.number().int().describe('Version number.'),
    published: z.string().describe('When it was published.'),
    status: z.string().describe('active, cancelled or withdrawn.'),
    type: z.string().optional().describe('planned or forced.'),
    start: z.string().describe('Start of the outage, as this version had it.'),
    expected_end: z.string().describe('End of the outage, as this version had it.'),
    lowest_mw: z.number().nullable().describe('Lowest capacity left in any of its steps.'),
    segment_count: z.number().int().describe('Steps.'),
    reason: z
      .string()
      .optional()
      .describe("Operator's reason, where it differs from the version before; empty if removed."),
    comment: z
      .string()
      .optional()
      .describe("Operator's comment, where it differs from the version before; empty if removed."),
    unchanged_repeats: z.number().int().describe('Later versions that changed nothing.'),
  })
  .describe('One version.');

const rowSchema = z
  .object({
    notice_id: z.string().describe('Id of the notice.'),
    also_filed_as: z
      .array(z.string())
      .optional()
      .describe('Ids of copies of this outage, filed for the control area around the zone.'),
    version: z.number().int().describe('Version shown.'),
    published: z.string().optional().describe('When this version was published.'),
    status: z.string().describe('active, cancelled or withdrawn.'),
    superseded: z
      .literal(true)
      .optional()
      .describe('A newer version no longer covers the window: this outage was moved or shortened.'),
    asset: z
      .string()
      .optional()
      .describe('Name of the plant, unit, line or cable, as filed. Absent when none is named.'),
    asset_code: z.string().optional().describe('Its EIC code.'),
    asset_type: z
      .string()
      .optional()
      .describe('As filed: GENERATION is a unit, PRODUCTION a whole plant.'),
    fuel: z.string().optional().describe('Fuel of the plant.'),
    area: z.string().describe('Area code. For transmission, where the power comes from.'),
    counterpart: z.string().optional().describe('Transmission: where the power goes to.'),
    type: z.string().optional().describe('planned or forced.'),
    start: z.string().describe('Start of the whole outage, local time.'),
    expected_end: z.string().describe('Expected end of the whole outage.'),
    available_mw: z
      .number()
      .optional()
      .describe(
        'Capacity left at the first greatest generation loss, otherwise the lowest published value in the window.',
      ),
    installed_mw: z
      .number()
      .optional()
      .describe(
        'Registered capacity at the first greatest generation loss, or at the first step if loss is zero or unknown. Absent when unknown.',
      ),
    unavailable_mw: z.number().optional().describe('Installed minus available capacity.'),
    unavailable_mwh: z
      .number()
      .optional()
      .describe('Energy lost to this notice alone, inside the window. For sums use totals.'),
    remaining_transfer_mw: z
      .number()
      .optional()
      .describe(
        'Transmission: what the whole border can still carry in this direction, lowest in the window. Not the capacity lost.',
      ),
    wind_fed_in_mw: z
      .number()
      .optional()
      .describe('Offshore grid: wind power still fed in, lowest in the window.'),
    installed_wind_mw: z
      .number()
      .optional()
      .describe('Offshore grid: wind capacity behind the connection.'),
    segment_count: z
      .number()
      .int()
      .describe('Steps of capacity over the UTC months that the window touches.'),
    segments: z
      .array(segmentSchema)
      .optional()
      .describe(
        'Steps overlapping the window, uncut at its edges (for one moment, the step in force and those after it). One that runs past the loaded UTC months is cut there.',
      ),
    reason: z.string().optional().describe("Operator's reason, unchanged."),
    comment: z.string().optional().describe("Operator's comment, unchanged."),
    versions: z
      .array(versionSchema)
      .optional()
      .describe('Versions that changed something, oldest first. Absent when none did.'),
  })
  .describe('One notice.');
type Row = z.infer<typeof rowSchema>;

export const searchOutages = tool('eurogrid_search_outages', {
  title: 'eurogrid_search_outages',
  description:
    "Find planned and forced outages of power plants, interconnectors and offshore grid links: how much capacity is unavailable, why, and the expected end. Defaults to what is out right now. For plants it also totals the capacity out by fuel and unit, counting overlapping notices once, and over a window the energy lost, also by day. Filter by area, fuel, asset name, or words in the operator's reason and comment. Operators file changes from 100 MW as a rule, so smaller ones can be missing. For what a plant actually produced use eurogrid_get_unit_generation.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    kind: choiceInput(
      KINDS,
      'generation',
      'generation is power plants. transmission is cross-border capacity. offshore_grid is wind farm connections.',
      {
        'cross-border': 'transmission',
        interconnectors: 'transmission',
        offshore: 'offshore_grid',
        plants: 'generation',
        'power plants': 'generation',
      },
    ),
    areas: areasInput(
      'Omit for every area. For transmission, a border matches when either end is listed.',
    ),
    counterpart: textInput(
      'Transmission only: the other side of the border, read in both directions.',
    ),
    ...windowInputs({
      clock: "the area's own time",
      defaultWindow:
        'what is out right now, or pass one timestamp as both for another moment, past or future',
      maxDays: MAX_DAYS,
      openEnd: 'runs to now, or covers the day or month named if that is later',
    }),
    type: optionalChoiceInput(
      ['planned', 'forced'],
      'Default: both. Not published for offshore_grid.',
    ),
    fuels: listInput(
      `Generation only: fuels or groups, such as "nuclear", "coal", "hydro". ${COAL_AND_GAS} Default: all.`,
    ),
    asset: wordInput(
      'Flamanville',
      'Part of an asset\'s name, or its EIC code: "Flamanville", or with kind "transmission" a line or cable such as "nordlink". A plant\'s name also finds its units, and where no plant has the name, a place finds the plants there: "Temelín".',
    ),
    text: wordInput(
      'maintenance',
      'Words that must all appear in the operator\'s reason or comment; the start of a word is enough, and accents are ignored. Operators use their own wording: French nuclear notices say "environmental issues", not "river temperature".',
    ),
    min_unavailable_mw: numberInput(
      'Only notices with at least this much capacity unavailable. Generation only.',
    ),
    include_inactive: flagInput(
      'Also return cancelled and withdrawn notices. They never count in totals.',
    ),
    include_segments: flagInput(
      'Return each capacity step overlapping the window (for one moment, the step in force and those after it), not only the lowest value.',
    ),
    include_versions: flagInput(
      `Return each notice's earlier versions that changed something, and notices whose current version lies outside the window. A notice can have hundreds of versions, so pair with a small limit; lowers the cap to ${LIMIT_WITH_VERSIONS} rows.`,
    ),
    sort: choiceInput(
      ['largest', 'start', 'end', 'published'],
      'largest',
      'largest puts the greatest loss first: most unavailable capacity, or the lowest remaining transfer capacity. start and published are newest first, end soonest first.',
    ),
    limit: LIMIT.schema,
    offset: offsetInput,
    units_limit: UNITS_LIMIT.schema,
    stage: flagInput(
      "Also put every matching notice in a table for SQL with eurogrid_dataframe_query, one row each; start_utc and end_utc are the outage's start and expected end. segments is included only with include_segments and keeps all steps across the loaded UTC months; versions never.",
    ),
  }),
  inputAliases: {
    ...AREAS_ALIASES,
    ...WINDOW_ALIASES,
    fuel: 'fuels',
    plant: 'asset',
    unit: 'asset',
  },
  output: z.object({
    ...envelopeFields,
    window: seriesEnvelopeFields.window.describe(
      'The window as read. Equal timestamps are one moment. Pass both back unchanged for the next page.',
    ),
    totals: z
      .object({
        notices: z
          .number()
          .int()
          .describe('Notices in force, without cancelled, withdrawn and superseded ones.'),
        by_fuel: z
          .array(fuelTotalSchema)
          .optional()
          .describe('Generation: one entry per fuel, the greatest loss first.'),
        by_day: z
          .array(
            z
              .object({
                date: z.string().describe("Date in the area's own time."),
                unavailable_mwh: z.number().describe('Energy lost on it.'),
              })
              .describe('One day.'),
          )
          .optional()
          .describe(
            'Generation, over more than one day: energy lost on each, in order and 0 where none was, adding up to by_fuel. Only when outcome is complete and some loss is known.',
          ),
        largest_units: z
          .array(unitLossSchema)
          .optional()
          .describe(
            'Generation: the units that lost most, by energy, or by capacity for one moment, up to units_limit. A plant with a notice of its own is one entry with its units.',
          ),
      })
      .describe('Over every matching notice, not only this page.'),
    ...pagedFields(rowSchema, 'One row per notice, in the order of sort.'),
    ...stagedFields,
  }),
  enrichment: noticeFields,
  enrichmentTrailer: noticeTrailer,
  errors: [
    ...AREA_ERRORS,
    ...FUEL_ERRORS,
    {
      reason: 'filter_not_supported',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A filter was given that this kind of outage does not publish.',
      recovery: 'Drop the filters named in the message, or call again with a kind that has them.',
    },
    ...WINDOW_ERRORS,
    ...LOAD_ERRORS,
    ...STAGING_ERRORS,
  ],

  async handler(input, ctx) {
    checkStaging(input.stage);
    const { kind } = input;
    const refused = refusedFilters(kind, input);
    if (refused.length > 0) {
      const others = KINDS.filter((other) => refusedFilters(other, input).length === 0);
      const instead = others.map((other) => `"${other}"`).join(' or ');
      throw ctx.fail(
        'filter_not_supported',
        `Outages of kind "${kind}" can't be filtered by ${refused.join(' or ')}.`,
        {
          recovery: {
            hint: `Drop ${refused.join(' and ')}${instead && `, or call again with kind ${instead}`}.`,
          },
        },
      );
    }
    const { limit, notice: lowered } = LIMIT.apply(
      input.limit,
      input.include_versions ? LIMIT_WITH_VERSIONS : undefined,
    );
    const { limit: unitsLimit, notice: unitsLowered } =
      kind === 'generation' ? UNITS_LIMIT.apply(input.units_limit) : { limit: input.units_limit };
    const fuels = resolveFuelInput(input.fuels);
    const now = Math.floor(getServices().now() / 60) * 60;
    const datasets = DATASETS_OF[kind];
    const scope = scopeOf(input, datasets[0], now);
    const { span, windowIn, zones } = scope;
    const files = datasets.flatMap((dataset) =>
      monthsOf(asRead(span)).map((period): FileKey => ({ dataset, period })),
    );
    const registry: FileKey[] = kind === 'generation' ? [{ dataset: 'units', period: 'all' }] : [];

    const found = await withFiles(ctx, [...files, ...registry], async (ensured, read) => {
      const units = kind === 'generation' ? withMemory(getServices().units()) : undefined;
      const { matches: here, versionsOf } = await findOutages(read, ctx.signal, {
        datasets,
        units,
        windowIn,
        endOf: scope.endOf,
        inactive: input.include_inactive,
        moved: input.include_versions,
        span: asRead(span),
      });
      const filters = filtersOf(input, fuels, units);
      const matches = here
        .filter((match) => filters.every(({ test }) => test(match)))
        .sort(ORDERS[input.sort]);
      const page = pageOf(matches, input.offset, limit);
      const versions = input.include_versions ? versionsOf(page.rows) : undefined;
      const live = new Map<StoredNotice, Span>(
        matches.flatMap(({ notice, window }) => (isLive(notice) ? [[notice, window]] : [])),
      );
      const totals =
        units &&
        (await outageTotalsInSlices(
          [...live.keys()],
          units,
          (notice) => live.get(notice) ?? span,
          ctx.signal,
        ));
      const rows = await eachSlice(
        chunksOf(
          page.rows.map((match) => [match]),
          ROWS_PER_SLICE,
        ),
        ctx.signal,
        (chunk) =>
          chunk.map((match) =>
            rowOf(match, input, {
              narrowSegments: true,
              versions: versions?.get(match.notice.instance),
            }),
          ),
      );
      return {
        ensured,
        matches,
        totals,
        areas: page.rows.flatMap(({ notice: { area, partner } }) => [area, partner ?? []].flat()),
        isKnown: here.length > 0 || scope.files(datasets),
        live: live.size,
        nothing:
          matches.length === 0 ? nothingFound(input, here, filters, scope, units) : undefined,
        page: { ...page, rows: rows.flat() },
        unrated: input.min_unavailable_mw === undefined ? 0 : unratedAmong(here, filters),
      };
    });

    const { ensured, matches, page, totals } = found;
    const window = windowBounds(input, new Map(zones.map((zone) => [zone, windowIn(zone)])));
    // Until every file is there, what is absent from the answer may still come.
    const isLoaded = !isUnsettled(ensured);
    const isSplit =
      totals !== undefined &&
      [input.type, input.asset, input.text, input.min_unavailable_mw].some(
        (filter) => filter !== undefined,
      );
    const unrated = totals?.units.filter((unit) => unit.unavailable_mw === undefined).length ?? 0;
    const envelope = {
      ...buildEnvelope({
        use: 'outage',
        ensured: [ensured],
        outcome: outcomeOf(files, ensured.absent, now),
        resolution: scope.resolutionFor(found.areas),
        notes: [
          ...absentNotes(ensured.absent, now),
          isLoaded &&
            !found.isKnown &&
            "This server knows of no notice of this kind from these areas. Some areas file none, so an empty answer doesn't show that nothing was out.",
          isLoaded &&
            unrated > 0 &&
            `The loss of ${unrated} of the units in totals isn't known: the registry has no usable capacity for ${unrated === 1 ? 'it, or its notice' : 'them, or their notices'} ${unrated === 1 ? "doesn't" : "don't"} say how much is left. ${unrated === 1 ? 'It counts' : 'They count'} in units, but not in the MW or MWh.`,
          isLoaded &&
            totals?.units.some(
              (unit) => unit.installed_mw === undefined && unit.unavailable_mw !== undefined,
            ) === true &&
            'Registered capacity is unknown at peak loss for at least one entry. Totals include known unit losses.',
          isLoaded &&
            found.unrated > 0 &&
            `min_unavailable_mw leaves out ${found.unrated} ${found.unrated === 1 ? 'notice' : 'notices'} whose loss isn't known: the registry has no usable capacity for the unit, or the notice doesn't say how much is left.`,
          found.live > 0 &&
            isSplit &&
            'The totals cover the matching notices only. While a unit is also out for another reason, its loss still counts in full here.',
          matches.some(
            ({ lowest, notice }) => notice.dataset === 'transmission_outages' && lowest !== null,
          ) &&
            'Each row with remaining_transfer_mw is one direction of a border: it is what can still flow from area to counterpart.',
        ].filter((note) => note !== false),
      }),
      window,
    };
    const { notice: unstaged, ...staged } = await stageWindow(ctx, {
      tool: 'eurogrid_search_outages',
      input,
      envelope,
      sources: input.stage ? [stagedRows(matches, input)] : [],
      columns: {
        notice_id: 'VARCHAR',
        also_filed_as: 'VARCHAR',
        version: 'INTEGER',
        published: 'VARCHAR',
        status: 'VARCHAR',
        superseded: 'BOOLEAN',
        asset: 'VARCHAR',
        asset_code: 'VARCHAR',
        asset_type: 'VARCHAR',
        fuel: 'VARCHAR',
        area: 'VARCHAR',
        counterpart: 'VARCHAR',
        type: 'VARCHAR',
        expected_end: 'VARCHAR',
        available_mw: 'DOUBLE',
        installed_mw: 'DOUBLE',
        unavailable_mw: 'DOUBLE',
        unavailable_mwh: 'DOUBLE',
        remaining_transfer_mw: 'DOUBLE',
        wind_fed_in_mw: 'DOUBLE',
        installed_wind_mw: 'DOUBLE',
        segment_count: 'INTEGER',
        ...(input.include_segments && { segments: 'VARCHAR' as const }),
        reason: 'VARCHAR',
        comment: 'VARCHAR',
      },
    });
    const segmentsNotice =
      input.include_segments &&
      page.rows.some((row) => row.segments !== undefined && row.segments.length < row.segment_count)
        ? 'segments leaves out steps outside the window. Pass a wider window for the rest.'
        : undefined;
    const unitsNotice =
      totals && unitsLimit > 0 && totals.units.length > unitsLimit
        ? `largest_units lists ${unitsLimit} of ${totals.units.length} units. For more, pass units_limit.`
        : undefined;
    notify(
      ctx,
      loadingNotice(envelope),
      lowered,
      unitsLowered,
      (isLoaded ? found.nothing : undefined) ?? pageNotice(page, input.offset, window),
      unitsNotice,
      segmentsNotice,
      unstaged,
    );
    return {
      ...envelope,
      totals: {
        notices: found.live,
        ...(totals && {
          by_fuel: totals.byFuel,
          // A day whose file isn't there would read 0.
          ...(envelope.outcome === 'complete' &&
            totals.byDay.length > 1 && { by_day: totals.byDay }),
          largest_units: totals.units.slice(0, unitsLimit),
        }),
      },
      ...page,
      ...staged,
    };
  },
  format: (result) => formatAnswer(result, { records: ['rows'] }),
});

interface Input extends SentWindow, OutageFilters {
  areas?: string[] | undefined;
  counterpart?: string | undefined;
  fuels?: string[] | undefined;
  include_segments: boolean;
  kind: Kind;
}

/** The filters sent that a kind of outage has no data for. */
function refusedFilters(kind: Kind, input: Input): string[] {
  return [...KINDS_WITH].flatMap(([name, kinds]) =>
    input[name] === undefined || kinds.includes(kind) ? [] : name,
  );
}

/** Which notices the areas and the window of a call take in. */
interface Scope {
  /** The end whose clock a notice is shown in. */
  endOf: EndFinder;
  /** Whether any of the areas is known to file these datasets. That none is doesn't mean that they never do. */
  files(datasets: readonly DatasetId[]): boolean;
  /** For the envelope: the areas named, or else those of the notices returned. */
  resolutionFor(returned: readonly Eic[]): AreaResolution;
  span: Span;
  windowIn(zone: string): Span;
  zones: readonly string[];
}

function scopeOf(input: Input, dataset: DatasetId, now: number): Scope {
  const { areas, counterpart } = input;
  const windows = new Map<string, Span>();
  const windowIn = (zone: string) => {
    const known = windows.get(zone) ?? readWindow(input, zone, now);
    windows.set(zone, known);
    return known;
  };
  const resolve = (names: string[] | undefined, window?: Span) =>
    resolveAreaInput(names, { use: 'outage', dataset, ...(window && { window }) });
  const zonesOf = ({ areas: found }: AreaResolution) => found.map(({ record }) => record.timeZone);
  const zones = [
    ...new Set([
      ...(areas || !counterpart ? zonesOf(resolve(areas)) : []),
      ...(counterpart ? zonesOf(resolve([counterpart])) : []),
    ]),
  ];
  const span = spanOver(zones.map(windowIn));

  const window = asRead(span);
  const named = areas && resolve(areas, window);
  const across = counterpart === undefined ? undefined : resolve([counterpart], window);
  const eicsOf = ({ areas: found }: AreaResolution) =>
    new Set(found.map(({ record }) => record.eic));

  return {
    span,
    windowIn,
    zones,
    endOf: endFinder(named && eicsOf(named), across && eicsOf(across)),
    files: (datasets) =>
      !named ||
      named.areas.some(({ record }) => datasets.some((each) => record.reports.includes(each))),
    resolutionFor(returned) {
      const records = [...new Set(returned)].flatMap((eic) => areaByEic(eic) ?? []);
      const shown = named ?? {
        areas: records.map((record) => ({ input: null, record })),
        notes: across ? [] : ['Every area was searched. areas lists those of the rows returned.'],
        unresolved: [],
      };
      return {
        areas: [...shown.areas, ...(across?.areas ?? [])],
        notes: [...shown.notes, ...(across?.notes ?? [])],
        unresolved: [...shown.unresolved, ...(across?.unresolved ?? [])],
      };
    },
  };
}

/** What was asked for in one area's clock. Without bounds, and for two equal timestamps, it is one moment: `from` equals `to`. */
function readWindow({ from, to }: SentWindow, zone: string, now: number): Span {
  const opts = { zone, now, maxDays: MAX_DAYS, newestEnd: null };
  const thisMoment = { from: now, to: now };
  if (from !== undefined && to !== undefined) {
    if (isNow(from) && isNow(to)) return thisMoment;
    if (from === to) {
      const at = /\d:\d/.test(from) ? parseWindow({ to }, opts)?.to : undefined;
      if (at !== undefined) return { from: at, to: at };
    }
  }
  return parseWindow({ from, to }, opts) ?? thisMoment;
}

/** A moment has no length, but files and rows are looked up by what they overlap. */
function asRead({ from, to }: Span): Span {
  return { from, to: Math.max(to, from + 1) };
}

/** Matches that `min_unavailable_mw` leaves out because the capacity isn't known. */
function unratedAmong(matches: readonly Match[], filters: readonly Filter[]): number {
  return keptWithout('min_unavailable_mw', matches, filters).filter(
    (match) => unavailableMw(match) === undefined,
  ).length;
}

/** Why no notice matches, and which filter to relax. */
function nothingFound(
  { asset }: Input,
  matches: readonly Match[],
  filters: readonly Filter[],
  { span }: Scope,
  units: UnitIndex | undefined,
): string {
  const when = span.from === span.to ? 'at this moment' : 'in this window';
  const about = asset !== undefined && units && aboutUnit(asset, units, when);
  if (matches.length === 0) {
    const none = `No such outage is in force ${when} in these areas. Try another kind, more areas, or other dates.`;
    return about ? `${none} ${about}` : none;
  }
  const names = filters.map(({ name }) => name).join(' and ');
  const relaxed = filters.flatMap(({ name }) => {
    const kept = keptWithout(name, matches, filters);
    return kept.length > 0 ? [{ kept, name }] : [];
  });
  const written = relaxed.find(({ name }) => name === 'text');
  return [
    matches.length === 1
      ? `The only notice in force ${when} in these areas doesn't match ${names}.`
      : `None of the ${matches.length} notices in force ${when} in these areas matches ${names}.`,
    filters.length > 1 &&
      (relaxed.length > 0
        ? `There ${relaxed[0]?.kept.length === 1 ? 'is' : 'are'} ${relaxed.map(({ kept, name }) => `${kept.length} without ${name}`).join(', ')}.`
        : "Dropping one of these filters isn't enough."),
    // Only when no notice is for it: otherwise another filter leaves it out.
    !filters.some(({ name, test }) => name === 'asset' && matches.some(test)) && about,
    written && commonestComments(written.kept),
  ]
    .filter(Boolean)
    .join(' ');
}

/** Whether a name without a notice is a plant that is simply not out, or no known name. */
function aboutUnit(name: string, units: UnitIndex, when: string): string {
  const match = units.match(name);
  if (match.kind === 'none') {
    return `The registry has no plant or unit called "${name}" either.${closestPlants(units, name)} Lines and cables are found with kind "transmission" or "offshore_grid". To find a plant's name, call eurogrid_get_installed_capacity with by "unit" and part of the name as unit.`;
  }
  const known = match.units.slice(0, 5).map((unit) => {
    const { status } = unit;
    return `${nameOf(unit)} (${unit.unitCode}${status === null ? '' : `, ${status.toLowerCase()}`})`;
  });
  const more = match.units.length - known.length;
  return `The registry has ${known.join(', ')}${more > 0 ? ` and ${more} more` : ''}, and no notice in force ${when} in these areas is for ${match.units.length === 1 ? 'it' : 'them'}.`;
}

/** The operators' own wording, for a caller whose words weren't theirs. */
function commonestComments(matches: readonly Match[]): string {
  const counts = new Map<string, number>();
  for (const { notice } of matches) {
    if (notice.comment) counts.set(notice.comment, (counts.get(notice.comment) ?? 0) + 1);
  }
  if (counts.size === 0) return 'None of them has a comment.';
  const commonest = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 5);
  return `The commonest comments of these, in the operators' words: ${commonest.map(([comment, n]) => `"${comment}" (${n})`).join('; ')}.`;
}

function rowOf(
  match: Match,
  input: Input,
  options: { narrowSegments: boolean; versions?: readonly NoticeVersion[] | undefined },
): Row {
  const { installed, lowest, notice, window, zone } = match;
  const { narrowSegments, versions } = options;
  const left = lowest ?? undefined;
  const lost = unavailableMw(match);
  const local = (at: number) => formatLocal(at, zone);
  const codeOf = (eic: Eic) => areaByEic(eic)?.code ?? eic;
  const capacities: Record<Kind, Partial<Row>> = {
    generation: {
      available_mw: left,
      installed_mw: installed,
      unavailable_mw: lost === undefined ? undefined : roundPower(lost),
      unavailable_mwh:
        match.generation?.mwh === undefined ? undefined : roundPower(match.generation.mwh),
    },
    transmission:
      notice.dataset === 'transmission_outages'
        ? { remaining_transfer_mw: left }
        : { available_mw: left, installed_mw: installed, unavailable_mw: lost },
    offshore_grid: { wind_fed_in_mw: left, installed_wind_mw: installed },
  };
  const steps = narrowSegments ? segmentsFor(notice.segments, window) : notice.segments;
  return {
    notice_id: notice.instance,
    version: notice.version,
    status: notice.status.toLowerCase(),
    area: codeOf(notice.area),
    start: local(notice.start ?? window.from),
    expected_end: local(notice.end ?? window.to),
    segment_count: notice.segments.length,
    ...reported({
      also_filed_as: notice.alsoFiledAs.length > 0 ? notice.alsoFiledAs : undefined,
      published: notice.published === null ? undefined : local(notice.published),
      superseded: notice.current ? undefined : (true as const),
      asset: once(notice.assetNames),
      asset_code: once(notice.assetCodes),
      asset_type: once(notice.assetType),
      fuel: notice.fuel ?? undefined,
      counterpart: notice.partner ? codeOf(notice.partner) : undefined,
      type: notice.type?.toLowerCase(),
      ...capacities[input.kind],
      segments: input.include_segments
        ? steps.map(([start, end, mw]) => ({ start: local(start), end: local(end), mw }))
        : undefined,
      reason: notice.reason ?? undefined,
      comment: notice.comment ?? undefined,
      versions: versions?.map((version, i) => ({
        version: version.version,
        published: local(version.published),
        status: version.status.toLowerCase(),
        start: local(version.start),
        expected_end: local(version.end),
        lowest_mw: lowestMw(version.segments),
        segment_count: version.segments.length,
        unchanged_repeats: version.repeats,
        ...reported({
          type: version.type.toLowerCase() || undefined,
          reason: version.reason === (versions[i - 1]?.reason ?? '') ? undefined : version.reason,
          comment:
            version.comment === (versions[i - 1]?.comment ?? '') ? undefined : version.comment,
        }),
      })),
    }),
  };
}

/**
 * Steps shown on a reply row: those overlapping a range window, uncut at its edges, or for one moment the step in force and
 * those after it.
 */
function segmentsFor(segments: readonly Segment[], { from, to }: Span): readonly Segment[] {
  return from < to
    ? segments.filter(([start, end]) => start < to && end > from)
    : segments.filter(([, end]) => end > from);
}

/** Some notices list one asset twice, as `name/name`. */
function once(joined: string | null): string | undefined {
  return joined?.replace(/^(.+?)(?:\/\1)+$/, '$1');
}

function stagedRows(matches: readonly Match[], input: Input): RowSource<Row> {
  return {
    start: Float64Array.from(matches, ({ notice, window }) => notice.start ?? window.from),
    end: Float64Array.from(matches, ({ notice, window }) => notice.end ?? window.to),
    has: () => true,
    row: (i) => rowOf(matches[i] as Match, input, { narrowSegments: false }),
  };
}
