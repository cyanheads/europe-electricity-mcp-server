/**
 * @fileoverview Which files exist upstream, under which name, and how long an answer to that is trusted.
 * @module tests/services/entsoe/export-log.test
 */

import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuth } from '@/services/entsoe/auth.js';
import { createFileLibrary, createPost } from '@/services/entsoe/client.js';
import {
  createUpstreamFiles,
  parseExportLog,
  type UpstreamFiles,
} from '@/services/entsoe/export-log.js';
import type { FileKey } from '@/services/types.js';
import { runClock, useFakeClock } from '../../helpers/clock.js';
import { ACCOUNT } from '../../helpers/fake-platform.js';
import { utc } from '../../helpers/stored-values.js';
import { useTempDir } from '../../helpers/temp-dir.js';
import { useFakePlatform } from '../../helpers/use-fake-platform.js';

const HEADER = 'file_name\tyear\tmonth\tmax_update_time(UTC)\texport_time(UTC)';
const EXPORTED = '24-12-2026 04:07:32';

describe('the export log', () => {
  /** Eleven lines of the log of 24 December 2026. */
  const REAL = readFileSync(
    new URL('../../fixtures/upstream/export-log.tsv', import.meta.url),
    'utf8',
  );
  const seen = (tsv: string) =>
    parseExportLog(tsv).map(({ exported, file, filename, folder }) => [
      `${file.dataset} ${file.period}`,
      folder,
      filename,
      new Date(exported * 1000).toISOString().slice(0, 19),
    ]);

  it.each([
    ['CRLF', '\r\n'],
    ['LF', '\n'],
  ])('gives the files of the datasets this server reads and no others (%s)', (_name, eol) => {
    const sorted = seen(REAL.replaceAll('\n', eol)).sort();
    expect(sorted).toEqual([
      [
        'generation 2026-12',
        'AggregatedGenerationPerType_16.1.B_C_r3',
        '2026_12_AggregatedGenerationPerType_16.1.B_C_r3.csv',
        '2026-12-24T04:03:07',
      ],
      [
        'hydro_storage 2016',
        'AggregatedFillingRateOfWaterReservoirsAndHydroStoragePlants_16.1.D_r3',
        '2016_AggregatedFillingRateOfWaterReservoirsAndHydroStoragePlants_16.1.D_r3.csv',
        '2026-02-10T08:53:53',
      ],
      [
        'installed_capacity all',
        'InstalledGenerationCapacityAggregated_14.1.A_r3',
        'InstalledGenerationCapacityAggregated_14.1.A_r3.csv',
        '2026-12-23T14:54:54',
      ],
      [
        'net_positions 2026-12',
        'CommercialSchedulesNetPositions_12.1.F_r3.1',
        '2026_12_CommercialSchedulesNetPositions_12.1.F_r3.1.csv',
        '2026-12-24T04:10:16',
      ],
      [
        'prices 2026-12',
        'EnergyPrices_12.1.D_r3.1',
        '2026_12_EnergyPrices_12.1.D_r3.1.csv',
        '2026-12-24T04:07:32',
      ],
      [
        'schedules 2026-12',
        'CommercialSchedules_12.1.F_r3.1',
        '2026_12_CommercialSchedules_12.1.F_r3.1.csv',
        '2026-12-24T04:10:05',
      ],
      [
        'transmission_asset_outages 2026-12',
        'UnavailabilityInTheTransmissionGridAffectedAssets_10.1.A_B_r3',
        '2026_12_UnavailabilityInTheTransmissionGridAffectedAssets_10.1.A_B_r3.csv',
        '2026-12-23T14:36:31',
      ],
      [
        'transmission_outages 2026-12',
        'UnavailabilityInTheTransmissionGrid_10.1.A_B_r3.1',
        '2026_12_UnavailabilityInTheTransmissionGrid_10.1.A_B_r3.1.csv',
        '2026-12-23T19:43:36',
      ],
    ]);
  });

  const logOf = (...names: string[]) =>
    [HEADER, ...names.map((name) => `${name}\t\t\t${EXPORTED}\t${EXPORTED}`)].join('\r\n');
  const filenames = (...names: string[]) =>
    parseExportLog(logOf(...names)).map(({ filename }) => filename);

  it('maps the combined 17.1.B_C publication to its own monthly reserve file', () => {
    const folder = 'AmountAndPricesPaidOfBalancingReservesUnderContract_17.1.B_C_r3.1';
    expect(seen(logOf(`2026_12_${folder}`))).toEqual([
      ['contracted_reserves 2026-12', folder, `2026_12_${folder}.csv`, '2026-12-24T04:07:32'],
    ]);
  });

  it('takes the highest revision of a file, read as numbers, whichever is listed first', () => {
    const revisions = ['r3', 'r3.9', 'r3.10', 'r3.2'].map(
      (r) => `2026_12_EnergyPrices_12.1.D_${r}`,
    );
    const highest = ['2026_12_EnergyPrices_12.1.D_r3.10.csv'];
    expect(filenames(...revisions)).toEqual(highest);
    expect(filenames(...revisions.toReversed())).toEqual(highest);
    expect(filenames('2026_12_EnergyPrices_12.1.D_r4', revisions[1] ?? '')).toEqual([
      '2026_12_EnergyPrices_12.1.D_r4.csv',
    ]);
  });

  it('takes the highest revision month by month', () => {
    expect(
      filenames('2026_11_EnergyPrices_12.1.D_r3', '2026_12_EnergyPrices_12.1.D_r3.1'),
    ).toHaveLength(2);
  });

  it.each([
    ['of a dataset by month that names no month', '2026_EnergyPrices_12.1.D_r3.1'],
    ['of a dataset by month that names no year', 'EnergyPrices_12.1.D_r3.1'],
    [
      'of a dataset by year that names a month',
      '2026_01_AggregatedFillingRateOfWaterReservoirsAndHydroStoragePlants_16.1.D_r3',
    ],
    ['under another number', '2026_12_EnergyPrices_12.1.E_r3.1'],
    ['with something after the revision', '2026_12_EnergyPrices_12.1.D_r3.1_old'],
    ['with an ending', '2026_12_EnergyPrices_12.1.D_r3.1.csv'],
    ['without a revision', '2026_12_EnergyPrices_12.1.D'],
  ])('leaves out a name %s', (_what, name) => {
    expect(filenames(name, '2026_12_ActualTotalLoad_6.1.A_r3')).toEqual([
      '2026_12_ActualTotalLoad_6.1.A_r3.csv',
    ]);
  });

  it('finds its columns by name', () => {
    const line = `${EXPORTED}\tnew\t2026_12_EnergyPrices_12.1.D_r3.1\t01-01-2026 00:00:00`;
    const tsv = `export_time(UTC) \tnote\tfile_name\tmax_update_time(UTC)\n${line}\n`;
    expect(parseExportLog(tsv)).toMatchObject([{ exported: utc('2026-12-24 04:07') + 32 }]);
  });

  it('leaves out a line whose export time cannot be read', () => {
    const good = logOf('2026_12_EnergyPrices_12.1.D_r3.1');
    const bad = ['2026-11-24 04:07:32', '24-11-2026', '24-13-2026 04:07:32', ''].map(
      (time) => `2026_11_EnergyPrices_12.1.D_r3.1\t2026\t11\t${EXPORTED}\t${time}`,
    );
    expect(parseExportLog([good, ...bad].join('\r\n'))).toHaveLength(1);
  });

  it.each([
    ['is empty', ''],
    ['has no lines', HEADER],
    [
      'has lost its export time',
      logOf('2026_12_EnergyPrices_12.1.D_r3.1').replace('export_time', 'x'),
    ],
    ['has lost its names', logOf('2026_12_EnergyPrices_12.1.D_r3.1').replace('file_name', 'x')],
    ['lists none of the files this server reads', logOf('2026_12_Fallbacks_IF_r3.1')],
  ])('counts as changed when it %s', (_what, tsv) => {
    expect(() => parseExportLog(tsv)).toThrow(
      expect.objectContaining({
        data: { reason: 'upstream_format_changed', retryable: false },
      }),
    );
  });
});

