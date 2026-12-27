/**
 * @fileoverview What is built: national totals by fuel and year, and the registry of plants and units.
 * @module tests/mcp-server/tools/definitions/get-installed-capacity.tool.test
 */

import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getInstalledCapacity } from '@/mcp-server/tools/definitions/get-installed-capacity.tool.js';
import { eicOf, publishedUnits } from '../../../fixtures/published/read-published.js';
import type { Seed } from '../../../helpers/seed-cache.js';
import { missingFromText } from '../../../helpers/surfaces.js';
import { useTools } from '../../../helpers/use-tools.js';
import { sec } from '../../../services/series/series-of.js';

const NORWAY = eicOf('NO');
const SPAIN = eicOf('ES');
const POLAND = eicOf('PL');
const BELGIUM = eicOf('BE');
const CZ = eicOf('CZ');
const NO2 = eicOf('NO2');
const DE = eicOf('DE_LU');

afterEach(() => {
  vi.unstubAllEnvs();
});

const inYears = (area: string, fuel: string, byYear: Record<number, number | null>) =>
  Object.entries(byYear).map(([year, mw]) => ({ area, fuel, mw, year: Number(year) }));
const unit = (unitCode: string, more: object) => ({ status: 'COMMISSIONED', unitCode, ...more });
const TEMELIN = {
  area: CZ,
  fuel: 'nuclear',
  location: 'Temelín',
  plantCode: 'P-ETEM',
  plantMw: 2210,
  plantName: 'ETEM_______',
  voltageKv: 400,
};
const SIRA = { area: NO2, fuel: 'reservoir_hydro', plantCode: 'P-SIRA', plantName: 'Sira | Kvina' };

const SEED: Seed = {
  capacity: [
    // Not in the order they are returned.
    ...inYears(NORWAY, 'wind_onshore', { 2025: 5100.4, 2026: 5150 }),
    ...inYears(NORWAY, 'reservoir_hydro', { 2024: 26_600, 2025: 26_712.3, 2026: 26_680.4 }),
    ...inYears(NORWAY, 'gas', { 2026: 640 }),
    ...inYears(NORWAY, 'solar', { 2025: 700, 2026: null }),
    ...inYears(SPAIN, 'solar', { 2025: 32_000 }),
    ...inYears(SPAIN, 'nuclear', { 2025: 7117 }),
    // Filed a week before the year begins.
    ...inYears(POLAND, 'gas', { 2027: 6000 }),
    ...inYears(POLAND, 'hard_coal', { 2027: 22_000 }),
    ...inYears(POLAND, 'lignite', { 2027: 8000 }),
    // Only one of its fuels is filed for the second year.
    ...inYears(BELGIUM, 'gas', { 2022: 6900, 2023: 7000 }),
    ...inYears(BELGIUM, 'nuclear', { 2022: 4937 }),
    ...inYears(BELGIUM, 'oil', { 2022: 200.5 }),
    ...inYears(BELGIUM, 'marine', { 2022: 0 }),
  ],
  units: [
    ...publishedUnits().map((record) => ({ ...record, fuel: 'nuclear' })),
    unit('U-ETEMG1', { ...TEMELIN, unitMw: 1085, unitName: 'ETEM_G1____' }),
    unit('U-ETEMG2', { ...TEMELIN, unitMw: 1125, unitName: 'ETEM_G2____' }),
    unit('U-SIRA', {
      ...SIRA,
      unitMw: 960,
      unitName: 'Tonstad',
      validFrom: sec('2020-01-01T00:00Z'),
      validTo: sec('2025-07-01T00:00Z'),
    }),
    unit('U-SIRA', {
      ...SIRA,
      unitMw: 980,
      unitName: 'Tonstad',
      validFrom: sec('2025-07-01T00:00Z'),
      validTo: sec('2026-01-01T00:00Z'),
    }),
    // The registry starts a new record each year, with nothing changed.
    unit('U-SIRA', {
      ...SIRA,
      unitMw: 980,
      unitName: 'Tonstad',
      validFrom: sec('2026-01-01T00:00Z'),
    }),
    unit('U-KILO', {
      ...SIRA,
      plantCode: 'P-KILO',
      plantName: 'Kilo',
      unitMw: 288_000,
      unitName: 'Kilo 1',
    }),
    // A plant that lists no units of its own.
    unit('P-ALONE', {
      ...SIRA,
      plantCode: 'P-ALONE',
      plantMw: 150,
      plantName: 'Alone',
      unitMw: 150,
      unitName: 'Alone',
    }),
    unit('U-CLOSED', {
      area: DE,
      fuel: 'lignite',
      plantCode: 'P-CLOSED',
      plantName: 'Altwerk',
      status: 'DECOMMISSIONED',
      unitMw: 300,
      unitName: 'Altwerk 1',
    }),
    unit('U-NEVER', {
      area: DE,
      fuel: 'gas',
      plantCode: 'P-NEVER',
      plantName: 'Luftwerk',
      status: 'CANCELLED',
      unitMw: 450,
      unitName: 'Luftwerk 1',
    }),
  ],
};

