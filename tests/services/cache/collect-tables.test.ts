/**
 * @fileoverview What becomes of the rows of the registry, capacity, reservoir and long-term forecast files: loaded from published
 * text and read back from the cache.
 * @module tests/services/cache/collect-tables.test
 */

import { describe, expect, it } from 'vitest';
import {
  readCapacity,
  readLoadRanges,
  readStorageLevels,
  readUnits,
} from '@/services/cache/reader.js';
import { loadRows } from '../../helpers/load-text.js';
import type { PublishedRow } from '../../helpers/published-files.js';
import { utc } from '../../helpers/stored-values.js';
import { useTempDir } from '../../helpers/temp-dir.js';

const dir = useTempDir();
const OLD = { 'UpdateTime(UTC)': '2026-01-08 08:50:12' };
const NEW = { 'UpdateTime(UTC)': '2026-01-08 08:50:13' };

describe('reservoir levels', () => {
  const load = (rows: PublishedRow[]) =>
    loadRows(dir(), { dataset: 'hydro_storage', period: '2026' }, rows, (db, { badRows }) => ({
      badRows,
      levels: readStorageLevels(db),
    }));
  const level = (more: PublishedRow) => ({
    ...OLD,
    AreaCode: 'NO',
    Year: 2026,
    Month: 12,
    Week: 51,
    ...more,
  });

  it('are stored by year and week, null when blank', async () => {
    const { badRows, levels } = await load([
      level({ 'StoredEnergy[MWh]': 50_872_845 }),
      level({ Week: 52 }),
      level({ AreaCode: 'AL', Week: 2, 'StoredEnergy[MWh]': 0 }),
    ]);
    expect(badRows).toBe(0);
    expect(levels).toEqual([
      { area: 'AL', year: 2026, week: 2, mwh: 0 },
      { area: 'NO', year: 2026, week: 51, mwh: 50_872_845 },
      { area: 'NO', year: 2026, week: 52, mwh: null },
    ]);
  });

  it('take the newest update of a week, whichever comes first', async () => {
    const rows = [level({ 'StoredEnergy[MWh]': 1 }), level({ ...NEW, 'StoredEnergy[MWh]': 2 })];
    for (const order of [rows, rows.toReversed()]) {
      expect((await load(order)).levels).toMatchObject([{ mwh: 2 }]);
    }
  });

  it('take the last of two rows with the same update time', async () => {
    const rows = [level({ 'StoredEnergy[MWh]': 1 }), level({ 'StoredEnergy[MWh]': 2 })];
    expect((await load(rows)).levels).toMatchObject([{ mwh: 2 }]);
  });

  it.each(['AreaCode', 'Year', 'Week'])('leave out a row without its %s', async (column) => {
    const { badRows, levels } = await load([level({}), level({ Week: 1, [column]: '' })]);
    expect(badRows).toBe(1);
    expect(levels).toMatchObject([{ week: 51 }]);
  });
});

describe('installed capacity', () => {
  const load = (rows: PublishedRow[]) =>
    loadRows(dir(), { dataset: 'installed_capacity', period: 'all' }, rows, (db, { badRows }) => ({
      badRows,
      capacity: readCapacity(db, [2025, 2026]),
    }));
  const capacity = (more: PublishedRow) => ({
    ...OLD,
    AreaCode: 'DE',
    Year: 2026,
    ProductionType: 'Solar',
    ...more,
  });
  const mw = 'AggregatedInstalledCapacity[MW]';

  it('is stored by year and fuel, null when blank, an unknown fuel under its published name', async () => {
    const { badRows, capacity: stored } = await load([
      capacity({ [mw]: 100_000.5 }),
      capacity({ Year: 2025, [mw]: 90_000 }),
      capacity({ ProductionType: 'Fossil Peat' }),
      capacity({ ProductionType: 'Fusion', [mw]: 1 }),
    ]);
    expect(badRows).toBe(0);
    expect(stored).toEqual([
      { area: 'DE', year: 2025, fuel: 'solar', mw: 90_000 },
      { area: 'DE', year: 2026, fuel: 'Fusion', mw: 1 },
      { area: 'DE', year: 2026, fuel: 'peat', mw: null },
      { area: 'DE', year: 2026, fuel: 'solar', mw: 100_000.5 },
    ]);
  });

  it('takes the newest update, whichever comes first', async () => {
    const rows = [capacity({ [mw]: 1 }), capacity({ ...NEW, [mw]: 2 })];
    for (const order of [rows, rows.toReversed()]) {
      expect((await load(order)).capacity).toMatchObject([{ mw: 2 }]);
    }
  });

  it.each(['AreaCode', 'Year', 'ProductionType'])(
    'leaves out a row without its %s',
    async (column) => {
      const { badRows, capacity: stored } = await load([
        capacity({}),
        capacity({ Year: 2025, [column]: '' }),
      ]);
      expect(badRows).toBe(1);
      expect(stored).toHaveLength(1);
    },
  );
});

