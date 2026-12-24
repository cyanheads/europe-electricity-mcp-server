/**
 * @fileoverview Reading the cache: which rows a query takes, and what it makes of files that meet.
 * @module tests/services/cache/reader.test
 */

import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openCache } from '@/services/cache/cache-db.js';
import {
  inReadTransaction,
  newestInterval,
  readCapacity,
  readFile,
  readLoadRanges,
  readNotices,
  readSeries,
  readStorageLevels,
  readVersions,
} from '@/services/cache/reader.js';
import type { FileKey, NoticeVersion } from '@/services/types.js';
import { type Seed, type SeedSeries, seedCache } from '../../helpers/seed-cache.js';
import { plain, utc } from '../../helpers/stored-values.js';
import { useTempDir } from '../../helpers/temp-dir.js';

const dir = useTempDir();
let db: DatabaseSync;
const seed = (rows: Seed) => {
  seedCache(join(dir(), 'cache.db'), rows);
  return db;
};
beforeEach(() => {
  db = openCache(join(dir(), 'cache.db'), { reader: true });
});
afterEach(() => {
  db.close();
});

const span = (from: string, to: string) => ({ from: utc(from), to: utc(to) });
const load = (area: string, start: string, values: readonly (number | null)[]): SeedSeries => ({
  dataset: 'load',
  column: 'load',
  area,
  start: `${start.replace(' ', 'T')}Z`,
  minutes: 60,
  values,
});

it('says when a file was stored, and nothing of one that was not', () => {
  seed({ files: [{ dataset: 'load', period: '2026-07', sourceUpdated: 123, duplicates: 4 }] });
  expect(readFile(db, { dataset: 'load', period: '2026-07' })).toEqual({
    id: 1,
    sourceUpdated: 123,
    duplicates: 4,
    loadedAt: utc('2026-12-24'),
  });
  expect(readFile(db, { dataset: 'load', period: '2026-06' })).toBeUndefined();
  expect(readFile(db, { dataset: 'prices', period: '2026-07' })).toBeUndefined();
});