describe('looking a file up', () => {
  const platform = useFakePlatform();
  const dir = useTempDir();
  useFakeClock('2026-12-24T06:00:00Z');
  const PRICES: FileKey = { dataset: 'prices', period: '2026-12' };
  const UNITS: FileKey = { dataset: 'units', period: 'all' };
  const SECOND = 1000;

  let files: UpstreamFiles;
  beforeEach(() => {
    const post = createPost(new AbortController().signal);
    const library = createFileLibrary(createAuth(ACCOUNT, post), post);
    files = createUpstreamFiles(library, dir, () => Math.floor(Date.now() / 1000));
    platform().publish('2026_12_EnergyPrices_12.1.D_r3.1', '', '2026-12-24T04:07:32Z');
    platform().publish('ProductionAndGenerationUnits_r3.1', '', '2026-12-24T02:47:32Z');
  });

  it('tells a file that is there from one that is not', async () => {
    expect(await files.find(PRICES)).toEqual({
      exported: utc('2026-12-24 04:07') + 32,
      file: PRICES,
      filename: '2026_12_EnergyPrices_12.1.D_r3.1.csv',
      folder: 'EnergyPrices_12.1.D_r3.1',
    });
    expect(await files.find({ dataset: 'prices', period: '2026-11' })).toBeUndefined();
    expect(await files.find({ dataset: 'load', period: '2026-12' })).toBeUndefined();
  });

  it('reads the log once for all who ask, and again after 10 minutes', async () => {
    await Promise.all([files.find(PRICES), files.find(PRICES)]);
    platform().publish('2026_12_EnergyPrices_12.1.D_r3.1', '', '2026-12-24T06:05:00Z');
    await vi.advanceTimersByTimeAsync(599 * SECOND);
    expect(await files.find(PRICES)).toMatchObject({ exported: utc('2026-12-24 04:07') + 32 });
    expect(platform().count('log')).toBe(1);
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(await files.find(PRICES)).toMatchObject({ exported: utc('2026-12-24 06:05') });
    expect(platform().count('log')).toBe(2);
  });

  it('remembers for a minute that the log could not be read', async () => {
    platform().answer('log', () => new Response('', { status: 500 }));
    const { result } = await runClock(files.find(PRICES));
    expect(result).toMatchObject({ reason: { data: { reason: 'upstream_unavailable' } } });
    platform().answer('log', undefined);
    await vi.advanceTimersByTimeAsync(59 * SECOND);
    await expect(files.find(PRICES)).rejects.toMatchObject({
      data: { reason: 'upstream_unavailable' },
    });
    expect(platform().count('log')).toBe(2);
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(await files.find(PRICES)).toBeDefined();
  });

  it('leaves it to the rate limit itself when the log can be asked for again', async () => {
    platform().answer('log', () => new Response('', { status: 429 }));
    await expect(files.find(PRICES)).rejects.toMatchObject({ data: { retryAfter: 600 } });
    await vi.advanceTimersByTimeAsync(30 * SECOND);
    await expect(files.find(PRICES)).rejects.toMatchObject({ data: { retryAfter: 570 } });
    expect(platform().count('log')).toBe(1);
  });

  it('finds the unit registry in its own folder, looked at once a day', async () => {
    expect(await files.find(UNITS)).toEqual({
      exported: utc('2026-12-24 02:47') + 32,
      file: UNITS,
      filename: 'ProductionAndGenerationUnits_r3.1.csv',
      folder: 'ProductionAndGenerationUnits_r3.1',
    });
    expect(platform().requests).toEqual(['login', 'list ProductionAndGenerationUnits_r3.1']);
    await vi.advanceTimersByTimeAsync(86_399 * SECOND);
    await files.find(UNITS);
    expect(platform().count('list')).toBe(1);
    await vi.advanceTimersByTimeAsync(SECOND);
    await files.find(UNITS);
    expect(platform().count('list')).toBe(2);
  });
});

