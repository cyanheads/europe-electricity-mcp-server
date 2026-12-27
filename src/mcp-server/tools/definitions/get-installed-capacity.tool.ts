/**
 * @fileoverview eurogrid_get_installed_capacity: what is built, by fuel per country and year, or unit by unit.
 * @module mcp-server/tools/definitions/get-installed-capacity
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { COAL_AND_GAS } from '@/data/fuels.js';
import { countLimit } from '@/mcp-server/tools/count-limit.js';
import { buildEnvelope, loadingNotice, notify, utcDate } from '@/mcp-server/tools/envelope.js';
import { AREA_ERRORS, FUEL_ERRORS, LOAD_ERRORS } from '@/mcp-server/tools/errors.js';
import {
  AREAS_ALIASES,
  areasInput,
  choiceInput,
  fuelRank,
  integersInput,
  listInput,
  offsetInput,
  optionalChoiceInput,
  resolveAreaInput,
  resolveFuelInput,
  wordInput,
} from '@/mcp-server/tools/inputs.js';
import {
  envelopeFields,
  noticeFields,
  noticeTrailer,
  pagedFields,
} from '@/mcp-server/tools/output-schemas.js';
import { type Page, pageNotice, pageOf, reported } from '@/mcp-server/tools/page.js';
import { formatAnswer } from '@/mcp-server/tools/render.js';
import { spanOver } from '@/mcp-server/tools/windows.js';
import { zeroNote } from '@/mcp-server/tools/zero-notes.js';
import { getServices } from '@/services/app-services.js';
import { areaByEic } from '@/services/areas/resolve.js';
import { readCapacity } from '@/services/cache/reader.js';
import { withFiles } from '@/services/cache/serve-call.js';
import { roundPower } from '@/services/rounding.js';
import { chunksOf, eachSlice } from '@/services/series/slices.js';
import type {
  AreaResolution,
  CapacityRow,
  Eic,
  Outcome,
  Span,
  UnitRecord,
} from '@/services/types.js';
import { closestPlants, isPlantOnly, nameFilter, nameOf } from '@/services/units/match.js';
import { type UnitIndex, withoutWrongMw } from '@/services/units/registry.js';

const LIMIT = countLimit({ default: 100, cap: 3500 });
const FIRST_YEAR = 2014;
/** Registry records gone through in one go. */
const RECORDS_PER_SLICE = 5000;
const STATUSES = ['commissioned', 'decommissioned', 'cancelled', 'any'] as const;

const rowSchema = z
  .object({
    area: z.string().describe('Area code: a country by fuel, a price zone by unit.'),
    fuel: z.string().describe('Fuel.'),
    year: z.number().int().optional().describe('By fuel: capacity on 1 January of this year.'),
    mw: z.number().optional().describe('By fuel: installed capacity.'),
    change_mw: z
      .number()
      .optional()
      .describe(
        'By fuel: change from the year before it in this answer. Absent for the first year and where that year has no value.',
      ),
    plant: z.string().optional().describe('Plant name.'),
    plant_code: z.string().optional().describe('EIC code of the plant.'),
    unit: z
      .string()
      .optional()
      .describe('Unit name. Absent for a plant that is registered without units.'),
    unit_code: z.string().optional().describe('EIC code of the unit.'),
    unit_mw: z.number().optional().describe('Capacity of the unit.'),
    plant_mw: z.number().optional().describe('Capacity of the whole plant.'),
    doubtful: z
      .literal(true)
      .optional()
      .describe("The published capacity can't be true, most likely kW entered as MW."),
    voltage_kv: z.number().optional().describe('Voltage of the grid connection.'),
    location: z.string().optional().describe('Location, as the operator wrote it.'),
    status: z.string().optional().describe('commissioned, decommissioned or cancelled.'),
    valid_from: z.string().optional().describe('First date (UTC) with these values.'),
    valid_to: z
      .string()
      .optional()
      .describe('Date (UTC) from which they no longer hold. Absent while they do.'),
  })
  .describe('One fuel in one year, or one unit.');