const tools = useTools(SEED, { now: '2026-12-24T05:00Z' });
const read = (args: Record<string, unknown> = {}) => tools.call(getInstalledCapacity, args);

it.each([{ unit: '!!!' }, { unit: '<|(' }, { years: ', ,' }, { areas: ',,' }])(
  'rejects empty filters before loading %j',
  async (args) => {
    expect((await read(args)).error?.reason).toBe('invalid_arguments');
    expect(tools.loaded).toEqual([]);
  },
);

it.each(['fuel', 'unit'])('accepts four-digit year boundaries by %s', async (by) => {
  expect((await read({ by, years: [1000, 9999] })).error).toBeUndefined();
});

it.each(['fuel', 'unit'])('rejects invalid years before loading by %s', async (by) => {
  for (const year of [24, 999, 10000, 202612, '2026,24,202612']) {
    const { error, text } = await read({ by, year });
    expect(error?.reason).toBe('invalid_arguments');
    expect(text).toContain('years');
    for (const invalid of String(year)
      .split(',')
      .filter((item) => item !== '2026')) {
      expect(text).toContain(invalid);
    }
  }
  expect(tools.loaded).toEqual([]);
});
const codesOf = ({ data }: { data: any }) =>
  data.rows.map((row: any) => row.unit_code ?? row.plant_code);

