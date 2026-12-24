/**
 * @fileoverview What becomes of the rows of a time-series file: loaded from published text and read back from the cache.
 * @module tests/services/cache/collect-series.test
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openCache, SERIES_COLUMNS, type SeriesDataset } from '@/services/cache/cache-db.js';
import { readSeries } from '@/services/cache/reader.js';
import { loadRows, loadText } from '../../helpers/load-text.js';
import type { PublishedRow } from '../../helpers/published-files.js';
import { plain, utc } from '../../helpers/stored-values.js';
import { useTempDir } from '../../helpers/temp-dir.js';

const dir = useTempDir();
const JULY = { from: utc('2026-07-01'), to: utc('2026-08-01') };

/** Loads the rows as the July 2026 file, and returns every series in it, column by column, with the counts of the load. */
async function load(dataset: SeriesDataset, rows: readonly PublishedRow[]) {
  return await loadRows(dir(), { dataset, period: '2026-07' }, rows, (db, reply) => ({
    badRows: reply.badRows,
    duplicates: reply.duplicates,
    series: SERIES_COLUMNS[dataset].flatMap((column) =>
      readSeries(db, { dataset, columns: [column], span: JULY }).map(plain),
    ),
  }));
}

/** One row with the columns every series file has. */
function row(time: string, more: PublishedRow): PublishedRow {
  return {
    'DateTime(UTC)': `${time}:00`,
    ResolutionCode: 'PT60M',
    'UpdateTime(UTC)': '2026-07-20 10:00:00',
    ...more,
  };
}

const AREA = { AreaCode: 'AREA-1', AreaTypeCode: 'BZN/CTA' };
const BORDER = { OutAreaCode: 'AREA-OUT', InAreaCode: 'AREA-IN' };
const NOON = '2026-07-07 12:00';