describe('long-term load forecasts', () => {
  const EVER = { from: 0, to: utc('2030-01-01') };
  const JULY = { dataset: 'load_forecast_long', period: '2026-07' } as const;
  const load = (rows: PublishedRow[], horizon = 'week_ahead') =>
    loadRows(dir(), JULY, rows, (db, { badRows }) => ({
      badRows,
      ranges: readLoadRanges(db, horizon, EVER, [JULY]),
    }));
  const range = (more: PublishedRow) => ({
    ...OLD,
    'DateTime(UTC)': '2026-07-01 22:00:00',
    ResolutionCode: 'P1D',
    AreaCode: 'AL',
    ContractType: 'Week-ahead',
    'MinimumLoadForecast[MW]': 572,
    'MaximumLoadForecast[MW]': 1204,
    ...more,
  });

  it('are stored by horizon with minimum and maximum', async () => {
    const rows = [
      range({}),
      range({ ContractType: 'Month-ahead', ResolutionCode: 'P7D', 'MinimumLoadForecast[MW]': '' }),
      range({ ContractType: 'Year-ahead', ResolutionCode: 'P7D', 'MaximumLoadForecast[MW]': 9 }),
    ];
    const start = utc('2026-07-01 22:00');
    const expected = [
      { area: 'AL', horizon: 'week_ahead', start, resolution: 'P1D', minMw: 572, maxMw: 1204 },
      { area: 'AL', horizon: 'month_ahead', start, resolution: 'P7D', minMw: null, maxMw: 1204 },
      { area: 'AL', horizon: 'year_ahead', start, resolution: 'P7D', minMw: 572, maxMw: 9 },
    ];
    for (const one of expected) {
      expect(await load(rows, one.horizon)).toEqual({ badRows: 0, ranges: [one] });
    }
  });

  it('take the newest update, whichever comes first', async () => {
    const rows = [range({}), range({ ...NEW, 'MinimumLoadForecast[MW]': 2 })];
    for (const order of [rows, rows.toReversed()]) {
      expect((await load(order)).ranges).toMatchObject([{ minMw: 2 }]);
    }
  });

  it.each<[string, PublishedRow]>([
    ['another length than a day or a week', { ResolutionCode: 'PT60M' }],
    ['no start', { 'DateTime(UTC)': '' }],
    ['no area', { AreaCode: '' }],
    ['no horizon', { ContractType: '' }],
  ])('leave out a row with %s', async (_name, broken) => {
    const { badRows, ranges } = await load([range({}), range({ AreaCode: 'GR', ...broken })]);
    expect(badRows).toBe(1);
    expect(ranges).toMatchObject([{ area: 'AL' }]);
  });
});

