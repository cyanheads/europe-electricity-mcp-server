/**
 * @fileoverview Replacing a stored file: all of it or nothing, and what the caller is told.
 * @module tests/services/cache/load-file.test
 */

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openCache } from '@/services/cache/cache-db.js';
import { readFile, readSeries } from '@/services/cache/reader.js';
import type { DatasetId } from '@/services/types.js';
import { loadText } from '../../helpers/load-text.js';
import { publishedColumns, publishedText, zipOf } from '../../helpers/published-files.js';
import { utc, valuesOf } from '../../helpers/stored-values.js';
import { useTempDir } from '../../helpers/temp-dir.js';

const dir = useTempDir();
const FILE = { dataset: 'load', period: '2026-07' } as const;

/** A load file with one value per area. */
const loadFileOf = (areas: Readonly<Record<string, number>>, opts = {}) =>
  publishedText(
    'load',
    Object.entries(areas).map(([AreaCode, mw]) => ({
      'DateTime(UTC)': '2026-07-07 12:00:00',
      ResolutionCode: 'PT60M',
      AreaCode,
      'TotalLoad[MW]': mw,
      'UpdateTime(UTC)': '2026-07-07 13:00:00',
    })),
    opts,
  );

/** The stored file with its values by area, or undefined. */
function stored() {
  const db = openCache(join(dir(), 'cache.db'), { reader: true });
  try {
    const file = readFile(db, FILE);
    if (!file) return;
    const span = { from: utc('2026-07-01'), to: utc('2026-08-01') };
    const series = readSeries(db, { dataset: 'load', columns: ['load'], span });
    const values = series.map((one) => [one.area, Object.values(valuesOf(one))]);
    return { sourceUpdated: file.sourceUpdated, values: Object.fromEntries(values) };
  } finally {
    db.close();
  }
}