describe('what each file holds', () => {
  const load15 = { AreaCode: 'AREA-1', 'TotalLoad[MW]': 704 };
  it.each<[SeriesDataset, PublishedRow, Record<string, unknown>, Record<string, number>]>([
    [
      'prices',
      { ...AREA, ContractType: 'Day-ahead', 'Price[Currency/MWh]': -3.65, Currency: 'EUR' },
      { area: 'AREA-1', item: 'day_ahead', currency: 'EUR' },
      { price: -3.65 },
    ],
    ['load', load15, { area: 'AREA-1' }, { load: 704 }],
    ['load_forecast', load15, { area: 'AREA-1' }, { load: 704 }],
    [
      'wind_solar_forecast',
      {
        ...AREA,
        ProductionType: 'Wind Offshore',
        'DayAheadGenerationForecast[MW]': 11,
        'IntradayGenerationForecast[MW]': 12,
        'CurrentGenerationForecast[MW]': 13,
      },
      { area: 'AREA-1', item: 'wind_offshore' },
      { day_ahead: 11, intraday: 12, current: 13 },
    ],
    [
      'generation',
      {
        ...AREA,
        ProductionType: 'Hydro Pumped Storage',
        'ActualGenerationOutput[MW]': 21,
        'ActualConsumption[MW]': 22,
      },
      { area: 'AREA-1', item: 'pumped_storage' },
      { output: 21, consumption: 22 },
    ],
    [
      'unit_generation',
      {
        ...AREA,
        GenerationUnitCode: 'UNIT-1',
        GenerationUnitName: 'Unité "Nord" 1',
        'ActualGenerationOutput[MW]': 31,
        'ActualConsumption[MW]': 32,
      },
      { area: 'AREA-1', item: 'UNIT-1', label: 'Unité "Nord" 1' },
      { output: 31, consumption: 32 },
    ],
    [
      'flows',
      { ...BORDER, 'Flow[MW]': 41 },
      { area: 'AREA-OUT', partner: 'AREA-IN' },
      { flow: 41 },
    ],
    [
      'schedules',
      { ...BORDER, 'DayAheadCapacity[MW]': 51, 'TotalCapacity[MW]': 52 },
      { area: 'AREA-OUT', partner: 'AREA-IN' },
      { day_ahead: 51, total: 52 },
    ],
    [
      'net_positions',
      {
        ...AREA,
        'DayAheadCapacity[MW]': 61,
        DayAheadSchedulesDirection: 'Import',
        'TotalCapacity[MW]': 62,
        TotalSchedulesDirection: 'Export',
      },
      { area: 'AREA-1' },
      { day_ahead: -61, total: 62 },
    ],
    [
      'offered_capacity',
      { ...BORDER, ContractType: 'Day-ahead', 'Capacity[MW]': 1450 },
      { area: 'AREA-OUT', partner: 'AREA-IN' },
      { offered: 1450 },
    ],
    [
      'imbalance_prices',
      {
        ...AREA,
        'PositiveImbalancePrice[Currency/MWh]': 71,
        'PositiveScarcity[Currency/MWh]': 72,
        'PositiveIncentive[Currency/MWh]': 73,
        'PositiveFinancialNeutrality[Currency/MWh]': 74,
        'NegativeImbalancePrice[Currency/MWh]': 75,
        'NegativeScarcity[Currency/MWh]': 76,
        'NegativeIncentive[Currency/MWh]': 77,
        'NegativeFinancialNeutrality[Currency/MWh]': 78,
        Currency: 'PLN',
        Status: 'Intermediate',
      },
      { area: 'AREA-1', currency: 'PLN' },
      {
        surplus: 71,
        surplus_scarcity: 72,
        surplus_incentive: 73,
        surplus_financial_neutrality: 74,
        deficit: 75,
        deficit_scarcity: 76,
        deficit_incentive: 77,
        deficit_financial_neutrality: 78,
        status: 2,
      },
    ],
    [
      'imbalance_volumes',
      { ...AREA, 'TotalImbalanceVolume[MWh]': 81, Situation: 'Deficit', Status: 'Final' },
      { area: 'AREA-1' },
      { volume: -81, situation: 2, status: 1 },
    ],
  ])(
    'files every column of %s under its own name',
    async (dataset, published, identity, columns) => {
      const { badRows, series } = await load(dataset, [row(NOON, published)]);
      expect(badRows).toBe(0);
      expect(series).toEqual(
        Object.entries(columns).map(([column, value]) => ({
          ...identity,
          column,
          minutes: 60,
          values: { [NOON]: value },
        })),
      );
    },
  );

  it('names an auction by its contract, and its sequence where one is published', async () => {
    const auctions = [
      ['Day-ahead', ' '],
      ['Day-ahead', '1'],
      ['Day-ahead', '2'],
      ['Intraday', '3'],
    ];
    const { series } = await load(
      'prices',
      auctions.map(([ContractType = '', Sequence = ''], i) =>
        row(NOON, { ...AREA, ContractType, Sequence, 'Price[Currency/MWh]': i, Currency: 'EUR' }),
      ),
    );
    expect(series.map(({ item }) => item)).toEqual([
      'day_ahead',
      'day_ahead:1',
      'day_ahead:2',
      'intraday:3',
    ]);
  });

  it('keeps the published name of a fuel this version has no name for', async () => {
    const { series } = await load('generation', [
      row(NOON, { ...AREA, ProductionType: 'Fusion', 'ActualGenerationOutput[MW]': 5 }),
    ]);
    expect(series).toMatchObject([{ item: 'Fusion', values: { [NOON]: 5 } }]);
  });
});