describe('the unit registry', () => {
  const load = (rows: PublishedRow[]) =>
    loadRows(dir(), { dataset: 'units', period: 'all' }, rows, (db, { badRows }) => ({
      badRows,
      units: readUnits(db),
    }));
  const PLANT = {
    'ValidityPeriodStart(UTC)': '2017-01-01 00:00:00',
    ProductionUnitCode: 'PLANT-1',
    ProductionUnitName: 'Kraftwerk Süd',
    ProductionUnitStatus: 'COMMISSIONED',
    ProductionUnitType: 'Hydro Water Reservoir',
    ProductionUnitLocation: 'Valley',
    'ProductionUnitInstalledCapacity[MW]': 720,
    'ProductionUnitVoltage[kV]': 220,
    AreaCode: 'ZONE-1',
    AreaTypeCode: 'BZN/CTA',
    'UpdateTime(UTC)': '2026-12-24 02:18:31',
  };
  const UNIT = {
    ...PLANT,
    GenerationUnitCode: 'UNIT-1',
    GenerationUnitName: 'Süd 1',
    GenerationUnitStatus: 'DECOMMISSIONED',
    GenerationUnitType: 'Hydro Pumped Storage',
    GenerationUnitLocation: 'Dam',
    'GenerationUnitInstalledCapacity[MW]': 71,
  };

  it('keeps the fields of a unit and of its plant apart', async () => {
    const { badRows, units } = await load([
      { ...UNIT, 'ValidityPeriodEnd(UTC)': '2024-05-01 22:00:00' },
    ]);
    expect(badRows).toBe(0);
    expect(units).toEqual([
      {
        unitCode: 'UNIT-1',
        unitName: 'Süd 1',
        unitMw: 71,
        plantCode: 'PLANT-1',
        plantName: 'Kraftwerk Süd',
        plantMw: 720,
        area: 'ZONE-1',
        areaTypes: 'BZN/CTA',
        fuel: 'pumped_storage',
        location: 'Dam',
        status: 'DECOMMISSIONED',
        voltageKv: 220,
        validFrom: utc('2017-01-01'),
        validTo: utc('2024-05-01 22:00'),
      },
    ]);
  });

  it('keeps a plant that lists no units as a unit of its own', async () => {
    const { units } = await load([PLANT]);
    expect(units).toMatchObject([
      {
        unitCode: 'PLANT-1',
        unitName: 'Kraftwerk Süd',
        unitMw: 720,
        plantCode: 'PLANT-1',
        plantName: 'Kraftwerk Süd',
        plantMw: 720,
        fuel: 'reservoir_hydro',
        location: 'Valley',
        status: 'COMMISSIONED',
        validTo: null,
      },
    ]);
  });

  it("falls back on the plant's place alone, and leaves other blanks of a unit blank", async () => {
    const { units } = await load([
      {
        ...UNIT,
        GenerationUnitName: '',
        GenerationUnitStatus: '',
        GenerationUnitType: '',
        GenerationUnitLocation: '',
        'GenerationUnitInstalledCapacity[MW]': '',
      },
    ]);
    expect(units).toMatchObject([
      { unitName: null, unitMw: null, fuel: null, status: null, location: 'Valley' },
    ]);
  });

  const zone = { ...UNIT, AreaCode: 'ZONE-1', AreaTypeCode: 'BZN' };
  const control = { ...UNIT, AreaCode: 'CTA-1', AreaTypeCode: 'CTA' };
  const newer = { 'UpdateTime(UTC)': '2026-12-25 00:00:00' };
  it.each<[string, PublishedRow, PublishedRow]>([
    ["the price zone's entry over a newer one of the control area", zone, { ...control, ...newer }],
    [
      'the commissioned entry over a newer one of the plant it left',
      { ...zone, GenerationUnitStatus: 'COMMISSIONED' },
      { ...zone, ProductionUnitCode: 'PLANT-0', ...newer },
    ],
    [
      "a unit's own entry over a plant of the same code",
      control,
      { ...PLANT, ProductionUnitCode: 'UNIT-1', ...newer },
    ],
    ['the newest of entries that are equal otherwise', { ...zone, ...newer }, zone],
  ])('prefers %s, whichever comes first', async (_name, better, worse) => {
    const alone = await load([better]);
    expect(alone.units).toHaveLength(1);
    for (const rows of [
      [better, { ...worse, 'ProductionUnitVoltage[kV]': 1 }],
      [{ ...worse, 'ProductionUnitVoltage[kV]': 1 }, better],
    ]) {
      expect((await load(rows)).units).toEqual(alone.units);
    }
  });

  it('keeps one entry for each validity period', async () => {
    const { units } = await load([
      { ...UNIT, 'ValidityPeriodEnd(UTC)': '2020-01-01 00:00:00' },
      { ...UNIT, 'ValidityPeriodStart(UTC)': '2020-01-01 00:00:00' },
      UNIT,
    ]);
    expect(units.map(({ validFrom, validTo }) => [validFrom, validTo])).toEqual([
      [utc('2017-01-01'), utc('2020-01-01')],
      [utc('2020-01-01'), null],
      [utc('2017-01-01'), null],
    ]);
  });

  it.each<[string, PublishedRow]>([
    ['any code', { GenerationUnitCode: '', ProductionUnitCode: '' }],
    ['an area', { AreaCode: '' }],
    ['a start of validity', { 'ValidityPeriodStart(UTC)': '' }],
  ])('leaves out an entry without %s', async (_name, broken) => {
    const { badRows, units } = await load([{ ...UNIT, ...broken }, UNIT]);
    expect(badRows).toBe(1);
    expect(units).toHaveLength(1);
  });
});