describe('series', () => {
  const read = (from: string, to: string, more = {}) =>
    readSeries(db, { dataset: 'load', columns: ['load'], span: span(from, to), ...more }).map(
      plain,
    );

  it('are joined over the months a span touches, in whole UTC days', () => {
    seed({
      series: [
        load('A', '2026-06-29 23:00', [
          1,
          2,
          ...Array(23).fill(null),
          3,
          ...Array(23).fill(null),
          4,
        ]),
      ],
    });
    // 29 June 23:00, 30 June 00:00, 1 July 00:00 and 2 July 00:00.
    expect(read('2026-06-30 12:00', '2026-07-01 00:01')).toEqual([
      {
        area: 'A',
        column: 'load',
        minutes: 60,
        values: { '2026-06-30 00:00': 2, '2026-07-01 00:00': 3 },
      },
    ]);
  });

  it('end before the end of the span, on a midnight too', () => {
    seed({ series: [load('A', '2026-06-30 23:00', [1, 2])] });
    expect(read('2026-06-30', '2026-07-01')).toMatchObject([{ values: { '2026-06-30 23:00': 1 } }]);
    expect(read('2026-06-29', '2026-06-30')).toEqual([]);
    expect(read('2026-07-01', '2026-07-01')).toEqual([]);
    expect(read('2026-06-30 12:00', '2026-06-30 12:00')).toEqual([]);
    expect(read('2026-07-02', '2026-07-01')).toEqual([]);
  });

  it('come back only for the areas, partners, items and columns asked for', () => {
    const flow = (area: string, partner: string, value: number) =>
      ({
        ...load(area, '2026-07-01 00:00', [value]),
        dataset: 'flows',
        column: 'flow',
        partner,
      }) as const;
    const output = (area: string, item: string, column: 'consumption' | 'output', value: number) =>
      ({
        ...load(area, '2026-07-01 00:00', [value]),
        dataset: 'generation',
        column,
        item,
      }) as const;
    seed({
      series: [
        flow('A', 'B', 1),
        flow('A', 'C', 2),
        flow('B', 'A', 3),
        output('A', 'gas', 'output', 4),
        output('A', 'gas', 'consumption', 5),
        output('A', 'solar', 'output', 6),
        output('B', 'gas', 'output', 7),
      ],
    });
    const day = span('2026-07-01', '2026-07-02');
    const flows = (more: object) =>
      readSeries(db, { dataset: 'flows', columns: ['flow'], span: day, ...more }).map(plain);
    const amounts = (found: Record<string, unknown>[]) =>
      found.flatMap(({ values }) => Object.values(values as object)).sort();
    expect(amounts(flows({}))).toEqual([1, 2, 3]);
    expect(amounts(flows({ areas: ['A'] }))).toEqual([1, 2]);
    expect(amounts(flows({ partners: ['A', 'C'] }))).toEqual([2, 3]);
    expect(amounts(flows({ areas: ['A'], partners: ['B'] }))).toEqual([1]);
    expect(flows({ areas: [] })).toEqual([]);
    const generation = (columns: ('consumption' | 'output')[], more: object) =>
      amounts(readSeries(db, { dataset: 'generation', columns, span: day, ...more }).map(plain));
    expect(generation(['output'], { items: ['gas'] })).toEqual([4, 7]);
    expect(generation(['output', 'consumption'], { items: ['gas'], areas: ['A'] })).toEqual([4, 5]);
    expect(generation(['output'], { items: [] })).toEqual([]);
  });

  it('that change currency or interval inside a span come back one for each', () => {
    const price = (start: string, currency: string, minutes: number, value: number) =>
      ({
        ...load('BG', start, [value]),
        dataset: 'prices',
        column: 'price',
        item: 'day_ahead',
        currency,
        minutes,
      }) as const;
    seed({
      series: [
        price('2026-06-30 00:00', 'BGN', 60, 100),
        price('2026-07-01 00:00', 'EUR', 60, 50),
        price('2026-07-01 00:00', 'EUR', 15, 51),
      ],
    });
    const found = readSeries(db, {
      dataset: 'prices',
      columns: ['price'],
      span: span('2026-06-30', '2026-07-02'),
    });
    const shapes = found
      .map(plain)
      .map(({ currency, minutes, values }) => [currency, minutes, values]);
    expect(shapes).toHaveLength(3);
    expect(shapes).toEqual(
      expect.arrayContaining([
        ['BGN', 60, { '2026-06-30 00:00': 100 }],
        ['EUR', 60, { '2026-07-01 00:00': 50 }],
        ['EUR', 15, { '2026-07-01 00:00': 51 }],
      ]),
    );
  });

  it('take the newest name of a unit renamed between two months', () => {
    const unit = (start: string, label: string) =>
      ({
        ...load('A', start, [1]),
        dataset: 'unit_generation',
        column: 'output',
        item: 'U',
        label,
      }) as const;
    seed({ series: [unit('2026-07-01 00:00', 'After'), unit('2026-06-01 00:00', 'Before')] });
    const found = readSeries(db, {
      dataset: 'unit_generation',
      columns: ['output'],
      span: span('2026-06-01', '2026-08-01'),
    });
    expect(found).toMatchObject([{ label: 'After' }]);
    expect(found[0]?.days.size).toBe(2);
  });
});