describe('a unit registry that moved to a new revision', () => {
  const platform = useFakePlatform();
  const dir = useTempDir();
  useFakeClock('2026-12-24T06:00:00Z');
  const UNITS: FileKey = { dataset: 'units', period: 'all' };
  const create = () => {
    const post = createPost(new AbortController().signal);
    const library = createFileLibrary(createAuth(ACCOUNT, post), post);
    return createUpstreamFiles(library, dir, () => Math.floor(Date.now() / 1000));
  };

  it('is looked for by title in the root, and then where it was found', async () => {
    platform().publish('ProductionAndGenerationUnits_r3.2', '', '2026-12-24T02:47:32Z');
    platform().publish('2026_12_EnergyPrices_12.1.D_r3.1', '', '2026-12-24T04:07:32Z');
    const files = create();
    expect(await files.find(UNITS)).toMatchObject({
      filename: 'ProductionAndGenerationUnits_r3.2.csv',
      folder: 'ProductionAndGenerationUnits_r3.2',
    });
    const [old, root, moved] = [
      'list ProductionAndGenerationUnits_r3.1',
      'list',
      'list ProductionAndGenerationUnits_r3.2',
    ];
    expect(platform().requests.slice(1)).toEqual([old, root, moved]);
    await vi.advanceTimersByTimeAsync(86_400_000);
    await files.find(UNITS);
    expect(platform().requests.filter((name) => name.startsWith('list'))).toEqual([
      old,
      root,
      moved,
      moved,
    ]);
  });

  it('is absent when the root has none', async () => {
    platform().publish('2026_12_EnergyPrices_12.1.D_r3.1', '', '2026-12-24T04:07:32Z');
    expect(await create().find(UNITS)).toBeUndefined();
  });

  it('is not looked for when its folder fails for another reason', async () => {
    platform().answer('list', () => new Response('', { status: 403 }));
    await expect(create().find(UNITS)).rejects.toMatchObject({ data: { status: 403 } });
    expect(platform().count('list')).toBe(1);
  });
});