describe('columns', () => {
  it('are found by name, in any order and among ones this version does not know', async () => {
    const columns = [...publishedColumns('load').toReversed(), 'Quality'];
    const reply = await loadText(dir(), FILE, loadFileOf({ 'AREA-1': 704 }, { columns }));
    expect(reply).toMatchObject({ kind: 'loaded', rows: 1, badRows: 0 });
    expect(stored()?.values).toEqual({ 'AREA-1': [704] });
  });

  /** The columns of `docs/design.md` § Datasets besides the ones every series or notice file needs. */
  const SERIES = ['DateTime(UTC)', 'ResolutionCode', 'UpdateTime(UTC)'];
  const NOTICE = [
    ...['InstanceCode', 'Version', 'OldVersion', 'StartOutage(UTC)', 'EndOutage(UTC)', 'Status'],
    ...['StartTimeSeries(UTC)', 'EndTimeSeries(UTC)', 'Reason', 'Comment', 'UpdateTime(UTC)'],
    'VersionPublicationTimestamp(UTC)',
  ];
  const ASSET = ['AssetCode', 'AssetName', 'AssetType'];
  const NEEDED: Readonly<Record<DatasetId, readonly string[]>> = {
    contracted_reserves: publishedColumns('contracted_reserves').filter(
      (name) => !/DisplayName|MapCode|AreaTypeCode/.test(name),
    ),
    prices: [...SERIES, 'AreaCode', 'ContractType', 'Sequence', 'Price[Currency/MWh]', 'Currency'],
    load: [...SERIES, 'AreaCode', 'TotalLoad[MW]'],
    load_forecast: [...SERIES, 'AreaCode', 'TotalLoad[MW]'],
    load_forecast_long: [
      ...[...SERIES, 'AreaCode', 'ContractType'],
      ...['MinimumLoadForecast[MW]', 'MaximumLoadForecast[MW]'],
    ],
    wind_solar_forecast: [
      ...[...SERIES, 'AreaCode', 'ProductionType', 'DayAheadGenerationForecast[MW]'],
      ...['IntradayGenerationForecast[MW]', 'CurrentGenerationForecast[MW]'],
    ],
    generation: [
      ...[...SERIES, 'AreaCode', 'ProductionType'],
      ...['ActualGenerationOutput[MW]', 'ActualConsumption[MW]'],
    ],
    installed_capacity: [
      ...['Year', 'AreaCode', 'ProductionType', 'AggregatedInstalledCapacity[MW]'],
      'UpdateTime(UTC)',
    ],
    units: publishedColumns('units').filter((name) => !/DisplayName|MapCode/.test(name)),
    unit_generation: [
      ...[...SERIES, 'AreaCode', 'AreaTypeCode', 'GenerationUnitCode', 'GenerationUnitName'],
      ...['ActualGenerationOutput[MW]', 'ActualConsumption[MW]'],
    ],
    flows: [...SERIES, 'OutAreaCode', 'InAreaCode', 'Flow[MW]'],
    schedules: [
      ...[...SERIES, 'OutAreaCode', 'InAreaCode', 'DayAheadCapacity[MW]', 'TotalCapacity[MW]'],
    ],
    net_positions: [
      ...[...SERIES, 'AreaCode', 'DayAheadCapacity[MW]', 'TotalCapacity[MW]'],
      ...['DayAheadSchedulesDirection', 'TotalSchedulesDirection'],
    ],
    offered_capacity: [...SERIES, 'ContractType', 'OutAreaCode', 'InAreaCode', 'Capacity[MW]'],
    generation_outages: [
      ...[...NOTICE, ...ASSET, 'Type', 'AreaCode', 'AreaTypeCode', 'ProductionType'],
      'AvailableCapacity[MW]',
    ],
    transmission_outages: [
      ...[...NOTICE, 'Type', 'OutAreaCode', 'OutAreaTypeCode', 'InAreaCode', 'InAreaTypeCode'],
      ...['AssetsCodes', 'AssetsNames', 'AssetsTypes', 'NewNTC[MW]'],
    ],
    transmission_asset_outages: [
      ...[...NOTICE, ...ASSET, 'Type', 'AreaCodes', 'AreaTypeCodes'],
      ...['InstalledCapacity[MW]', 'AvailableCapacity[MW]'],
    ],
    offshore_grid_outages: [
      ...[...NOTICE, ...ASSET, 'AreaCode', 'AreaTypeCode', 'WindPowerFedIn[MW]'],
      'InstalledWindPowerGenerationCapacity[MW]',
    ],
    imbalance_prices: [
      ...[...SERIES, 'AreaCode', 'Currency', 'Status', 'PositiveImbalancePrice[Currency/MWh]'],
      ...['PositiveScarcity[Currency/MWh]', 'PositiveIncentive[Currency/MWh]'],
      ...['PositiveFinancialNeutrality[Currency/MWh]', 'NegativeImbalancePrice[Currency/MWh]'],
      ...['NegativeScarcity[Currency/MWh]', 'NegativeIncentive[Currency/MWh]'],
      'NegativeFinancialNeutrality[Currency/MWh]',
    ],
    imbalance_volumes: [...SERIES, 'AreaCode', 'TotalImbalanceVolume[MWh]', 'Situation', 'Status'],
    hydro_storage: ['Year', 'Week', 'AreaCode', 'StoredEnergy[MWh]', 'UpdateTime(UTC)'],
  };

  it.each(Object.keys(NEEDED) as DatasetId[])(
    'of %s that are read are each asked for by name, and the others can go',
    async (dataset) => {
      const file = { dataset, period: '2026-07' };
      const needed = NEEDED[dataset];
      const without = await Promise.all(
        needed.map((missing) => {
          const columns = publishedColumns(dataset).filter((name) => name.trim() !== missing);
          return loadText(dir(), file, publishedText(dataset, [], { columns }));
        }),
      );
      expect(without).toEqual(
        needed.map((missing) => ({
          kind: 'failed',
          cause: 'format_changed',
          message: `The column "${missing}" is missing.`,
        })),
      );
      const enough = await loadText(dir(), file, publishedText(dataset, [], { columns: needed }));
      expect(enough).toMatchObject({ kind: 'loaded', rows: 0, badRows: 0 });
    },
  );
});