describe('offered day-ahead transfer capacity', () => {
  it('skips non-Day-ahead rows before parsing timestamps or areas, and keeps zero offers', async () => {
    const { badRows, series } = await load('offered_capacity', [
      // Intraday row with unparseable timestamp and blank areas: proves filtering happens before parsing.
      {
        'DateTime(UTC)': 'not-a-timestamp',
        ResolutionCode: 'INVALID',
        ContractType: 'Intraday',
        Sequence: '1',
        OutAreaCode: '',
        InAreaCode: '',
        'Capacity[MW]': 'not-a-number',
        'UpdateTime(UTC)': 'bad-time',
      },
      row('2026-07-07 10:00', { ...BORDER, ContractType: '', 'Capacity[MW]': 999 }),
      row('2026-07-07 11:00', { ...BORDER, ContractType: ' Day-ahead ', 'Capacity[MW]': 0 }),
      row('2026-07-07 12:00', { ...BORDER, ContractType: 'Day-ahead', 'Capacity[MW]': '' }),
      row('2026-07-07 13:00', { ...BORDER, ContractType: 'Day-ahead', 'Capacity[MW]': 1800 }),
    ]);
    expect(badRows).toBe(0);
    expect(series).toEqual([
      {
        area: 'AREA-OUT',
        partner: 'AREA-IN',
        column: 'offered',
        minutes: 60,
        values: { '2026-07-07 11:00': 0, '2026-07-07 13:00': 1800 },
      },
    ]);
  });

  it.each(['LF', 'CRLF'] as const)(
    'reads the captured ENTSO-E sample fixture (%s) and drops Intraday rows',
    async (eol) => {
      const raw = readFileSync(
        new URL('../../fixtures/upstream/offered-capacity-2026-12.tsv', import.meta.url),
        'utf8',
      );
      const text = eol === 'CRLF' ? raw.replaceAll('\n', '\r\n') : raw;
      const reply = await loadText(dir(), { dataset: 'offered_capacity', period: '2026-12' }, text);
      expect(reply).toMatchObject({ kind: 'loaded', badRows: 0, duplicates: 0 });
      const db = openCache(join(dir(), 'cache.db'), { reader: true });
      try {
        const series = readSeries(db, {
          dataset: 'offered_capacity',
          columns: ['offered'],
          span: { from: utc('2026-12-01'), to: utc('2026-12-02') },
        }).map(plain);
        // 9 Day-ahead directed pairs; the 2 Intraday pairs (AT->CZ, GR->IT-SOUTH) are skipped.
        expect(series).toHaveLength(9);
        expect(
          series.find((s) => s.area === '10YAT-APG------L' && s.partner === '10YCZ-CEPS-----N'),
        ).toBeUndefined();
        expect(
          series.find((s) => s.area === '10YGR-HTSO-----Y' && s.partner === '10Y1001A1001A788'),
        ).toBeUndefined();
        expect(
          series.find((s) => s.area === '10YES-REE------0' && s.partner === '10YFR-RTE------C'),
        ).toMatchObject({
          minutes: 15,
          values: expect.objectContaining({
            '2026-12-01 00:00': 1450,
            '2026-12-01 17:00': 0,
          }),
        });
        expect(
          series.find((s) => s.area === '10YGR-HTSO-----Y' && s.partner === '10YCA-BULGARIA-R'),
        ).toMatchObject({
          minutes: 60,
          values: {
            '2026-12-01 00:00': 1415,
            '2026-12-01 01:00': 1467,
            '2026-12-01 02:00': 1477,
          },
        });
      } finally {
        db.close();
      }
    },
  );
});