describe('capacity by fuel', () => {
  it('is this year’s for every country that has it when called without arguments', async () => {
    const answer = await read();
    expect(answer.data.rows).toEqual([
      { area: 'NO', fuel: 'gas', year: 2026, mw: 640 },
      { area: 'NO', fuel: 'reservoir_hydro', year: 2026, mw: 26_680.4 },
      { area: 'NO', fuel: 'solar', year: 2026 },
      { area: 'NO', fuel: 'wind_onshore', year: 2026, mw: 5150 },
    ]);
    expect(answer.data.totals).toEqual([{ area: 'NO', year: 2026, mw: 32_470.4 }]);
    expect(answer.data.outcome).toBe('partial');
    expect(answer.data.notes).toContainEqual(expect.stringContaining('ES (newest: 2025)'));
    expect(tools.loaded).toEqual(['installed_capacity all']);
    expect(missingFromText(answer)).toEqual([]);
  });

  it('has the change from the year before it in the answer', async () => {
    const answer = await read({ areas: ['Norway'], years: [2026, 2024], fuels: ['hydro'] });
    expect(answer.data.rows).toEqual([
      { area: 'NO', fuel: 'reservoir_hydro', year: 2024, mw: 26_600 },
      { area: 'NO', fuel: 'reservoir_hydro', year: 2026, mw: 26_680.4, change_mw: 80.4 },
    ]);
    expect(answer.data.outcome).toBe('complete');
    expect(missingFromText(answer)).toEqual([]);

    // 2025 has no gas and 2026 no figure for solar: neither is a change from or to 0.
    const { data } = await read({
      areas: ['Norway'],
      years: '2025, 2026',
      fuels: ['gas', 'solar'],
    });
    expect(data.rows).toEqual([
      { area: 'NO', fuel: 'solar', year: 2025, mw: 700 },
      { area: 'NO', fuel: 'gas', year: 2026, mw: 640 },
      { area: 'NO', fuel: 'solar', year: 2026 },
    ]);
  });

  it('comes by year, then by country as asked for', async () => {
    const { data } = await read({ areas: ['Spain', 'Norway'], year: 2025 });
    expect(data.rows.map(({ area, fuel }: any) => `${area} ${fuel}`)).toEqual([
      'ES nuclear',
      'ES solar',
      'NO reservoir_hydro',
      'NO solar',
      'NO wind_onshore',
    ]);
  });

  it.each([
    [
      'one country has no figure for the year',
      ['Norway', 'Spain'],
      [2026],
      'partial',
      'Nothing is published for 2026: ES (newest: 2025).',
    ],
    [
      'no country asked for has one',
      ['Spain'],
      [2026],
      'missing_upstream',
      'Nothing is published for 2026: ES (newest: 2025).',
    ],
    [
      'the year is to come',
      ['Norway'],
      [2027],
      'not_yet_published',
      'Not published yet for 2027: NO (newest: 2026).',
    ],
    [
      'the data begins later',
      ['Norway'],
      [2013],
      'not_reported',
      'Nothing is published for 2013: NO (newest: 2026).',
    ],
    [
      'a country has none at all',
      ['France'],
      [2026],
      'not_reported',
      'Nothing is published for 2026: FR.',
    ],
    [
      'one year lies before the data and another has none',
      ['Spain'],
      [2013, 2026],
      'missing_upstream',
      'Nothing is published for 2013: ES (newest: 2025).',
    ],
    [
      'one year has none and another is to come',
      ['Spain'],
      [2026, 2027],
      'missing_upstream',
      'Not published yet for 2027: ES (newest: 2025).',
    ],
    [
      'only the coming year is filed',
      ['Poland'],
      [2026],
      'missing_upstream',
      'Nothing is published for 2026: PL (newest: 2027).',
    ],
    [
      'the country stopped publishing between the years',
      ['Great Britain'],
      [2021, 2026],
      'not_reported',
      expect.stringMatching(/^GB \(Great Britain\) has data .* only until 2021-12-31\.$/),
    ],
  ])('says so when %s', async (_what, areas, years, outcome, note) => {
    const { data } = await read({ areas, years });
    expect(data.outcome).toBe(outcome);
    expect(data.notes).toContainEqual(note);
  });

  it('gives the fuels in the order the reference lists them, and a year sent twice once', async () => {
    const { data } = await read({ areas: ['Poland'], years: [2027, 2027] });
    expect(data.rows.map(({ fuel }: any) => fuel)).toEqual(['lignite', 'gas', 'hard_coal']);
    expect(data.totals).toEqual([{ area: 'PL', year: 2027, mw: 36_000 }]);
  });

  it('has no total where no figure is published, instead of 0', async () => {
    const { data } = await read({ areas: ['Norway'], fuels: ['solar'] });
    expect(data.rows).toEqual([{ area: 'NO', fuel: 'solar', year: 2026 }]);
    expect(data.totals).toEqual([]);
  });

  it('says in which years an area has other fuels, but none of those asked for', async () => {
    const noteOf = async (args: Record<string, unknown>) => (await read(args)).data.notes;
    const answer = await read({ areas: ['Norway'], years: [2024, 2025, 2026], fuels: ['gas'] });
    expect(answer.data.rows).toEqual([{ area: 'NO', fuel: 'gas', year: 2026, mw: 640 }]);
    expect(answer.data.outcome).toBe('complete');
    expect(answer.data.notes).toEqual([
      'No gas is published for 2024, though other fuels are: NO.',
      'No gas is published for 2025, though other fuels are: NO.',
    ]);
    expect(missingFromText(answer)).toEqual([]);

    expect(await noteOf({ areas: ['Norway', 'Spain'], years: [2025], fuels: ['coal'] })).toEqual([
      'No lignite or hard_coal is published for 2025, though other fuels are: NO, ES.',
    ]);
    // A year without any fuel is another matter, and one of the fuels asked for is enough. A row without a figure is a row.
    expect(await noteOf({ areas: ['Spain'], fuels: ['solar'] })).toEqual([
      'Nothing is published for 2026: ES (newest: 2025).',
    ]);
    expect(await noteOf({ areas: ['Norway'], years: [2025], fuels: ['gas', 'solar'] })).toEqual([]);
    expect(await noteOf({ areas: ['Norway'], fuels: ['solar'] })).toEqual([]);
    expect(await noteOf({ areas: ['Norway'], years: [2024, 2025] })).toEqual([]);
  });

  it('is partial for a year that lists fewer fuels than the one before, and names them', async () => {
    const of = async (args: Record<string, unknown>) => {
      const { data } = await read({ areas: ['Belgium'], ...args });
      return { mw: data.totals.at(-1)?.mw, notes: data.notes, outcome: data.outcome };
    };
    const note =
      "BE has no figure for 2023 for oil, nuclear, which came to 5137.5 MW in 2022. The platform doesn't say whether that capacity is gone or not filed, so the total for 2023 can be too low.";
    expect(await of({ years: [2023] })).toEqual({ mw: 7000, notes: [note], outcome: 'partial' });
    expect(await of({ years: [2022, 2023] })).toMatchObject({ notes: [note], outcome: 'partial' });
    // A fuel that wasn't asked for is not missed, and neither is one that had nothing before.
    expect(await of({ years: [2023], fuels: ['gas', 'marine'] })).toEqual({
      mw: 7000,
      notes: [],
      outcome: 'complete',
    });
    expect(await of({ years: [2022] })).toMatchObject({ notes: [], outcome: 'complete' });
    // Without any of the fuels asked for there is no total that could be too low.
    expect(await of({ years: [2023], fuels: ['nuclear'] })).toEqual({
      mw: undefined,
      notes: ['No nuclear is published for 2023, though other fuels are: BE.'],
      outcome: 'partial',
    });
  });

  it('names what to change when nothing matches', async () => {
    const none = await read({ areas: ['Norway'], fuels: ['nuclear'] });
    expect(none.data).toMatchObject({ rows: [], total_rows: 0 });
    expect(none.data.notice).toBe('Leave out fuels to see what these areas have.');
    expect((await read({ areas: ['Norway'] })).data.rows).toHaveLength(4);
    // Spain has nothing for the year, but Norway has other fuels.
    const both = await read({ areas: ['Norway', 'Spain'], fuels: ['nuclear'] });
    expect(both.data.notice).toBe('Leave out fuels to see what these areas have.');
    const early = await read({ areas: ['Norway'], years: [2012] });
    expect(early.data.notice).toContain('the data begins in 2014');
    // It is the year that is missing here, not the fuel.
    const other = await read({ areas: ['Spain'], fuels: ['solar'] });
    expect(other.data.notice).toMatch(/^Pass other years/);
    expect((await read({ areas: ['Spain'], fuels: ['solar'], years: [2025] })).data).toMatchObject({
      total_rows: 1,
    });
  });
});