type Row = z.infer<typeof rowSchema>;

const totalSchema = z
  .object({
    area: z.string().describe('Area code.'),
    year: z.number().int().optional().describe('Year, by fuel.'),
    mw: z
      .number()
      .describe(
        'By fuel: sum of the matching rows. By unit: capacity of the matching units, each counted once with its newest data. Doubtful capacities are left out.',
      ),
    units: z.number().int().optional().describe('Units, by unit; each counts once.'),
  })
  .describe('One area.');
type Total = z.infer<typeof totalSchema>;

export const getInstalledCapacity = tool('eurogrid_get_installed_capacity', {
  title: 'eurogrid_get_installed_capacity',
  description:
    'Get installed generating capacity: by fuel per country and year, with the change between years, or by unit, listing plants and units with codes, fuel, capacity, location and status. Use by unit to find the exact name or code of a plant. The units listed are larger ones, as a rule from 100 MW, so take what a country has of a fuel by fuel.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    by: choiceInput(
      ['fuel', 'unit'],
      'fuel',
      'fuel gives national totals on 1 January. unit lists plants and their units, the largest first.',
    ),
    areas: areasInput('Omit for every area.'),
    years: integersInput(
      `Four-digit years. By fuel, figures begin in ${FIRST_YEAR}. By unit, registration at any time in those years counts, including earlier years. Default: this year, or today by unit.`,
    ).superRefine((years, ctx) => {
      const invalid = years?.filter((year) => year < 1000 || year > 9999);
      if (invalid?.length) {
        ctx.addIssue({
          code: 'custom',
          message: `Use four-digit years such as 2026. Invalid years: ${invalid.join(', ')}.`,
        });
      }
    }),
    fuels: listInput(
      `Fuels or groups to return, such as "nuclear", "wind", "coal". ${COAL_AND_GAS} Default: all.`,
    ),
    unit: wordInput(
      'Olkiluoto',
      'By unit only: part of a plant or unit name, its EIC code, or where no plant has the name, a place: "Olkiluoto", "17W100P100P03639", "Temelín".',
    ),
    status: optionalChoiceInput(STATUSES, 'By unit only. Default: commissioned.'),
    limit: LIMIT.schema,
    offset: offsetInput,
  }),
  inputAliases: { ...AREAS_ALIASES, fuel: 'fuels', plant: 'unit', year: 'years' },
  output: z.object({
    ...envelopeFields,
    totals: z
      .array(totalSchema)
      .describe('Per area, and per year by fuel, over every match, not only this page.'),
    ...pagedFields(
      rowSchema,
      'By fuel: one row per year, area and fuel. By unit: one row per unit, the largest first, and again for each change of its data in the years asked for.',
    ),
  }),
  enrichment: noticeFields,
  enrichmentTrailer: noticeTrailer,
  errors: [...AREA_ERRORS, ...FUEL_ERRORS, ...LOAD_ERRORS],

  async handler(input, ctx) {
    const { limit, notice: lowered } = LIMIT.apply(input.limit);
    const fuels = resolveFuelInput(input.fuels);
    const now = getServices().now();
    const isByUnit = input.by === 'unit' || input.unit !== undefined || input.status !== undefined;
    const thisYear = new Date(now * 1000).getUTCFullYear();
    const years = input.years?.toSorted((a, b) => a - b) ?? [thisYear];
    // By unit the default is today, not the whole year.
    const periods =
      isByUnit && input.years === undefined ? [{ from: now, to: now + 1 }] : years.map(spanOfYear);
    const window = spanOver(periods);
    const dataset = isByUnit ? 'units' : 'installed_capacity';
    const use = isByUnit ? 'unit' : 'national';
    const named = resolveAreaInput(input.areas, { dataset, use, window });
    const eics = named.areas.map(({ record }) => record.eic);

    const cut: Cut = (rows) => pageOf(rows, input.offset, limit);
    const answer = await withFiles(ctx, [{ dataset, period: 'all' }], async (ensured, read) => ({
      ensured: [ensured],
      ...(isByUnit
        ? await byUnit(ctx.signal, getServices().units(), cut, {
            areas: input.areas && new Set(eics),
            fuels,
            name: input.unit,
            periods,
            status: input.status ?? 'commissioned',
          })
        : byFuel(
            // Every year there is, to say which one an area without the year asked for has.
            read((db) => readCapacity(db, yearsUpTo(thisYear + 10), eics)),
            cut,
            { areas: eics, fuels, thisYear, years },
          )),
    }));

    const { page } = answer;
    // Until the file is there, nothing can be said about what it lacks.
    const isLoaded = answer.ensured.every(({ ready }) => ready.length > 0);
    const envelope = buildEnvelope({
      use,
      ensured: answer.ensured,
      outcome: answer.outcome,
      resolution: input.areas ? named : shownAreas(named, answer.totals),
      notes: [
        ...(isByUnit && input.by === 'fuel'
          ? ['Listed by unit, because unit and status apply to units only.']
          : []),
        ...(isLoaded ? answer.notes : []),
      ],
    });
    notify(
      ctx,
      loadingNotice(envelope),
      lowered,
      (isLoaded ? answer.nothing : undefined) ?? pageNotice(page, input.offset),
    );
    return { ...envelope, totals: answer.totals, ...page };
  },
  format: (result) => formatAnswer(result),
});