describe('intervals', () => {
  const at = (time: string, ResolutionCode: string, mw: number | string) =>
    row(time, { AreaCode: 'AREA-1', ResolutionCode, 'TotalLoad[MW]': mw });

  it('keeps 15, 30 and 60 minutes apart, each value at its own start', async () => {
    const { series } = await load('load', [
      at('2026-07-07 23:45', 'PT15M', 1),
      at('2026-07-08 00:00', 'PT15M', 2),
      at('2026-07-07 10:30', 'PT30M', 3),
      at('2026-07-07 10:00', 'PT60M', 4),
    ]);
    expect(series.map(({ minutes, values }) => [minutes, values])).toEqual([
      [15, { '2026-07-07 23:45': 1, '2026-07-08 00:00': 2 }],
      [30, { '2026-07-07 10:30': 3 }],
      [60, { '2026-07-07 10:00': 4 }],
    ]);
  });

  it('leaves out a blank or a space and keeps a zero', async () => {
    const { badRows, series } = await load('load', [
      at('2026-07-07 10:00', 'PT60M', ''),
      at('2026-07-07 11:00', 'PT60M', ' '),
      at('2026-07-07 12:00', 'PT60M', 0),
    ]);
    expect(badRows).toBe(0);
    expect(series).toMatchObject([{ values: { '2026-07-07 12:00': 0 } }]);
  });

  it('stores no series for a column without a single value', async () => {
    const { series } = await load('generation', [
      row(NOON, { ...AREA, ProductionType: 'Solar', 'ActualGenerationOutput[MW]': 9 }),
    ]);
    expect(series.map(({ column }) => column)).toEqual(['output']);
  });

  it.each<[string, PublishedRow]>([
    ['a start that is no multiple of its interval', { 'DateTime(UTC)': '2026-07-07 10:15:00' }],
    [
      'an interval that does not divide a day',
      { ResolutionCode: 'PT7M', 'DateTime(UTC)': '2026-07-07 00:07:00' },
    ],
    ['an interval in another notation', { ResolutionCode: 'P1D' }],
    ['no interval', { ResolutionCode: '' }],
    ['no start', { 'DateTime(UTC)': '' }],
    ['no area', { AreaCode: ' ' }],
    ['a value that is no number', { 'TotalLoad[MW]': 'n/e' }],
    ['an update time that is no time', { 'UpdateTime(UTC)': 'today' }],
  ])('counts a row with %s as bad and keeps the others', async (_name, broken) => {
    const good = at('2026-07-07 12:00', 'PT60M', 7);
    const { badRows, series } = await load('load', [{ ...good, ...broken }, good]);
    expect(badRows).toBe(1);
    expect(series).toMatchObject([{ minutes: 60, values: { '2026-07-07 12:00': 7 } }]);
  });

  it('counts a border row without its second area as bad', async () => {
    const good = row(NOON, { ...BORDER, 'Flow[MW]': 1 });
    const { badRows, series } = await load('flows', [{ ...good, InAreaCode: '' }, good]);
    expect(badRows).toBe(1);
    expect(series).toHaveLength(1);
  });

  it('joins rows that write the same series in different ways', async () => {
    const price = (time: string, Sequence: string, value: number) =>
      row(time, { ...AREA, ContractType: 'Day-ahead', Sequence, 'Price[Currency/MWh]': value });
    const { series } = await load('prices', [
      price('2026-07-07 10:00', '', 1),
      price('2026-07-07 11:00', ' ', 2),
    ]);
    expect(series).toMatchObject([{ values: { '2026-07-07 10:00': 1, '2026-07-07 11:00': 2 } }]);
  });
});