describe('capacity by unit', () => {
  it('lists units as registered today, the largest first', async () => {
    const answer = await read({ by: 'unit', areas: ['Norway'] });
    const { data } = answer;
    expect(data.rows).toEqual([
      {
        area: 'NO2',
        fuel: 'reservoir_hydro',
        plant: 'Sira | Kvina',
        plant_code: 'P-SIRA',
        unit: 'Tonstad',
        unit_code: 'U-SIRA',
        unit_mw: 980,
        status: 'commissioned',
        valid_from: '2025-07-01',
      },
      {
        area: 'NO2',
        fuel: 'reservoir_hydro',
        plant: 'Alone',
        plant_code: 'P-ALONE',
        plant_mw: 150,
        status: 'commissioned',
        valid_from: '1970-01-01',
      },
      {
        area: 'NO2',
        fuel: 'reservoir_hydro',
        plant: 'Kilo',
        plant_code: 'P-KILO',
        unit: 'Kilo 1',
        unit_code: 'U-KILO',
        unit_mw: 288_000,
        doubtful: true,
        status: 'commissioned',
        valid_from: '1970-01-01',
      },
    ]);
    expect(data.totals).toEqual([{ area: 'NO2', mw: 1130, units: 3 }]);
    expect(data.notes).toContain(
      "1 of these units has a published capacity that can't be true, most likely kW entered as MW. It is marked doubtful, comes last, and is left out of totals.",
    );
    expect(tools.loaded).toEqual(['units all']);
    expect(missingFromText(answer)).toEqual([]);
  });

  it('gives each change of a unit’s data in the years asked for, and counts the unit once', async () => {
    const { data } = await read({ by: 'unit', unit: 'Tonstad', years: [2025, 2026] });
    expect(
      data.rows.map(({ unit_mw, valid_from, valid_to }: any) => [unit_mw, valid_from, valid_to]),
    ).toEqual([
      [980, '2025-07-01', undefined],
      [960, '2020-01-01', '2025-07-01'],
    ]);
    expect(data.totals).toEqual([{ area: 'NO2', mw: 980, units: 1 }]);
    const early = await read({ by: 'unit', unit: 'Tonstad', years: [2024] });
    expect(early.data.rows).toMatchObject([{ unit_mw: 960 }]);
  });

  it.each<[string, Record<string, unknown>, string[]]>([
    ['its name', { unit: 'flamanville 3' }, ['17W100P100P03639']],
    ['part of its name', { unit: 'Chooz' }, ['17W100P100P01101', '17W100P100P0112Y']],
    ['its code', { unit: '17w100p100p03639' }, ['17W100P100P03639']],
    ['its plant’s code', { plant: 'P-ETEM' }, ['U-ETEMG2', 'U-ETEMG1']],
    ['its place, where no plant has the name', { unit: 'Temelin' }, ['U-ETEMG2', 'U-ETEMG1']],
    [
      'its place with the accent as a mark of its own',
      { unit: 'Temeli\u0301n' },
      ['U-ETEMG2', 'U-ETEMG1'],
    ],
    ['"Saint" for a name with "St"', { unit: 'Saint-Alban 2' }, ['17W100P100P0146H']],
  ])('finds a unit by %s', async (_what, args, codes) => {
    const answer = await read({ by: 'unit', ...args });
    expect(codesOf(answer)).toEqual(codes);
    expect(answer.data.outcome).toBe('complete');
  });

  it('is what unit or status ask for, whatever by says', async () => {
    const named = await read({ unit: 'Temelín' });
    expect(codesOf(named)).toEqual(['U-ETEMG2', 'U-ETEMG1']);
    expect(named.data.notes).toEqual([
      'Listed by unit, because unit and status apply to units only.',
    ]);
    expect((await read({ by: 'unit', unit: 'Temelín' })).data.notes).toEqual([]);
    expect(codesOf(await read({ status: 'Decommissioned' }))).toEqual(['U-CLOSED']);
    expect(codesOf(await read({ by: 'unit', status: 'cancelled' }))).toEqual(['U-NEVER']);
    const any = await read({ by: 'unit', status: 'any', areas: ['Germany'] });
    expect(codesOf(any)).toEqual(['11WD7BERG1S--A-X', 'U-NEVER', 'U-CLOSED']);
    expect(any.data.notes).toContainEqual(expect.stringMatching(/^With status "any", totals also/));
  });

  it('names the filter that is in the way when nothing matches', async () => {
    const closed = await read({ by: 'unit', unit: 'Altwerk' });
    expect(closed.data).toMatchObject({ rows: [], totals: [], outcome: 'complete' });
    expect(closed.data.notice).toContain('There is 1 with status "any".');
    expect(codesOf(await read({ by: 'unit', unit: 'Altwerk', status: 'any' }))).toEqual([
      'U-CLOSED',
    ]);
    const elsewhere = await read({ by: 'unit', unit: 'Tonstad', areas: ['France'] });
    expect(elsewhere.data.notice).toContain('There is 1 without areas.');
    const later = await read({ by: 'unit', unit: 'Tonstad', years: [2019] });
    expect(later.data.notice).toContain('1 at another time (pass years)');
    const unknown = await read({ by: 'unit', unit: 'Zzyzx' });
    expect(unknown.data.notice).toContain('try one word of the name');
    const misspelt = await read({ by: 'unit', unit: 'Syra Kvina' });
    expect(misspelt.data.notice).toContain('The closest plant name is Sira | Kvina.');
  });

  it('is there for a country without totals by fuel, and the other way round', async () => {
    expect((await read({ areas: ['France'] })).data.rows).toEqual([]);
    expect((await read({ areas: ['France'], by: 'unit' })).data.total_rows).toBe(32);
    expect((await read({ areas: ['Spain'], years: [2025] })).data.total_rows).toBe(2);
    expect((await read({ areas: ['Spain'], by: 'unit' })).data.rows).toEqual([]);
  });
});

