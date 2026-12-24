/**
 * @fileoverview How a tool call loads files, holds them while it reads, and starts over when one disappears.
 * @module tests/services/cache/serve-call.test
 */

import type { DatabaseSync } from 'node:sqlite';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { disposeServices, initServices } from '@/services/app-services.js';
import { openCache } from '@/services/cache/cache-db.js';
import { deleteFile } from '@/services/cache/evict.js';
import { readFile, readSeries } from '@/services/cache/reader.js';
import { newestPublished, withFiles, withOptionalFiles } from '@/services/cache/serve-call.js';
import type { FileKey } from '@/services/types.js';
import { createUnitIndex } from '@/services/units/registry.js';
import { runClock, until, useFakeClock } from '../../helpers/clock.js';
import { type LoaderRig, openLoaderRig } from '../../helpers/in-process-loader.js';
import { publishedText } from '../../helpers/published-files.js';
import { utc, valuesOf } from '../../helpers/stored-values.js';
import { useTempDir } from '../../helpers/temp-dir.js';
import { useFakePlatform } from '../../helpers/use-fake-platform.js';

const platform = useFakePlatform();
const dir = useTempDir();
useFakeClock('2026-12-24T06:00:00Z');

let rig: LoaderRig;
beforeEach(() => {
  rig = openLoaderRig(dir());
  initServices({
    canvas: undefined,
    db: () => rig.db,
    dispose: () => rig.close(),
    knownIssues: { list: async () => [] },
    loader: rig.create({ cacheMaxMb: 0 }),
    now: rig.now,
    units: () => createUnitIndex([]),
  });
});
afterEach(async () => {
  await disposeServices();
});

const load = (period: string): FileKey => ({ dataset: 'load', period });
const DECEMBER = load('2026-12');

/** Publishes a month of load from `[area, start, MW]` rows. */
function publish(period: string, ...rows: (readonly [string, string, number])[]): void {
  const text = publishedText(
    'load',
    rows.map(([AreaCode, start, mw]) => ({
      'DateTime(UTC)': `${start}:00`,
      ResolutionCode: 'PT60M',
      AreaCode,
      'TotalLoad[MW]': mw,
    })),
  );
  const name = `${period.replace('-', '_')}_ActualTotalLoad_6.1.A_r3`;
  platform().publish(name, text, '2026-12-24T04:00:00Z');
}

describe('reading files', () => {
  /** Every value of December in the cache. */
  const values = (db: DatabaseSync) =>
    readSeries(db, {
      dataset: 'load',
      columns: ['load'],
      span: { from: utc('2026-12-01'), to: utc('2027-01-01') },
    }).flatMap((series) => Object.values(valuesOf(series)));

  /** Does what another process that shares the cache can do at any time. */
  function evictElsewhere(file: FileKey): void {
    const other = openCache(rig.paths.db);
    deleteFile(other, readFile(other, file)?.id ?? 0);
    other.close();
  }

  it('loads them first, and says what became of each', async () => {
    publish('2026-12', ['A', '2026-12-07 12:00', 12]);
    const answer = await withFiles(
      createMockContext(),
      [DECEMBER, load('2026-11')],
      (ensured, read) => ({
        absent: ensured.absent,
        ready: ensured.ready.map(({ file }) => file),
        values: read(values),
      }),
    );
    expect(answer).toEqual({ absent: [load('2026-11')], ready: [DECEMBER], values: [12] });
  });

  it.each([
    ['returned', () => 'done'],
    [
      'failed',
      () => {
        throw new Error('no such unit');
      },
    ],
  ])('holds them until the reading has %s', async (_how, end) => {
    publish('2026-01', ['A', '2026-01-07 12:00', 1]);
    publish('2026-02', ['A', '2026-02-07 12:00', 2]);
    publish('2026-12', ['A', '2026-12-07 12:00', 12]);
    const reading = withFiles(createMockContext(), [load('2026-01')], async () => {
      // At a limit of 0 MB each load drops every closed month that nobody holds.
      await withFiles(createMockContext(), [load('2026-02')], () => {});
      expect(readFile(rig.db, load('2026-01'))).toBeDefined();
      return end();
    });
    await reading.catch(() => {});
    await withFiles(createMockContext(), [DECEMBER], () => {});
    expect(readFile(rig.db, load('2026-01'))).toBeUndefined();
  });

  it('starts over, once, when another process dropped one meanwhile', async () => {
    publish('2026-12', ['A', '2026-12-07 12:00', 12]);
    let runs = 0;
    const answer = await withFiles(createMockContext(), [DECEMBER], (_ensured, read) => {
      if (++runs === 1) evictElsewhere(DECEMBER);
      return read(values);
    });
    expect(answer).toEqual([12]);
    expect(runs).toBe(2);
    expect(platform().count('file')).toBe(2);
  });

  it('fails rather than read a gap when the file is dropped a second time', async () => {
    publish('2026-12', ['A', '2026-12-07 12:00', 12]);
    const use = vi.fn((_ensured: unknown, read: (slice: typeof values) => number[]) => {
      evictElsewhere(DECEMBER);
      return read(values);
    });
    await expect(withFiles(createMockContext(), [DECEMBER], use)).rejects.toMatchObject({
      message: 'The stored load file for 2026-12 was removed while it was being read.',
      data: { reason: 'upstream_unavailable', retryable: true },
    });
    expect(use).toHaveBeenCalledTimes(2);
  });

  it('passes on any other failure without a second run', async () => {
    publish('2026-12', ['A', '2026-12-07 12:00', 12]);
    const use = vi.fn(() => {
      throw new Error('no such unit');
    });
    await expect(withFiles(createMockContext(), [DECEMBER], use)).rejects.toThrow('no such unit');
    expect(use).toHaveBeenCalledTimes(1);
  });

  it('waits 30 seconds from the start of the call, however many times it loads', async () => {
    publish('2026-12', ['A', '2026-12-07 12:00', 12]);
    const ctx = createMockContext();
    platform().hold('login');
    await vi.advanceTimersByTimeAsync(25_000);
    const pending = () => withFiles(ctx, [DECEMBER], (ensured) => ensured.pending);
    expect(await runClock(pending())).toMatchObject({ ms: 5000, result: { value: [DECEMBER] } });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await runClock(pending(), 1)).toMatchObject({ ms: 1, result: { value: [DECEMBER] } });
  });

  it('ends with the call that asked for it', async () => {
    publish('2026-12', ['A', '2026-12-07 12:00', 12]);
    const caller = new AbortController();
    platform().hold('login');
    const use = vi.fn();
    const reading = withFiles(createMockContext({ signal: caller.signal }), [DECEMBER], use);
    await until(() => platform().count('login') === 1);
    const reason = new Error('cancelled');
    caller.abort(reason);
    await expect(reading).rejects.toBe(reason);
    expect(use).not.toHaveBeenCalled();
  });

  it('loads optional files with optional: true and catches operational load failures', async () => {
    publish('2026-12', ['A', '2026-12-07 12:00', 12]);
    publish('2026-11', ['A', '2026-11-07 12:00', 11]);
    const ok = await withOptionalFiles(createMockContext(), [DECEMBER], (_ensured, read) =>
      read(values),
    );
    expect('value' in ok && ok.value).toEqual([12]);

    platform().answer('file', () => new Response('', { status: 500 }));
    const { result } = await runClock(
      withOptionalFiles(createMockContext(), [load('2026-11')], (_ensured, read) => read(values)),
    );
    expect(result).toMatchObject({
      status: 'fulfilled',
      value: { error: { data: { reason: 'upstream_unavailable' } } },
    });
  });

  it('rethrows caller cancellation and programmer errors from withOptionalFiles', async () => {
    publish('2026-12', ['A', '2026-12-07 12:00', 12]);
    const caller = new AbortController();
    const release = platform().hold('login');
    const cancelled = withOptionalFiles(
      createMockContext({ signal: caller.signal }),
      [DECEMBER],
      () => 'never',
    );
    await until(() => platform().count('login') === 1);
    const reason = new Error('caller left');
    caller.abort(reason);
    await expect(cancelled).rejects.toBe(reason);
    release();

    await expect(
      withOptionalFiles(createMockContext(), [DECEMBER], () => {
        throw new TypeError('bug inside reader');
      }),
    ).rejects.toThrow('bug inside reader');
  });
});