describe('several rows for one interval', () => {
  const filed = (time: string, mw: number | string) =>
    row(NOON, { AreaCode: 'AREA-1', 'TotalLoad[MW]': mw, 'UpdateTime(UTC)': time });
  const old = filed('2026-07-07 13:00:00', 100);
  const middle = filed('2026-07-07 13:00:01', 150);
  const newest = filed('2026-07-09 08:00:00', 90);

  it.each([
    ['oldest first', [old, middle, newest]],
    ['newest first', [newest, middle, old]],
    ['newest in between', [old, newest, middle]],
  ])('takes the newest update, %s, and counts the two that gave way', async (_name, rows) => {
    const { duplicates, series } = await load('load', rows);
    expect(series).toMatchObject([{ values: { [NOON]: 90 } }]);
    expect(duplicates).toBe(2);
  });

  it('takes the later row of two with the same update time', async () => {
    const { series } = await load('load', [old, { ...old, 'TotalLoad[MW]': 101 }]);
    expect(series).toMatchObject([{ values: { [NOON]: 101 } }]);
  });

  it('puts a row without an update time behind one that has it', async () => {
    const { series } = await load('load', [old, filed('', 5)]);
    expect(series).toMatchObject([{ values: { [NOON]: 100 } }]);
  });

  it('keeps a value when a newer row leaves it blank, and counts no duplicate', async () => {
    const { duplicates, series } = await load('load', [old, filed('2026-07-09 08:00:00', '')]);
    expect(series).toMatchObject([{ values: { [NOON]: 100 } }]);
    expect(duplicates).toBe(0);
  });

  it('decides column by column when each row has one of two values', async () => {
    const position = (ResolutionCode: string, dayAhead: number | string, total: number | string) =>
      row('2026-07-07 10:00', {
        ...AREA,
        ResolutionCode,
        'DayAheadCapacity[MW]': dayAhead,
        DayAheadSchedulesDirection: 'Import',
        'TotalCapacity[MW]': total,
        TotalSchedulesDirection: 'Import',
      });
    const { duplicates, series } = await load('net_positions', [
      position('PT15M', 1308.175, ''),
      position('PT60M', '', 1306.5),
    ]);
    expect(series.map(({ column, minutes, values }) => [column, minutes, values])).toEqual([
      ['day_ahead', 15, { '2026-07-07 10:00': -1308.175 }],
      ['total', 60, { '2026-07-07 10:00': -1306.5 }],
    ]);
    expect(duplicates).toBe(0);
  });
});

describe('signs and words', () => {
  it.each<[string, number | string, number | undefined]>([
    ['Export', 12, 12],
    ['Import', 12, -12],
    ['', 0, 0],
    ['Import', 0, 0],
    ['', 12, undefined],
    ['Sideways', 12, undefined],
    ['Export', '', undefined],
  ])('reads a net position of direction %j and size %j as %j', async (direction, size, signed) => {
    const { badRows, series } = await load('net_positions', [
      row(NOON, {
        ...AREA,
        'TotalCapacity[MW]': size,
        TotalSchedulesDirection: direction,
      }),
    ]);
    expect(badRows).toBe(0);
    expect(series.map(({ values }) => values)).toEqual(
      signed === undefined ? [] : [{ [NOON]: signed }],
    );
  });

  it.each<[string, number, Record<string, number>]>([
    ['Surplus', 5, { volume: 5, situation: 1 }],
    ['Deficit', 5, { volume: -5, situation: 2 }],
    ['Symmetric', 5, { volume: 0, situation: 3 }],
    ['Symmetric', 0, { volume: 0, situation: 3 }],
    ['', 5, { situation: 0 }],
    ['Balanced', 5, { situation: 0 }],
  ])('reads a volume of 5 or 0 MWh that is %j', async (Situation, size, expected) => {
    const { series } = await load('imbalance_volumes', [
      row(NOON, { ...AREA, 'TotalImbalanceVolume[MWh]': size, Situation, Status: 'Final' }),
    ]);
    const stored = series.map(({ column, values }) => [column, Object.values(values as object)[0]]);
    expect(Object.fromEntries(stored)).toEqual({ ...expected, status: 1 });
  });

  it.each([
    ['Final', 1],
    ['Intermediate', 2],
    ['', 0],
    ['Preliminary', 0],
  ])('stores the status %j as %d', async (Status, code) => {
    const { badRows, series } = await load('imbalance_prices', [
      row(NOON, { ...AREA, 'PositiveImbalancePrice[Currency/MWh]': 1, Currency: 'EUR', Status }),
    ]);
    expect(badRows).toBe(0);
    expect(series.find(({ column }) => column === 'status')).toMatchObject({
      values: { [NOON]: code },
    });
  });
});