describe('a registry', () => {
  const SE3 = eicOf('SE3');
  const year = (own: number) => sec(`${own}-01-01T00:00Z`);
  const NORD = { area: SE3, fuel: 'gas', plantCode: 'P-NORD', plantName: 'Nord', unitMw: 100 };
  const registry = useTools(
    {
      units: [
        unit('U-NORD-10', { ...NORD, unitName: 'Nord 10' }),
        unit('U-NORD-2', { ...NORD, unitName: 'Nord 2' }),
        unit('U-BAY', { ...NORD, plantCode: 'P-BAY', plantName: 'Nord Bay', unitName: 'Bay 1' }),
        unit('U-LONE', { ...NORD, area: eicOf('FI'), unitMw: 250, unitName: 'Lone' }),
        unit('U-NOWHERE', { plantCode: 'P-NOWHERE', unitMw: 60, unitName: 'Nowhere' }),
        // The same data twice, then a year out of the registry, then the same again until the end of 2023.
        ...[2018, 2019, 2021, 2022, 2023].map((from) =>
          unit('U-GAP', {
            ...NORD,
            plantCode: 'P-GAP',
            plantName: 'Gap',
            unitName: 'Gap 1',
            validFrom: year(from),
            validTo: year(from + 1),
          }),
        ),
        // Everything but the voltage stays as it was. The newer record comes first.
        ...[2025, 2024].map((from) =>
          unit('U-VOLT', {
            ...NORD,
            plantCode: 'P-VOLT',
            plantName: 'Volt',
            unitName: 'Volt 1',
            voltageKv: from === 2024 ? 220 : 380,
            validFrom: year(from),
            validTo: year(from + 1),
          }),
        ),
        ...[2015, 2016].map((from) =>
          unit('U-KILO', {
            ...NORD,
            plantCode: 'P-KILO',
            plantName: 'Kilo',
            unitMw: from * 100,
            unitName: 'Kilo 1',
            validFrom: year(from),
            validTo: year(from + 1),
          }),
        ),
      ],
    },
    { now: '2026-12-24T05:00Z' },
  );
  const units = async (args: Record<string, unknown> = {}) =>
    (await registry.call(getInstalledCapacity, { by: 'unit', ...args })).data;

  it('is listed by capacity, then by name with its numbers in order', async () => {
    const { rows, totals } = await units();
    expect(codesOf({ data: { rows } })).toEqual([
      'U-LONE',
      'U-BAY',
      'U-NORD-2',
      'U-NORD-10',
      'U-NOWHERE',
    ]);
    // Areas by what their units add up to, not by their largest unit.
    expect(totals).toEqual([
      { area: 'SE3', mw: 300, units: 3 },
      { area: 'FI', mw: 250, units: 1 },
      { area: 'unknown', mw: 60, units: 1 },
    ]);
  });

  it('that gives no area or fuel for a unit is not read as if it did', async () => {
    const { rows } = await units({ unit: 'Nowhere' });
    expect(rows).toMatchObject([{ area: 'unknown', fuel: 'unknown', unit_mw: 60 }]);
    expect(codesOf({ data: await units({ areas: ['SE3'] }) })).not.toContain('U-NOWHERE');
  });

  it('is searched for the name of a plant wherever it stands in a name', async () => {
    const named = await units({ unit: 'Nord', areas: ['SE3'] });
    expect(codesOf({ data: named })).toEqual(['U-BAY', 'U-NORD-2', 'U-NORD-10']);
  });

  it('with the same data year after year is one row for each stretch of years', async () => {
    const { rows } = await units({ unit: 'Gap', years: [2018, 2019, 2020, 2021, 2022, 2023] });
    expect(rows.map((row: any) => [row.valid_from, row.valid_to])).toEqual([
      ['2018-01-01', '2020-01-01'],
      ['2021-01-01', '2024-01-01'],
    ]);
  });

  it('with any change of the data starts a row, in order of time', async () => {
    const { rows } = await units({ unit: 'Volt', years: [2025, 2024] });
    expect(rows.map((row: any) => [row.voltage_kv, row.valid_from, row.valid_to])).toEqual([
      [220, '2024-01-01', '2025-01-01'],
      [380, '2025-01-01', '2026-01-01'],
    ]);
    // A record that ends as the year begins says nothing about that year.
    expect((await units({ unit: 'Volt', years: [2026] })).rows).toEqual([]);
  });

  it('with doubtful capacities counts the units that have one, not their records', async () => {
    const { notes, rows } = await units({ unit: 'Kilo', years: [2015, 2016] });
    expect(rows).toHaveLength(2);
    expect(notes).toEqual([expect.stringMatching(/^1 of these units has a published/)]);
  });

  it('without a match says nothing about totals or names that were not asked for', async () => {
    const none = await units({ unit: 'Zzyzx', status: 'any' });
    expect(none).toMatchObject({ notes: [], rows: [], totals: [] });
    const { notice } = await units({ areas: ['Portugal'] });
    expect(notice).toBe('No unit matches. There are 5 without areas.');
  });
});

