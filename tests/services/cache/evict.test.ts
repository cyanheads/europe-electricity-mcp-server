/**
 * @fileoverview Which stored files go when the cache is over its limit, and which never do.
 * @module tests/services/cache/evict.test
 */

import { statSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { openCache } from '@/services/cache/cache-db.js';
import { evict } from '@/services/cache/evict.js';
import type { FileKey } from '@/services/types.js';
import { type Seed, seedCache } from '../../helpers/seed-cache.js';
import { utc } from '../../helpers/stored-values.js';
import { useTempDir } from '../../helpers/temp-dir.js';

const dir = useTempDir();
const MB = 1024 * 1024;
const load = (period: string): FileKey => ({ dataset: 'load', period });

/** Seeds the cache and hands it to `use`. The `n`th of the files in `lastUsed` was last read at second `n`. */
function withCache<T>(seed: Seed, lastUsed: readonly FileKey[], use: (db: DatabaseSync) => T): T {
  const path = join(dir(), 'cache.db');
  seedCache(path, seed);
  const db = openCache(path);
  try {
    const mark = db.prepare('update file set last_used = ? where dataset = ? and period = ?');
    for (const [n, { dataset, period }] of lastUsed.entries()) mark.run(n, dataset, period);
    return use(db);
  } finally {
    db.close();
  }
}

const filesIn = (db: DatabaseSync) =>
  db
    .prepare('select dataset, period from file order by dataset, period')
    .all()
    .map(({ dataset, period }) => `${dataset} ${period}`);

describe('what can go', () => {
  // A limit of 0 MB lets everything go that may.
  const drop = (now: string, files: readonly FileKey[], keep: readonly FileKey[] = []) =>
    withCache({ files }, files, (db) => {
      evict(db, { cacheMaxMb: 0, keep, now: utc(now) });
      return filesIn(db);
    });

  it('is a month before the previous one', async () => {
    const files = ['2026-10', '2026-11', '2026-12', '2027-01'].map(load);
    expect(drop('2026-12-31 23:59', files)).toEqual([
      'load 2026-11',
      'load 2026-12',
      'load 2027-01',
    ]);
  });

  it('is told by the UTC month, across a new year too', () => {
    expect(drop('2027-01-01 00:00', ['2026-11', '2026-12'].map(load))).toEqual(['load 2026-12']);
  });

  it('is a year that ended before the previous month', () => {
    const files = ['2024', '2025', '2026'].map((period) => ({
      dataset: 'hydro_storage' as const,
      period,
    }));
    expect(drop('2026-01-31 12:00', files)).toEqual(['hydro_storage 2025', 'hydro_storage 2026']);
    // The same files, one month later.
    const later = withCache({}, [], (db) => {
      evict(db, { cacheMaxMb: 0, keep: [], now: utc('2026-02-01 00:00') });
      return filesIn(db);
    });
    expect(later).toEqual(['hydro_storage 2026']);
  });

  it('is never a dataset kept in one file', () => {
    const files: FileKey[] = [
      { dataset: 'units', period: 'all' },
      { dataset: 'installed_capacity', period: 'all' },
    ];
    expect(drop('2030-01-01 00:00', files)).toEqual(['installed_capacity all', 'units all']);
  });

  it('is not a file in use, told by dataset and period', () => {
    const files: FileKey[] = [
      load('2026-01'),
      load('2026-02'),
      { dataset: 'prices', period: '2026-01' },
    ];
    expect(drop('2026-12-24 06:00', files, [load('2026-01')])).toEqual(['load 2026-01']);
  });
});

describe('how much goes', () => {
  /** A month of 15-minute values for enough areas to take about 2 MB. */
  const month = (period: string) => ({
    dataset: 'load' as const,
    column: 'load' as const,
    minutes: 15,
    start: `${period}-01T00:00Z`,
    values: Array.from({ length: 28 * 96 }, (_, i) => i),
  });
  const months = ['2026-01', '2026-02', '2026-03', '2026-04'];
  const seed: Seed = {
    series: months.flatMap((period) =>
      Array.from({ length: 80 }, (_, n) => ({ ...month(period), area: `AREA-${n}` })),
    ),
  };
  const used = (db: DatabaseSync) => {
    const pragma = (name: string) => Number(db.prepare(`pragma ${name}`).get()?.[name]);
    return (pragma('page_count') - pragma('freelist_count')) * pragma('page_size');
  };
  const NOW = utc('2026-12-24 06:00');

  it('is the files read longest ago, until the rest fits, and the disk gets its space back', () => {
    const lastUsed = ['2026-03', '2026-01', '2026-04', '2026-02'].map(load);
    withCache(seed, lastUsed, (db) => {
      const before = used(db);
      expect(before).toBeGreaterThan(6 * MB);
      // Room for two of the four files.
      const cacheMaxMb = before / MB / 2 + 0.2;
      expect(evict(db, { cacheMaxMb, keep: [], now: NOW })).toEqual(
        ['2026-03', '2026-01'].map(load),
      );
      expect(filesIn(db)).toEqual(['load 2026-02', 'load 2026-04']);
      expect(used(db)).toBeLessThanOrEqual(cacheMaxMb * MB);
      db.exec('pragma wal_checkpoint(truncate)');
      expect(statSync(join(dir(), 'cache.db')).size).toBeLessThan(before * 0.6);
      expect(db.prepare('select count(*) n from day').get()?.n).toBe(2 * 80 * 28);
    });
  });

  it('is nothing at the limit exactly, and one file at a byte less', () => {
    withCache(seed, months.map(load), (db) => {
      const limit = used(db) / MB;
      expect(evict(db, { cacheMaxMb: limit, keep: [], now: NOW })).toEqual([]);
      expect(evict(db, { cacheMaxMb: limit - 1 / MB, keep: [], now: NOW })).toEqual([
        load('2026-01'),
      ]);
    });
  });

  it('is what lies behind the files in use when those were read longest ago', () => {
    withCache(seed, months.map(load), (db) => {
      const cacheMaxMb = used(db) / MB - 0.5;
      const keep = [load('2026-01'), load('2026-02')];
      expect(evict(db, { cacheMaxMb, keep, now: NOW })).toEqual([load('2026-03')]);
    });
  });
});

it('takes the rows of every table with a file and leaves those of the others', () => {
  const notice = {
    area: 'A',
    dataset: 'generation_outages' as const,
    instance: 'N',
    segments: [[0, 1, 2]] as [number, number, number][],
  };
  const seed: Seed = {
    files: [
      { dataset: 'contracted_reserves', period: '2026-01' },
      { dataset: 'contracted_reserves', period: '2026-12' },
    ],
    notices: [
      { ...notice, month: '2026-01' },
      { ...notice, month: '2026-12' },
    ],
    loadRanges: ['2026-01-05', '2026-12-05'].map((day) => ({
      ...{ area: 'A', horizon: 'week_ahead', resolution: 'P1D', minMw: 1, maxMw: 2 },
      start: utc(day),
    })),
    storage: [2020, 2026].map((year) => ({ area: 'A', year, week: 1, mwh: 1 })),
    series: (['2026-01', '2026-12'] as const).map((period) => ({
      ...({ area: 'A', column: 'load', dataset: 'load', minutes: 60, values: [1] } as const),
      start: `${period}-01T00:00Z`,
    })),
  };
  withCache(seed, [], (db) => {
    db.exec(`insert into reserve(file_id, area, instance, resolution, first_start, last_start, periods)
      select id, 'A', period, 'PT15M', 0, 0, '[[0,1,2,null]]' from file where dataset='contracted_reserves'`);
    expect(evict(db, { cacheMaxMb: 0, keep: [], now: utc('2026-12-24') })).toHaveLength(5);
    const counts = ['notice', 'load_range', 'storage_level', 'series', 'day', 'reserve'].map(
      (table) => db.prepare(`select count(*) n from ${table}`).get()?.n,
    );
    expect(counts).toEqual([1, 1, 1, 1, 1, 1]);
    expect(db.prepare('select instance from reserve').get()?.instance).toBe('2026-12');
    expect(filesIn(db)).toHaveLength(5);
  });
});