describe('a unit filed under its price zone and its control area', () => {
  const unit = (area: 'CTA-1' | 'CTA-2' | 'ZONE', time: string, mw: number | string, more = {}) =>
    row(time, {
      AreaCode: area,
      AreaTypeCode: area === 'ZONE' ? 'BZN' : 'CTA',
      GenerationUnitCode: 'UNIT-1',
      GenerationUnitName: `Name in ${area}`,
      'ActualGenerationOutput[MW]': mw,
      'ActualConsumption[MW]': '',
      ...more,
    });
  const [TEN, ELEVEN, NEXT_DAY] = ['2026-07-07 10:00', '2026-07-07 11:00', '2026-07-08 10:00'];

  it('becomes one series under the zone that has the values of both', async () => {
    const { series } = await load('unit_generation', [
      unit('CTA-1', TEN, 1),
      unit('CTA-1', ELEVEN, 2),
      unit('CTA-1', NEXT_DAY, 3),
      unit('ZONE', TEN, 1),
      unit('ZONE', ELEVEN, '', { 'ActualConsumption[MW]': 8 }),
    ]);
    expect(series).toEqual([
      {
        area: 'ZONE',
        column: 'output',
        item: 'UNIT-1',
        label: 'Name in ZONE',
        minutes: 60,
        values: { [TEN]: 1, [ELEVEN]: 2, [NEXT_DAY]: 3 },
      },
      expect.objectContaining({ area: 'ZONE', column: 'consumption', values: { [ELEVEN]: 8 } }),
    ]);
  });

  it.each([
    ['control area', '2026-07-21 10:00:00', 60],
    ['zone', '2026-07-19 10:00:00', 50],
  ])('takes the newer of two values, here from the %s', async (_from, updated, expected) => {
    const { series } = await load('unit_generation', [
      unit('ZONE', TEN, 50),
      unit('CTA-1', TEN, 60, { 'UpdateTime(UTC)': updated }),
    ]);
    expect(series).toMatchObject([{ area: 'ZONE', values: { [TEN]: expected } }]);
  });

  it('takes the newest of three values', async () => {
    const at = (second: number) => ({ 'UpdateTime(UTC)': `2026-07-20 10:00:0${second}` });
    const { series } = await load('unit_generation', [
      unit('ZONE', TEN, 1, at(1)),
      unit('CTA-1', TEN, 3, at(3)),
      unit('CTA-2', TEN, 2, at(2)),
    ]);
    expect(series).toMatchObject([{ values: { [TEN]: 3 } }]);
  });

  it('stays under a control area when no zone files it, the same one in every file', async () => {
    const copies = [unit('CTA-2', TEN, 1), unit('CTA-1', ELEVEN, 2)];
    for (const rows of [copies, copies.toReversed()]) {
      const { series } = await load('unit_generation', rows);
      expect(series).toMatchObject([{ area: 'CTA-1', values: { [TEN]: 1, [ELEVEN]: 2 } }]);
    }
  });

  it('leaves two units and two resolutions apart', async () => {
    const { series } = await load('unit_generation', [
      unit('ZONE', TEN, 1),
      unit('CTA-1', TEN, 2, { GenerationUnitCode: 'UNIT-2' }),
      unit('CTA-1', TEN, 3, { ResolutionCode: 'PT15M' }),
    ]);
    expect(series.map(({ item, minutes, values }) => [item, minutes, values])).toEqual(
      expect.arrayContaining([
        ['UNIT-1', 60, { [TEN]: 1 }],
        ['UNIT-2', 60, { [TEN]: 2 }],
        ['UNIT-1', 15, { [TEN]: 3 }],
      ]),
    );
    expect(series).toHaveLength(3);
  });

  it('takes the last of its names when it was renamed during the month', async () => {
    const { series } = await load('unit_generation', [
      unit('ZONE', TEN, 1, { GenerationUnitName: 'Before' }),
      unit('ZONE', ELEVEN, 2, { GenerationUnitName: 'After' }),
    ]);
    expect(series).toMatchObject([{ label: 'After', values: { [TEN]: 1, [ELEVEN]: 2 } }]);
  });

  it('keeps its name when a later row leaves it blank', async () => {
    const { series } = await load('unit_generation', [
      unit('ZONE', TEN, 1, { GenerationUnitName: 'Before' }),
      unit('ZONE', ELEVEN, 2, { GenerationUnitName: '' }),
    ]);
    expect(series).toMatchObject([{ label: 'Before', values: { [TEN]: 1, [ELEVEN]: 2 } }]);
  });
});