interface Answer {
  notes: string[];
  /** What to change when nothing matches. */
  nothing?: string | undefined;
  outcome: Outcome;
  page: Page<Row>;
  totals: Total[];
}

/** Takes the page asked for from rows in order. */
type Cut = <R>(rows: readonly R[]) => Page<R>;

/** National totals. Rows come by year, then by area as asked for, then by fuel. */
function byFuel(
  capacity: readonly CapacityRow[],
  cut: Cut,
  asked: {
    areas: readonly Eic[];
    fuels: readonly string[] | undefined;
    thisYear: number;
    years: readonly number[];
  },
): Answer {
  const { areas, thisYear, years } = asked;
  const byArea = Map.groupBy(capacity, ({ area }) => area);
  const rows: Row[] = [];
  const totals: Total[] = [];
  const absent = new Map<number, string[]>();
  /** Areas that list other fuels in a year, but none of those asked for. */
  const without = new Map<number, string[]>();
  /** One note for each area and year that lists fewer fuels than the year before. */
  const shorter: string[] = [];
  /** Years per area where every filed fuel is 0 while another published year has positive capacity. */
  const zeroYears = new Map<string, number[]>();
  let isShort = false;
  for (const [i, year] of years.entries()) {
    for (const eic of areas) {
      const code = codeOf(eic);
      const published = byArea.get(eic) ?? [];
      const inYear = published.filter((row) => row.year === year);
      if (inYear.length === 0) {
        const newest = Math.max(...published.map((row) => row.year));
        const instead = published.length > 0 ? `${code} (newest: ${newest})` : code;
        absent.set(year, [...(absent.get(year) ?? []), instead]);
        continue;
      }
      const before = new Map(
        published.flatMap(({ fuel, mw, year: other }) =>
          other === years[i - 1] ? [[fuel, mw]] : [],
        ),
      );
      const isAsked = ({ fuel }: CapacityRow) => asked.fuels?.includes(fuel) ?? true;
      const wanted = inYear.filter(isAsked).sort((a, b) => fuelRank(a.fuel) - fuelRank(b.fuel));
      if (
        inYear.every((row) => row.mw === 0) &&
        wanted.some((row) => row.mw === 0) &&
        hasOtherPositiveYear(published, year)
      ) {
        zeroYears.set(code, [...(zeroYears.get(code) ?? []), year]);
      }
      const gone = published
        .filter((row) => row.year === year - 1 && (row.mw ?? 0) > 0 && isAsked(row))
        .filter(({ fuel }) => !inYear.some((row) => row.fuel === fuel))
        .sort((a, b) => fuelRank(a.fuel) - fuelRank(b.fuel));
      if (gone.length > 0) isShort = true;
      if (wanted.length === 0) without.set(year, [...(without.get(year) ?? []), code]);
      else if (gone.length > 0) {
        shorter.push(
          `${code} has no figure for ${year} for ${gone.map(({ fuel }) => fuel).join(', ')}, which came to ${sumOf(gone.map(({ mw }) => mw ?? 0))} MW in ${year - 1}. The platform doesn't say whether that capacity is gone or not filed, so the total for ${year} can be too low.`,
        );
      }
      for (const { fuel, mw } of wanted) {
        const earlier = before.get(fuel) ?? null;
        rows.push({
          area: code,
          fuel,
          year,
          ...reported({
            mw: mw ?? undefined,
            change_mw: mw === null || earlier === null ? undefined : roundPower(mw - earlier),
          }),
        });
      }
      const values = wanted.flatMap(({ mw }) => mw ?? []);
      if (values.length > 0) totals.push({ area: code, year, mw: sumOf(values) });
    }
  }

  const zeroSpans = areas.flatMap((eic) => {
    const code = codeOf(eic);
    const yrs = zeroYears.get(code);
    return yrs
      ? { area: code, count: yrs.length, first: String(yrs[0]), last: String(yrs.at(-1)) }
      : [];
  });
  const notes = [
    ...[...absent].map(
      ([year, codes]) =>
        `${year > thisYear ? 'Not published yet' : 'Nothing is published'} for ${year}: ${codes.join(', ')}.`,
    ),
    ...[...without].map(
      ([year, codes]) =>
        `No ${asked.fuels?.join(' or ')} is published for ${year}, though other fuels are: ${codes.join(', ')}.`,
    ),
    ...shorter,
    ...zeroNote('installed_capacity', zeroSpans),
  ];
  return {
    notes,
    page: cut(rows),
    totals,
    outcome: capacityOutcome(years, absent, areas.length, {
      hasAny: capacity.length > 0,
      isShort,
      thisYear,
    }),
    nothing:
      rows.length > 0
        ? undefined
        : without.size > 0
          ? 'Leave out fuels to see what these areas have.'
          : `Pass other years: the data begins in ${FIRST_YEAR}, and notes gives the newest year of each area.`,
  };
}