describe('the newest interval', () => {
  const months = (...periods: string[]) =>
    periods.map((period): FileKey => ({ dataset: 'load', period }));
  const newest = (areas?: string[], files = months('2026-05', '2026-06', '2026-07')) =>
    Object.fromEntries(
      newestInterval(db, { dataset: 'load', columns: ['load'], ...(areas && { areas }) }, files),
    );

  it('is the last with a value, in whichever file each area has one', () => {
    seed({
      series: [
        load('A', '2026-07-01 10:00', [1, 0, null]),
        load('A', '2026-06-30 10:00', [1]),
        load('B', '2026-05-31 23:00', [-1]),
        { ...load('C', '2026-07-01 00:00', [1, 2]), minutes: 15 },
        load('C', '2026-07-01 00:00', [1]),
      ],
    });
    const expected = {
      A: span('2026-07-01 11:00', '2026-07-01 12:00'),
      B: span('2026-05-31 23:00', '2026-06-01 00:00'),
      C: span('2026-07-01 00:00', '2026-07-01 01:00'),
    };
    expect(newest()).toEqual(expected);
    expect(newest(['A', 'B', 'D'])).toEqual({ A: expected.A, B: expected.B });
    expect(newest([])).toEqual({});
  });

  it('is looked for in the files given and in no other', () => {
    seed({
      series: ['2026-05-01', '2026-06-01', '2026-07-01'].map((day) =>
        load('A', `${day} 10:00`, [1]),
      ),
    });
    const june = { A: span('2026-06-01 10:00', '2026-06-01 11:00') };
    expect(newest(['A'], months('2026-06'))).toEqual(june);
    expect(newest(undefined, months('2026-06', '2026-05'))).toEqual(june);
    // A file of another dataset for July, and one that isn't stored.
    const others: FileKey[] = [{ dataset: 'prices', period: '2026-07' }, ...months('2026-08')];
    expect(newest(['A'], [...months('2026-06'), ...others])).toEqual(june);
    expect(newest(['A'], others)).toEqual({});
  });

  it('passes over a day without a value', () => {
    seed({ series: [load('A', '2026-07-01 10:00', [5])] });
    // A day whose values were all set aside is not stored, but one can be left by a file of placeholders.
    const writer = openCache(join(dir(), 'cache.db'));
    writer
      .prepare('insert into day select series_id, day + 1, ? from day')
      .run(new Uint8Array(new Float64Array(24).fill(Number.NaN).buffer));
    writer.close();
    expect(newest()).toEqual({ A: span('2026-07-01 10:00', '2026-07-01 11:00') });
  });
});

describe('notices', () => {
  const notice = (instance: string, from: string, to: string, more = {}) => ({
    area: 'A',
    dataset: 'generation_outages' as const,
    instance,
    month: '2026-07',
    segments: [[utc(from), utc(to), 100]] as [number, number, number][],
    ...more,
  });
  const read = (more = {}) =>
    readNotices(db, {
      dataset: 'generation_outages',
      month: '2026-07',
      span: span('2026-07-10', '2026-07-12'),
      ...more,
    }).map(({ instance }) => instance);

  it('are those that overlap the span: one that ends at its start or starts at its end does not', () => {
    seed({
      notices: [
        notice('before', '2026-07-08', '2026-07-10'),
        notice('into', '2026-07-08', '2026-07-10 00:01'),
        notice('around', '2026-07-01', '2026-07-31'),
        notice('out of', '2026-07-11 23:59', '2026-07-20'),
        notice('after', '2026-07-12', '2026-07-20'),
        notice('other month', '2026-07-08', '2026-07-20', { month: '2026-08' }),
        notice('other file', '2026-07-08', '2026-07-20', { dataset: 'offshore_grid_outages' }),
      ],
    });
    expect(read()).toEqual(['around', 'into', 'out of']);
  });

  it('are the current and active ones unless others are asked for', () => {
    const all = ['2026-07-01', '2026-07-31'] as const;
    seed({
      notices: [
        notice('active', ...all),
        notice('cancelled', ...all, { status: 'Cancelled' }),
        notice('old', ...all, { current: false }),
        notice('old withdrawn', ...all, { current: false, status: 'Withdrawn' }),
      ],
    });
    expect(read()).toEqual(['active']);
    expect(read({ inactive: true })).toEqual(['active', 'cancelled']);
    expect(read({ superseded: true })).toEqual(['active', 'old']);
    expect(read({ inactive: true, superseded: true })).toHaveLength(4);
  });

  it('have their versions read month by month, apart from those without a change', () => {
    const version = (number: number, mw: number): NoticeVersion => ({
      ...{ comment: '', published: 1, reason: '', repeats: 0, status: 'Active', type: 'Planned' },
      ...{ start: 1, end: 2, version: number },
      segments: [[1, 2, mw]],
    });
    const all = ['2026-07-01', '2026-07-31'] as const;
    seed({
      notices: [
        notice('changed', ...all, { month: '2026-08', history: [version(2, 20), version(3, 30)] }),
        notice('changed', ...all, { history: [version(1, 10), version(2, 21)] }),
        notice('unchanged', ...all),
        notice('not asked for', ...all, { history: [version(1, 1)] }),
      ],
    });
    const read = (months: string[], instances: string[]) =>
      readVersions(db, 'generation_outages', months, instances);
    const found = read(['2026-08', '2026-07'], ['changed', 'unchanged']);
    expect([...found.keys()]).toEqual(['changed']);
    expect(found.get('changed')?.map((one) => [one.version, one.segments[0]?.[2]])).toEqual([
      [1, 10],
      [2, 21],
      [2, 20],
      [3, 30],
    ]);
    expect(read(['2026-08'], ['changed']).get('changed')).toHaveLength(2);
    expect(read([], ['changed']).size).toBe(0);
  });
});