describe('a file that replaces another', () => {
  it('leaves nothing of it', async () => {
    await loadText(dir(), FILE, loadFileOf({ 'AREA-1': 1, 'AREA-2': 2 }), { sourceUpdated: 100 });
    await loadText(dir(), FILE, loadFileOf({ 'AREA-2': 3 }), { sourceUpdated: 200 });
    expect(stored()).toEqual({ sourceUpdated: 200, values: { 'AREA-2': [3] } });
    const db = openCache(join(dir(), 'cache.db'), { reader: true });
    const count = (table: string) => db.prepare(`select count(*) n from ${table}`).get()?.n;
    expect(['file', 'series', 'day'].map(count)).toEqual([1, 1, 1]);
    db.close();
  });

  it('can be empty: a month whose first rows are still to come', async () => {
    await loadText(dir(), FILE, loadFileOf({ 'AREA-1': 1 }));
    expect(await loadText(dir(), FILE, loadFileOf({}), { sourceUpdated: 200 })).toMatchObject({
      kind: 'loaded',
      rows: 0,
    });
    expect(stored()).toEqual({ sourceUpdated: 200, values: {} });
  });

  const good = zipOf(loadFileOf({ 'AREA-1': 9 }));
  const damaged = Buffer.from(good);
  damaged.fill(0, 60, 70);
  it.each<[string, string, string | Uint8Array]>([
    ['cut short', 'bad_download', good.subarray(0, -30)],
    ['damaged', 'bad_download', damaged],
    ['empty', 'bad_download', new Uint8Array()],
    ['no zip', 'bad_download', Buffer.from('<html>Down for maintenance, back soon</html>')],
    ['a zip of something else', 'format_changed', '{"error": "not found"}'],
    ['a zip of an empty text', 'format_changed', ''],
    ['of another dataset', 'format_changed', publishedText('flows', [])],
    ['without one readable row', 'format_changed', loadFileOf({ '': 1, ' ': 2 })],
  ])('leaves it in place when it is %s', async (_name, cause, content) => {
    await loadText(dir(), FILE, loadFileOf({ 'AREA-1': 1 }), { sourceUpdated: 100 });
    const reply = await loadText(dir(), FILE, content, { sourceUpdated: 200 });
    expect(reply).toMatchObject({ kind: 'failed', cause });
    expect(stored()).toEqual({ sourceUpdated: 100, values: { 'AREA-1': [1] } });
  });

  it('says how many rows were unreadable when all were', async () => {
    expect(await loadText(dir(), FILE, loadFileOf({ '': 1, ' ': 2 }))).toMatchObject({
      message: 'None of the 2 rows could be read.',
    });
  });

  it('is called a bad download when damage reached its header', async () => {
    // The data unpacks, but not to what the checksum was made of.
    const zip = zipOf('no such column\r\n');
    zip.writeUInt32LE(1, zip.length - 22 - 'file.csv'.length - 46 + 16);
    expect(await loadText(dir(), FILE, zip)).toMatchObject({ cause: 'bad_download' });
  });

  it('counts the rows it leaves out', async () => {
    const reply = await loadText(dir(), FILE, loadFileOf({ 'AREA-1': 1, '': 2, 'AREA-3': 3 }));
    expect(reply).toEqual({ kind: 'loaded', rows: 2, badRows: 1, duplicates: 0, evicted: [] });
  });
});

describe('the cache itself', () => {
  it('failing is no fault of the file', async () => {
    const db = join(dir(), 'a-directory');
    mkdirSync(db);
    const reply = await loadText(dir(), FILE, loadFileOf({ 'AREA-1': 1 }), { db });
    expect(reply).toMatchObject({ kind: 'failed', cause: 'cache_error' });
  });

  it('keeps the old copy when storing the new one fails halfway', async () => {
    await loadText(dir(), FILE, loadFileOf({ 'AREA-1': 1 }), { sourceUpdated: 100 });
    const db = openCache(join(dir(), 'cache.db'));
    db.exec(
      `create trigger full before insert on day begin select raise(abort, 'disk is full'); end`,
    );
    db.close();
    const reply = await loadText(dir(), FILE, loadFileOf({ 'AREA-1': 2 }), { sourceUpdated: 200 });
    expect(reply).toEqual({ kind: 'failed', cause: 'cache_error', message: 'disk is full' });
    expect(stored()).toEqual({ sourceUpdated: 100, values: { 'AREA-1': [1] } });
  });
});