describe('imbalance rows filed before their interval began', () => {
  const EARLY = '2026-07-01 12:38:20';
  const price = (area: string, time: string, value: number, updated: string) =>
    row(time, {
      AreaCode: area,
      'PositiveImbalancePrice[Currency/MWh]': value,
      Currency: 'EUR',
      Status: 'Final',
      'UpdateTime(UTC)': updated,
    });
  const surplus = async (rows: PublishedRow[]) => {
    const { series } = await load('imbalance_prices', rows);
    return series
      .filter(({ column }) => column === 'surplus')
      .map(({ area, values }) => [area, values]);
  };

  it('are left out with every row filed at the same time, whatever the order', async () => {
    const rows = [
      price('AREA-1', '2026-07-01 11:00', 0, EARLY),
      price('AREA-1', '2026-07-01 13:00', 0, EARLY),
      price('AREA-1', '2026-07-31 23:00', 0, EARLY),
      price('AREA-1', '2026-07-01 10:00', 55, '2026-07-01 11:00:00'),
      price('AREA-1', '2026-07-02 10:00', 66, '2026-07-02 11:00:00'),
    ];
    const settled = { '2026-07-01 10:00': 55, '2026-07-02 10:00': 66 };
    expect(await surplus(rows)).toEqual([['AREA-1', settled]]);
    expect(await surplus(rows.toReversed())).toEqual([['AREA-1', settled]]);
  });

  it("don't touch another area's rows with the same update time", async () => {
    expect(
      await surplus([
        price('AREA-1', '2026-07-01 11:00', 0, EARLY),
        price('AREA-1', '2026-07-01 13:00', 0, EARLY),
        price('AREA-2', '2026-07-01 11:00', 44, EARLY),
      ]),
    ).toEqual([['AREA-2', { '2026-07-01 11:00': 44 }]]);
  });

  it('give way to the figure filed later for the same interval', async () => {
    expect(
      await surplus([
        price('AREA-1', '2026-07-01 13:00', 0, EARLY),
        price('AREA-1', '2026-07-01 13:00', 77, '2026-10-01 08:00:00'),
      ]),
    ).toEqual([['AREA-1', { '2026-07-01 13:00': 77 }]]);
  });

  it('leave nothing of the volume, situation and status filed with them', async () => {
    const { series } = await load('imbalance_volumes', [
      row('2026-07-01 13:00', {
        ...AREA,
        'TotalImbalanceVolume[MWh]': 0,
        Situation: 'Symmetric',
        Status: 'Final',
        'UpdateTime(UTC)': EARLY,
      }),
    ]);
    expect(series).toEqual([]);
  });

  it('are only those updated before the start: one updated at the start counts, and one without a time', async () => {
    expect(
      await surplus([
        price('AREA-1', '2026-07-01 13:00', 1, '2026-07-01 13:00:00'),
        price('AREA-2', '2026-07-01 13:00', 2, '2026-07-01 12:59:59'),
        price('AREA-3', '2026-07-01 13:00', 3, ''),
      ]),
    ).toEqual([
      ['AREA-1', { '2026-07-01 13:00': 1 }],
      ['AREA-3', { '2026-07-01 13:00': 3 }],
    ]);
  });

  it('are a matter of imbalance files alone: a price published the day before counts', async () => {
    const { series } = await load('prices', [
      row(NOON, {
        ...AREA,
        ContractType: 'Day-ahead',
        'Price[Currency/MWh]': 9,
        'UpdateTime(UTC)': '2026-07-06 10:55:07',
      }),
    ]);
    expect(series).toMatchObject([{ values: { [NOON]: 9 } }]);
  });
});