describe('tables', () => {
  it('give installed capacity for the years and areas asked for', () => {
    const row = (area: string, year: number, mw: number) => ({ area, year, mw, fuel: 'gas' });
    seed({
      capacity: [row('B', 2026, 1), row('A', 2026, 2), row('A', 2025, 3), row('A', 2024, 4)],
    });
    expect(readCapacity(db, [2025, 2026]).map(({ mw }) => mw)).toEqual([3, 2, 1]);
    expect(readCapacity(db, [2025, 2026], ['A']).map(({ mw }) => mw)).toEqual([3, 2]);
    expect(readCapacity(db, [2026], [])).toEqual([]);
  });

  it('give reservoir levels by area, week after week across years', () => {
    const row = (area: string, year: number, week: number) => ({ area, year, week, mwh: week });
    seed({
      storage: [row('NO', 2026, 10), row('NO', 2026, 9), row('NO', 2025, 52), row('AT', 2026, 1)],
    });
    const weeks = (areas?: string[]) =>
      readStorageLevels(db, areas).map(({ area, week, year }) => `${area} ${year}-${week}`);
    expect(weeks()).toEqual(['AT 2026-1', 'NO 2025-52', 'NO 2026-9', 'NO 2026-10']);
    expect(weeks(['AT'])).toEqual(['AT 2026-1']);
  });

  const JULY: FileKey = { dataset: 'load_forecast_long', period: '2026-07' };
  const range = (start: string, resolution: string, more = {}) => ({
    ...{ area: 'A', horizon: 'week_ahead', minMw: 1, maxMw: 2, resolution, start: utc(start) },
    ...more,
  });

  it('give the forecast ranges whose day or week overlaps the span', () => {
    seed({
      loadRanges: [
        range('2026-07-08', 'P1D'),
        range('2026-07-09', 'P1D'),
        range('2026-07-10', 'P1D'),
        range('2026-07-02', 'P7D', { area: 'B' }),
        range('2026-07-03', 'P7D', { area: 'B' }),
        range('2026-07-09', 'P1D', { horizon: 'month_ahead' }),
      ],
    });
    const day = span('2026-07-09 00:00', '2026-07-10 00:00');
    const found = readLoadRanges(db, 'week_ahead', day, [JULY]);
    expect(found.map(({ area, start }) => [area, start])).toEqual([
      ['B', utc('2026-07-03')],
      ['A', utc('2026-07-09')],
    ]);
    const noon = span('2026-07-09 12:00', '2026-07-10');
    expect(readLoadRanges(db, 'week_ahead', noon, [JULY], ['B'])).toHaveLength(1);
    // A file that wasn't asked for is not looked in.
    expect(readLoadRanges(db, 'week_ahead', day, [{ ...JULY, period: '2026-06' }])).toEqual([]);
  });

  it('refuse a forecast range of a length that is neither', () => {
    seed({ loadRanges: [range('2026-07-08', 'P1M')] });
    const month = span('2026-07-01', '2026-08-01');
    expect(() => readLoadRanges(db, 'week_ahead', month, [JULY])).toThrow('P1M');
  });
});

describe('a read transaction', () => {
  const count = () => db.prepare('select count(*) n from file').get()?.n;
  const add = (period: string) => seed({ files: [{ dataset: 'load', period }] });

  it('shows one state of the cache throughout, nested reads included', () => {
    add('2026-07');
    inReadTransaction(db, () => {
      expect(count()).toBe(1);
      add('2026-08');
      expect(inReadTransaction(db, count)).toBe(1);
      expect(count()).toBe(1);
    });
    expect(count()).toBe(2);
  });

  it('ends when the read fails', () => {
    const failing = () =>
      inReadTransaction(db, () => {
        throw new Error('no');
      });
    expect(failing).toThrow('no');
    expect(db.isTransaction).toBe(false);
    expect(inReadTransaction(db, count)).toBe(0);
  });
});