describe('an answer', () => {
  it('without areas named lists those of its rows', async () => {
    const shown = ({ data }: { data: any }) => data.areas.map(({ code }: any) => code);
    expect(shown(await read())).toEqual(['NO']);
    expect(shown(await read({ by: 'unit', unit: 'Temelín' }))).toEqual(['CZ']);
    expect(shown(await read({ areas: ['Spain', 'Norway'] }))).toEqual(['ES', 'NO']);
  });

  it.each<[string, Record<string, unknown>, number]>([
    ['by fuel', { areas: ['Norway'], years: [2025, 2026] }, 7],
    ['by unit', { by: 'unit' }, 38],
  ])('%s comes in pages that together are the whole', async (_what, args, total) => {
    const whole = await read(args);
    expect(whole.data.total_rows).toBe(total);
    const rows: unknown[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const { data } = await read({ ...args, limit: 5, offset });
      expect(data.totals).toEqual(whole.data.totals);
      rows.push(...data.rows);
      offset = data.next_offset;
    }
    expect(rows).toEqual(whole.data.rows);
    const past = await read({ ...args, offset: total });
    expect(past.data.notice).toBe(`offset ${total} is past the end: there are ${total} rows.`);
    expect((await read({ ...args, limit: 0 })).data).toMatchObject({ rows: [], total_rows: total });
  });

  it('has at most 3,500 rows', async () => {
    expect((await read({ limit: 3500 })).data.notice).toBeUndefined();
    expect((await read({ limit: 3501 })).data.notice).toContain('was lowered to 3500');
    vi.stubEnv('EUROGRID_CLAMP_LIMITS', 'false');
    expect((await read({ limit: 3501 })).error?.reason).toBe('invalid_arguments');
  });

  it('says that its file is loading, not that nothing is built', async () => {
    tools.setFile({ dataset: 'installed_capacity', period: 'all' }, 'loading');
    const { data } = await read({ areas: ['France'] });
    expect(data).toMatchObject({
      outcome: 'loading',
      pending_files: ['installed_capacity all'],
      notes: [],
    });
    expect(data.notice).toContain('Repeat the same call to continue');
    expect(data.notice).not.toContain('Pass other years');
    tools.setFile({ dataset: 'units', period: 'all' }, 'loading');
    const byUnit = await read({ by: 'unit', unit: 'Zzyzx' });
    expect(byUnit.data.outcome).toBe('loading');
    expect(byUnit.data.notice).not.toContain('No unit matches');
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['an area', { areas: ['Atlantis'] }, 'area_not_found'],
    ['a fuel', { fuel: 'plutonium' }, 'fuel_not_found'],
    ['a year', { years: ['soon'] }, 'invalid_arguments'],
    ['a way to list', { by: 'colour' }, 'invalid_arguments'],
  ])('is refused for %s that does not exist', async (_what, args, reason) => {
    expect((await read(args)).error?.reason).toBe(reason);
  });

  it('is refused when its file could not be loaded', async () => {
    const failed = serviceUnavailable('No answer.', { reason: 'upstream_unavailable' });
    tools.setFile({ dataset: 'units', period: 'all' }, { failed });
    expect((await read({ by: 'unit' })).error?.reason).toBe('upstream_unavailable');
  });

  it('is given up once the call is cancelled', async () => {
    const call = getInstalledCapacity.handler(
      getInstalledCapacity.input.parse({ by: 'unit' }),
      createMockContext({
        errors: getInstalledCapacity.errors,
        signal: AbortSignal.abort(new Error('stopped by the caller')),
      }),
    );
    await expect(call).rejects.toThrow('stopped by the caller');
  });
});