function hasOtherPositiveYear(published: readonly CapacityRow[], year: number): boolean {
  const totals = new Map<number, number>();
  for (const row of published) {
    if (row.year === year || row.mw === null) continue;
    totals.set(row.year, (totals.get(row.year) ?? 0) + row.mw);
  }
  return [...totals.values()].some((total) => total > 0);
}

function capacityOutcome(
  years: readonly number[],
  absent: ReadonlyMap<number, string[]>,
  areas: number,
  { hasAny, isShort, thisYear }: { hasAny: boolean; isShort: boolean; thisYear: number },
): Outcome {
  if (absent.size === 0) return isShort ? 'partial' : 'complete';
  if (years.some((year) => (absent.get(year)?.length ?? 0) < areas)) return 'partial';
  if (!hasAny || years.every((year) => year < FIRST_YEAR)) return 'not_reported';
  return years.every((year) => year > thisYear) ? 'not_yet_published' : 'missing_upstream';
}

/** The filters of a list of units. */
interface UnitQuery {
  areas: ReadonlySet<Eic> | undefined;
  fuels: readonly string[] | undefined;
  name: string | undefined;
  periods: readonly Span[];
  status: (typeof STATUSES)[number];
}

/** The registry's units that were as asked for in any of the periods, the largest first. */
async function byUnit(
  signal: AbortSignal,
  index: UnitIndex,
  cut: Cut,
  query: UnitQuery,
): Promise<Answer> {
  const { areas, fuels, name, periods, status } = query;
  const isNamed = name === undefined ? undefined : nameFilter(name);
  // Finds codes and places too.
  const match = name === undefined ? undefined : index.match(name);
  const codes = new Set(
    match && match.kind !== 'none' ? match.units.map(({ unitCode }) => unitCode) : [],
  );
  const filters: { name: string; test: (record: UnitRecord) => boolean }[] = [
    ...(isNamed
      ? [
          {
            name: 'unit',
            test: (unit: UnitRecord) =>
              codes.has(unit.unitCode) || isNamed([unit.unitName, unit.plantName]),
          },
        ]
      : []),
    ...(areas
      ? [{ name: 'areas', test: ({ area }: UnitRecord) => area !== null && areas.has(area) }]
      : []),
    ...(fuels
      ? [{ name: 'fuels', test: ({ fuel }: UnitRecord) => fuels.includes(fuel ?? '') }]
      : []),
    ...(status === 'any'
      ? []
      : [{ name: 'status', test: (unit: UnitRecord) => unit.status?.toLowerCase() === status }]),
  ];
  const inPeriod = ({ validFrom, validTo }: UnitRecord) =>
    periods.some(({ from, to }) => validFrom < to && (validTo ?? Infinity) > from);

  const byCode = Map.groupBy(index.records, ({ unitCode }) => unitCode);
  const slices = await eachSlice(chunksOf(byCode.values(), RECORDS_PER_SLICE), signal, (chunk) =>
    periodsOf(chunk.filter((unit) => filters.every(({ test }) => test(unit)))).filter(inPeriod),
  );
  const [found = []] = await eachSlice([slices.flat()], signal, (units) =>
    units
      .map((unit) => ({ mw: knownMw(unit) ?? -1, name: nameOf(unit), unit }))
      .sort(
        (a, b) =>
          b.mw - a.mw || compareNames(a.name, b.name) || a.unit.validFrom - b.unit.validFrom,
      )
      .map(({ unit }) => unit),
  );
  const doubtful = new Set(found.filter(isDoubtful).map(({ unitCode }) => unitCode)).size;
  const page = cut(found);
  return {
    outcome: 'complete',
    page: { ...page, rows: page.rows.map(unitRow) },
    totals: unitTotals(found),
    notes: [
      doubtful > 0 &&
        `${doubtful} of these units ${doubtful === 1 ? 'has' : 'have'} a published capacity that can't be true, most likely kW entered as MW. ${doubtful === 1 ? 'It is marked doubtful, comes last, and is' : 'They are marked doubtful, come last, and are'} left out of totals.`,
      status === 'any' &&
        found.length > 0 &&
        'With status "any", totals also count units that are decommissioned or were never built.',
    ].filter((note) => note !== false),
    nothing:
      found.length === 0
        ? nothingByUnit(index.records, filters, inPeriod) +
          (match?.kind === 'none' && name !== undefined ? closestPlants(index, name) : '')
        : undefined,
  };
}