describe('the newest published interval', () => {
  const newest = async (...areas: string[]) => {
    const query = {
      dataset: 'load',
      columns: ['load'],
      ...(areas.length > 0 && { areas }),
    } as const;
    const { newest: found } = await newestPublished(createMockContext(), query);
    return Object.fromEntries(
      [...found].map(([area, { from }]) => [
        area,
        new Date(from * 1000).toISOString().slice(0, 16),
      ]),
    );
  };
  const downloads = () =>
    platform()
      .requests.filter((name) => name.startsWith('file'))
      .map((name) => name.slice(5, 12))
      .sort();

  beforeEach(() => {
    publish('2026-10', ['OLD', '2026-10-31 23:00', 1], ['A', '2026-10-31 23:00', 1]);
    publish('2026-11', ['B', '2026-11-30 22:00', 1], ['A', '2026-11-30 23:00', 1]);
    publish('2026-12', ['A', '2026-12-24 02:00', 1], ['A', '2026-12-24 03:00', 1]);
    publish('2027-01', ['A', '2027-01-01 00:00', 1]);
  });

  it('is read from this month alone when that has a value for every area', async () => {
    expect(await newest('A')).toEqual({ A: '2026-12-24T03:00' });
    expect(await newest()).toEqual({ A: '2026-12-24T03:00' });
    expect(downloads()).toEqual(['2026_12']);
  });

  it('is read from the last month too for an area this one lacks', async () => {
    expect(await newest('A', 'B')).toEqual({ A: '2026-12-24T03:00', B: '2026-11-30T22:00' });
    expect(downloads()).toEqual(['2026_11', '2026_12']);
  });

  it('is the same with the last month stored already', async () => {
    await withFiles(createMockContext(), [load('2026-11')], () => {});
    // Areas nobody named are not worth a second month, so what it holds isn't found by chance either.
    expect(await newest()).toEqual({ A: '2026-12-24T03:00' });
    expect(await newest('A', 'B')).toEqual({ A: '2026-12-24T03:00', B: '2026-11-30T22:00' });
  });

  it('is absent for an area with nothing since, stored older files or not', async () => {
    await withFiles(createMockContext(), [load('2026-10')], async () => {
      expect(await newest('A', 'OLD')).toEqual({ A: '2026-12-24T03:00' });
    });
  });

  it.each([
    ['2026-12-30T00:00:00Z', '2026-12-24T03:00'],
    ['2026-12-30T00:00:01Z', '2027-01-01T00:00'],
  ])(
    'is looked for in the next month from two days before it, here at %s',
    async (now, expected) => {
      vi.setSystemTime(now);
      expect(await newest('A')).toEqual({ A: expected });
    },
  );
});