describe('published zeros (R8)', () => {
  const SLOVAKIA = eicOf('SK');
  const PORTUGAL = eicOf('PT');
  const HUNGARY = eicOf('HU');
  const CYPRUS = eicOf('CY');

  const zeroTools = useTools(
    {
      capacity: [
        // Slovakia: positive in 2025, every fuel 0 in 2026.
        ...inYears(SLOVAKIA, 'nuclear', { 2025: 2474, 2026: 0 }),
        ...inYears(SLOVAKIA, 'gas', { 2025: 1200, 2026: 0 }),
        ...inYears(SLOVAKIA, 'solar', { 2025: 550, 2026: 0 }),
        // Hungary: positive in 2024, every fuel 0 in 2025 and 2026 (tests range and multi-area grouping).
        ...inYears(HUNGARY, 'gas', { 2024: 3800, 2025: 0, 2026: 0 }),
        ...inYears(HUNGARY, 'solar', { 2024: 3200, 2025: 0, 2026: 0 }),
        // Cyprus: 0 in every published year (no other positive year -> must stay silent).
        ...inYears(CYPRUS, 'oil', { 2025: 0, 2026: 0 }),
        // Portugal: hard_coal closed to 0 in 2022 while other fuels remain positive (negative control).
        ...inYears(PORTUGAL, 'hard_coal', { 2021: 1756, 2022: 0 }),
        ...inYears(PORTUGAL, 'gas', { 2021: 4500, 2022: 4500 }),
        ...inYears(PORTUGAL, 'wind_onshore', { 2021: 5200, 2022: 5300 }),
      ],
      units: [
        unit('U-ZERO-1', {
          area: SLOVAKIA,
          fuel: 'gas',
          plantCode: 'P-ZERO',
          plantName: 'Zero Plant',
          unitMw: 0,
          unitName: 'Zero 1',
        }),
      ],
    },
    { now: '2026-12-24T05:00Z' },
  );

  it('keeps published zero totals and changes unchanged and stays silent on single-fuel zeros and by-unit queries', async () => {
    const sk = await zeroTools.call(getInstalledCapacity, {
      areas: ['Slovakia'],
      years: [2025, 2026],
    });
    expect(sk.data.outcome).toBe('complete');
    expect(sk.data.totals).toEqual([
      { area: 'SK', year: 2025, mw: 4224 },
      { area: 'SK', year: 2026, mw: 0 },
    ]);
    expect(sk.data.rows).toContainEqual({
      area: 'SK',
      fuel: 'nuclear',
      year: 2026,
      mw: 0,
      change_mw: -2474,
    });
    expect(missingFromText(sk)).toEqual([]);

    const pt = await zeroTools.call(getInstalledCapacity, {
      areas: ['Portugal'],
      years: [2022],
      fuels: ['hard_coal'],
    });
    expect(pt.data.notes).toEqual([]);

    const cy = await zeroTools.call(getInstalledCapacity, {
      areas: ['Cyprus'],
      years: [2026],
    });
    expect(cy.data.notes).toEqual([]);

    const byUnit = await zeroTools.call(getInstalledCapacity, { by: 'unit', areas: ['Slovakia'] });
    expect(byUnit.data.notes).toEqual([]);
  });

  it('warns when every fuel filed in a year is 0 while another published year is positive, including single-year and fuel-filtered calls', async () => {
    const note =
      'Installed generating capacity by fuel: published 0 for SK (1 year, 2026). A zero here is as published and can stand for a missing value, so means, totals, lows, changes or forecast errors that include it can be wrong.';
    const both = await zeroTools.call(getInstalledCapacity, {
      areas: ['Slovakia'],
      years: [2025, 2026],
    });
    expect(both.data.notes).toContain(note);
    expect(both.text).toContain(note);
    expect(missingFromText(both)).toEqual([]);

    const singleYear = await zeroTools.call(getInstalledCapacity, {
      areas: ['Slovakia'],
      years: [2026],
    });
    expect(singleYear.data.notes).toContain(note);
    expect(zeroTools.loaded).toEqual(['installed_capacity all']);

    const filtered = await zeroTools.call(getInstalledCapacity, {
      areas: ['Slovakia'],
      years: [2026],
      fuels: ['nuclear'],
    });
    expect(filtered.data.notes).toContain(note);
    expect(missingFromText(filtered)).toEqual([]);

    // Unmatched fuel returns no zero row for SK 2026, so the zero note does not fire.
    const unmatched = await zeroTools.call(getInstalledCapacity, {
      areas: ['Slovakia'],
      years: [2026],
      fuels: ['lignite'],
    });
    expect(unmatched.data.notes.join('\n')).not.toContain('published 0');

    // Multi-area and multi-year grouping into one note.
    const grouped = await zeroTools.call(getInstalledCapacity, {
      areas: ['Slovakia', 'Hungary', 'Cyprus'],
      years: [2025, 2026],
      limit: 0,
    });
    const expectedGrouped =
      'Installed generating capacity by fuel: published 0 for SK (1 year, 2026), HU (2 years, first 2025, last 2026). A zero here is as published and can stand for a missing value, so means, totals, lows, changes or forecast errors that include it can be wrong.';
    expect(grouped.data.notes).toContain(expectedGrouped);
    expect(grouped.text).toContain(expectedGrouped);
    expect(missingFromText(grouped)).toEqual([]);
  });
});