/** Which of the filters is in the way, by how many units each alone keeps out. */
function nothingByUnit(
  records: readonly UnitRecord[],
  filters: readonly { name: string; test: (record: UnitRecord) => boolean }[],
  inPeriod: (record: UnitRecord) => boolean,
): string {
  const tests = [...filters, { name: 'years', test: inPeriod }];
  const relaxed = tests.flatMap(({ name }) => {
    const kept = records.filter((unit) =>
      tests.every((other) => other.name === name || other.test(unit)),
    );
    const units = new Set(kept.map(({ unitCode }) => unitCode)).size;
    // Without its name, every other unit would match.
    if (units === 0 || name === 'unit') return [];
    if (name === 'years') return { units, how: 'at another time (pass years)' };
    return { units, how: name === 'status' ? 'with status "any"' : `without ${name}` };
  });
  const isNamed = filters.some(({ name }) => name === 'unit');
  return [
    'No unit matches.',
    relaxed.length > 0 &&
      `There ${relaxed[0]?.units === 1 ? 'is' : 'are'} ${relaxed.map(({ how, units }) => `${units} ${how}`).join(', ')}.`,
    isNamed &&
      'Operators register plants under their own names, sometimes abbreviated: try one word of the name, or list the units of the area.',
  ]
    .filter(Boolean)
    .join(' ');
}

/** Records that follow each other with the same data as one, since the registry starts a new one each year for many units. */
function periodsOf(records: readonly UnitRecord[]): UnitRecord[] {
  return [...Map.groupBy(records, ({ unitCode }) => unitCode).values()].flatMap((own) => {
    const periods: UnitRecord[] = [];
    for (const record of own.sort((a, b) => a.validFrom - b.validFrom)) {
      const before = periods.find((period) => continues(period, record));
      if (before) before.validTo = record.validTo;
      else periods.push({ ...record });
    }
    return periods;
  });
}

function continues(period: UnitRecord, next: UnitRecord): boolean {
  if (period.validTo !== next.validFrom) return false;
  const fields = Object.keys(next) as (keyof UnitRecord)[];
  return fields.every(
    (field) => field === 'validFrom' || field === 'validTo' || period[field] === next[field],
  );
}

const compareNames = new Intl.Collator('en', { numeric: true }).compare;

const isDoubtful = (record: UnitRecord): boolean => withoutWrongMw(record) !== record;

const knownMw = (record: UnitRecord): number | null => withoutWrongMw(record).unitMw;

function unitRow(record: UnitRecord): Row {
  const isPlant = isPlantOnly(record);
  return {
    area: record.area ? codeOf(record.area) : 'unknown',
    fuel: record.fuel ?? 'unknown',
    ...reported({
      plant: record.plantName ?? undefined,
      plant_code: record.plantCode ?? undefined,
      unit: isPlant ? undefined : (record.unitName ?? undefined),
      unit_code: isPlant ? undefined : record.unitCode,
      unit_mw: isPlant ? undefined : (record.unitMw ?? undefined),
      plant_mw: record.plantMw ?? undefined,
      doubtful: isDoubtful(record) ? (true as const) : undefined,
      voltage_kv: record.voltageKv ?? undefined,
      location: record.location ?? undefined,
      status: record.status?.toLowerCase(),
      valid_from: utcDate(record.validFrom),
      valid_to: record.validTo === null ? undefined : utcDate(record.validTo),
    }),
  };
}

/** Each unit counts once, with its newest data. The areas come by capacity. */
function unitTotals(units: readonly UnitRecord[]): Total[] {
  const newest = new Map<string, UnitRecord>();
  for (const unit of units) {
    const known = newest.get(unit.unitCode);
    if (!known || known.validFrom < unit.validFrom) newest.set(unit.unitCode, unit);
  }
  return [...Map.groupBy(newest.values(), ({ area }) => area)]
    .map(([area, own]) => ({
      area: area ? codeOf(area) : 'unknown',
      mw: sumOf(own.flatMap((unit) => knownMw(unit) ?? [])),
      units: own.length,
    }))
    .sort((a, b) => b.mw - a.mw);
}

/** Where no area was named, those that are in the answer. */
function shownAreas(every: AreaResolution, totals: readonly Total[]): AreaResolution {
  const codes = new Set(totals.map(({ area }) => area));
  const areas = every.areas.filter(({ record }) => codes.has(record.code));
  return { areas, notes: [], unresolved: [] };
}

const sumOf = (values: readonly number[]): number =>
  roundPower(values.reduce((sum, value) => sum + value, 0));

const codeOf = (eic: Eic): string => areaByEic(eic)?.code ?? eic;

const spanOfYear = (year: number): Span => ({
  from: Date.UTC(year, 0) / 1000,
  to: Date.UTC(year + 1, 0) / 1000,
});

const yearsUpTo = (last: number): number[] =>
  Array.from({ length: last - FIRST_YEAR + 1 }, (_, i) => FIRST_YEAR + i);
