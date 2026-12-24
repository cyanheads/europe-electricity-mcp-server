/**
 * @fileoverview Bringing files into the cache for the calls that need them, against a stand-in for the platform.
 * @module tests/services/cache/loader.test
 */

import { readdirSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { logger } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CachePaths } from '@/services/cache/cache-dir.js';
import { type LoadJob, loadFile } from '@/services/cache/load-file.js';
import type { EnsureResult, Loader } from '@/services/cache/loader.js';
import { readFile, readSeries } from '@/services/cache/reader.js';
import type { FileKey } from '@/services/types.js';
import { runClock, until, useFakeClock } from '../../helpers/clock.js';
import { noAnswer } from '../../helpers/fake-platform.js';
import { type LoaderRig, openLoaderRig } from '../../helpers/in-process-loader.js';
import { publishedText, zipOf } from '../../helpers/published-files.js';
import { utc, valuesOf } from '../../helpers/stored-values.js';
import { useTempDir } from '../../helpers/temp-dir.js';
import { useFakePlatform } from '../../helpers/use-fake-platform.js';

const platform = useFakePlatform();
const dir = useTempDir();
useFakeClock('2026-12-24T06:00:00Z');
const SECOND = 1000;

const load = (period: string): FileKey => ({ dataset: 'load', period });
const [OCTOBER, NOVEMBER, DECEMBER] = [load('2026-10'), load('2026-11'), load('2026-12')];
const UNITS: FileKey = { dataset: 'units', period: 'all' };
const nameOf = ({ period }: FileKey) => `${period.replace('-', '_')}_ActualTotalLoad_6.1.A_r3`;
const requestFor = (file: FileKey) => `file ${nameOf(file)}.csv`;

/** Publishes a month of load that holds one value, at noon on the 7th. */
function publish(file: FileKey, mw: number | string, exported = '2026-12-24T04:00:00Z'): void {
  const row = {
    'DateTime(UTC)': `${file.period}-07 12:00:00`,
    ResolutionCode: 'PT60M',
    AreaCode: 'AREA-1',
    'TotalLoad[MW]': mw,
  };
  platform().publish(nameOf(file), publishedText('load', [row]), exported);
}

let rig: LoaderRig;
let db: DatabaseSync;
let paths: CachePaths;
let jobs: LoadJob[];
const create: LoaderRig['create'] = (opts) => rig.create(opts);
beforeEach(() => {
  rig = openLoaderRig(dir());
  ({ db, jobs, paths } = rig);
});
afterEach(async () => {
  await rig.close();
  expect(readdirSync(paths.tmp)).toEqual([]);
});

const never = new AbortController().signal;
const ensure = (
  loader: Loader,
  files: FileKey[],
  opts: { budgetMs?: number; optional?: boolean; signal?: AbortSignal } = {},
) => loader.ensure(files, { budgetMs: 30_000, signal: never, ...opts });

/** A result as one word for each file: `{ '2026-12': 'ready' }`, with the reason for a stale or failed one. */
function outcomes(result: EnsureResult): Record<string, string> {
  return Object.fromEntries([
    ...result.ready.map(({ file, stale }) => [file.period, stale ? `stale: ${stale}` : 'ready']),
    ...result.pending.map(({ period }) => [period, 'pending']),
    ...result.absent.map(({ period }) => [period, 'absent']),
    ...result.failed.map(({ error, file }) => [file.period, `failed: ${error.data?.reason}`]),
  ]);
}

/** The stored value of a month, or undefined. */
function valueIn(file: FileKey): number | undefined {
  const span = { from: utc(`${file.period}-01`), to: utc(`${file.period}-28`) };
  const [series] = readSeries(db, { dataset: 'load', columns: ['load'], span });
  return series && Object.values(valuesOf(series))[0];
}

describe('a call for files', () => {
  it('loads what is missing, and answers the next call without a request', async () => {
    publish(NOVEMBER, 11);
    publish(DECEMBER, 12);
    const loader = create();
    const first = await ensure(loader, [NOVEMBER, DECEMBER, OCTOBER, DECEMBER]);
    expect(first.ready).toEqual(
      [NOVEMBER, DECEMBER].map((file) => ({
        file,
        duplicates: 0,
        sourceUpdated: utc('2026-12-24 04:00'),
      })),
    );
    expect(first.absent).toEqual([OCTOBER]);
    expect([first.pending, first.failed]).toEqual([[], []]);
    expect([valueIn(NOVEMBER), valueIn(DECEMBER)]).toEqual([11, 12]);
    const { requests } = platform();
    expect(requests.slice(0, 2)).toEqual(['login', 'log']);
    expect(requests.slice(2).sort()).toEqual([NOVEMBER, DECEMBER].map(requestFor));

    expect(outcomes(await ensure(loader, [DECEMBER], { budgetMs: 0 }))).toEqual({
      '2026-12': 'ready',
    });
    expect(platform().requests).toHaveLength(4);
  });

  it('passes on how many values gave way to newer ones', async () => {
    const row = { 'DateTime(UTC)': '2026-12-07 12:00:00', ResolutionCode: 'PT60M', AreaCode: 'A' };
    const rows = [1, 2, 3].map((mw) => ({ ...row, 'TotalLoad[MW]': mw }));
    platform().publish(nameOf(DECEMBER), publishedText('load', rows), '2026-12-24T04:00:00Z');
    expect((await ensure(create(), [DECEMBER])).ready).toMatchObject([{ duplicates: 2 }]);
  });

  it('shares one download with every other call for the same file', async () => {
    publish(NOVEMBER, 11);
    publish(DECEMBER, 12);
    const loader = create();
    const release = platform().hold('file');
    const early = Array.from({ length: 5 }, () => ensure(loader, [DECEMBER]));
    await until(() => platform().count('file') === 1);
    const late = Array.from({ length: 5 }, () => ensure(loader, [NOVEMBER, DECEMBER]));
    await until(() => platform().count('file') === 2);
    release();
    for (const result of await Promise.all([...early, ...late])) {
      expect(outcomes(result)).toMatchObject({ '2026-12': 'ready' });
    }
    expect(platform().requests.filter((name) => name === requestFor(DECEMBER))).toHaveLength(1);
    expect(platform().count('login')).toBe(1);
    expect(platform().count('log')).toBe(1);
  });

  it('has four files at a time on their way, from the download until they are stored', async () => {
    const files = Array.from({ length: 6 }, (_, i) => load(`2026-0${i + 1}`));
    for (const file of files) publish(file, 1);
    const { promise: gate, resolve: open } = Promise.withResolvers<void>();
    const loader = create({
      store: async (job) => {
        await gate;
        return loadFile(job);
      },
    });
    const result = ensure(loader, files);
    await until(() => jobs.length === 4);
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    expect(platform().count('file')).toBe(4);
    open();
    expect((await result).ready).toHaveLength(6);
  });

  it('caps optional loads at one slot so required loads start immediately and drain ahead of queued optional loads', async () => {
    const optFiles = [load('2026-01'), load('2026-02'), load('2026-03')];
    const reqFiles = [load('2026-04'), load('2026-05'), load('2026-06'), load('2026-07')];
    for (const file of [...optFiles, ...reqFiles]) publish(file, 1);

    const gates = new Map<string, () => void>();
    const started: string[] = [];
    const workerOpts: { optional: boolean | undefined; period: string }[] = [];
    const loader = create({
      worker: {
        dispose: async () => {},
        run: async (job, opts) => {
          const next = job();
          jobs.push(next);
          started.push(next.file.period);
          workerOpts.push({ period: next.file.period, optional: opts?.optional });
          const { promise, resolve } = Promise.withResolvers<void>();
          gates.set(next.file.period, resolve);
          await promise;
          return loadFile(next);
        },
      },
    });

    // Queue 3 optional files: only 1 may occupy a slot.
    const optionalCall = ensure(loader, optFiles, { optional: true });
    await until(() => started.length === 1);
    await vi.advanceTimersByTimeAsync(100);
    expect(started).toEqual(['2026-01']);
    expect(platform().count('file')).toBe(1);

    // Queue 4 required files while 1 optional is active and 2 optional are waiting:
    // 3 required files start immediately in the 3 free slots; the 4th waits behind active slots,
    // NOT behind the 2 queued optional files.
    const requiredCall = ensure(loader, reqFiles);
    await until(() => started.length === 4);
    expect(started.slice(1).sort()).toEqual(['2026-04', '2026-05', '2026-06']);
    expect(platform().count('file')).toBe(4);

    // Releasing the active optional file must wake the 4th required file, not opt-2.
    gates.get('2026-01')?.();
    await until(() => started.length === 5);
    expect(started[4]).toBe('2026-07');

    // Release the required files so the remaining optional files can drain one at a time.
    for (const p of ['2026-04', '2026-05', '2026-06', '2026-07']) gates.get(p)?.();
    expect((await requiredCall).ready).toHaveLength(4);

    await until(() => started.length === 6);
    expect(started[5]).toBe('2026-02');
    // Still capped at 1 concurrent optional slot.
    await vi.advanceTimersByTimeAsync(100);
    expect(started).toHaveLength(6);

    gates.get('2026-02')?.();
    await until(() => started.length === 7);
    expect(started[6]).toBe('2026-03');
    gates.get('2026-03')?.();
    expect((await optionalCall).ready).toHaveLength(3);

    // Worker received optional: true for optional files and undefined for required files.
    for (const entry of workerOpts) {
      const isOpt = ['2026-01', '2026-02', '2026-03'].includes(entry.period);
      expect(entry.optional).toBe(isOpt ? true : undefined);
    }
  });

  it('does not fail while one of its files is still loading, though another has failed', async () => {
    publish(NOVEMBER, 11);
    publish(DECEMBER, 12);
    platform().answer('file', async (_nth, request) =>
      (await request.clone().text()).includes('2026_12')
        ? new Response('', { status: 404 })
        : noAnswer(request),
    );
    const warning = vi.spyOn(logger, 'warning');
    const call = ensure(create(), [NOVEMBER, DECEMBER], { budgetMs: 5000 });
    await until(() => warning.mock.calls.length === 1 && platform().count('file') === 2);
    await vi.advanceTimersByTimeAsync(5000);
    expect(outcomes(await call)).toEqual({
      '2026-11': 'pending',
      '2026-12': 'failed: upstream_unavailable',
    });
  });

  it('succeeds with a part of its files and gives the cause for each of the others', async () => {
    publish(NOVEMBER, 11);
    publish(DECEMBER, 12);
    platform().answer('file', async (_nth, request) =>
      (await request.clone().text()).includes('2026_12')
        ? new Response('', { status: 404 })
        : undefined,
    );
    const result = await ensure(create(), [NOVEMBER, DECEMBER]);
    expect(outcomes(result)).toEqual({
      '2026-11': 'ready',
      '2026-12': 'failed: upstream_unavailable',
    });
  });

  it('fails with the cause when none of its files can be used', async () => {
    publish(DECEMBER, 12);
    platform().answer('file', () => new Response('', { status: 404 }));
    await expect(ensure(create(), [DECEMBER, OCTOBER])).rejects.toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'upstream_unavailable', retryable: true, status: 404 },
    });
  });

  it('is answered when its files do not exist: that is no failure', async () => {
    publish(DECEMBER, 12);
    expect(outcomes(await ensure(create(), [OCTOBER]))).toEqual({ '2026-10': 'absent' });
    expect(platform().count('file')).toBe(0);
  });

  it('is told of a file that the log lists and the platform does not have', async () => {
    publish(NOVEMBER, 11);
    platform().logText = `file_name\texport_time(UTC)\n${nameOf(OCTOBER)}\t24-12-2026 04:00:00\n`;
    await expect(ensure(create(), [OCTOBER])).rejects.toMatchObject({ data: { status: 400 } });
    expect(platform().count('file')).toBe(1);
  });

  it('needs an account only when something has to be downloaded', async () => {
    publish(DECEMBER, 12);
    await ensure(create(), [DECEMBER]);
    const without = create({ account: undefined });
    expect(outcomes(await ensure(without, [DECEMBER]))).toEqual({
      '2026-12': 'stale: No ENTSO-E account is set, and this data has to be downloaded.',
    });
    await expect(ensure(without, [NOVEMBER])).rejects.toMatchObject({
      data: { reason: 'credential_missing' },
    });
    expect(platform().count('login')).toBe(1);
  });
});

describe('the time limit of a call', () => {
  it('is the one it brings; loading goes on, and a later call finds the file', async () => {
    publish(NOVEMBER, 11);
    publish(DECEMBER, 12);
    const loader = create();
    await ensure(loader, [NOVEMBER]);
    const release = platform().hold('file');
    let answered = false;
    const call = ensure(loader, [NOVEMBER, DECEMBER]).finally(() => {
      answered = true;
    });
    await until(() => platform().count('file') === 2);
    await vi.advanceTimersByTimeAsync(30 * SECOND - 1);
    expect(answered).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(outcomes(await call)).toEqual({ '2026-11': 'ready', '2026-12': 'pending' });
    release();
    await until(() => valueIn(DECEMBER) !== undefined);
    expect(outcomes(await ensure(loader, [DECEMBER]))).toEqual({ '2026-12': 'ready' });
    expect(platform().count('file')).toBe(2);
  });

  it('can be shorter, and then a call that has nothing yet is still answered', async () => {
    publish(DECEMBER, 12);
    platform().hold('login');
    const { ms, result } = await runClock(ensure(create(), [DECEMBER], { budgetMs: 2000 }));
    expect(ms).toBe(2000);
    expect(result).toMatchObject({ value: { pending: [DECEMBER], ready: [], failed: [] } });
  });
});

describe('a caller that gives up', () => {
  it('leaves at once with its own reason, and the others get the file', async () => {
    publish(DECEMBER, 12);
    const loader = create();
    const release = platform().hold('file');
    const caller = new AbortController();
    const leaving = ensure(loader, [DECEMBER], { signal: caller.signal });
    const staying = ensure(loader, [DECEMBER]);
    await until(() => platform().count('file') === 1);
    const reason = new Error('no longer needed');
    caller.abort(reason);
    await expect(leaving).rejects.toBe(reason);
    release();
    expect(outcomes(await staying)).toEqual({ '2026-12': 'ready' });
    expect(platform().count('file')).toBe(1);
  });

  it('leaves the load running even when no one else waits for it', async () => {
    publish(DECEMBER, 12);
    const loader = create();
    const release = platform().hold('file');
    const caller = new AbortController();
    const leaving = ensure(loader, [DECEMBER], { signal: caller.signal });
    await until(() => platform().count('file') === 1);
    caller.abort();
    await expect(leaving).rejects.toThrow();
    release();
    await until(() => valueIn(DECEMBER) !== undefined);
  });

  it('before it began starts nothing', async () => {
    await expect(ensure(create(), [DECEMBER], { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(platform().requests).toEqual([]);
  });
});

describe('a stored copy', () => {
  /** Stores December with 12 MW, then lets 10 minutes pass, after which the log is read again. */
  async function storeDecember(loader: Loader): Promise<void> {
    publish(DECEMBER, 12);
    (await ensure(loader, [DECEMBER]))[Symbol.dispose]();
    await vi.advanceTimersByTimeAsync(600 * SECOND);
  }
  const rebuild = (mw: number | string) => publish(DECEMBER, mw, '2026-12-24T06:05:00Z');

  it('is replaced once the platform has rebuilt the file, and not before', async () => {
    const loader = create();
    await storeDecember(loader);
    expect(outcomes(await ensure(loader, [DECEMBER]))).toEqual({ '2026-12': 'ready' });
    expect(platform().count('file')).toBe(1);
    await vi.advanceTimersByTimeAsync(600 * SECOND);
    rebuild(13);
    const { ready } = await ensure(loader, [DECEMBER]);
    expect(ready).toEqual([
      { duplicates: 0, file: DECEMBER, sourceUpdated: utc('2026-12-24 06:05') },
    ]);
    expect(valueIn(DECEMBER)).toBe(13);
  });

  it('answers with a warning while a newer one is on its way', async () => {
    const loader = create();
    await storeDecember(loader);
    rebuild(13);
    const release = platform().hold('file');
    const { result } = await runClock(ensure(loader, [DECEMBER]));
    expect(result).toMatchObject({
      value: {
        ready: [
          {
            sourceUpdated: utc('2026-12-24 04:00'),
            stale: 'A newer one was still loading. Repeat the call to get it.',
          },
        ],
      },
    });
    release();
    expect(outcomes(await ensure(loader, [DECEMBER]))).toEqual({ '2026-12': 'ready' });
    expect(valueIn(DECEMBER)).toBe(13);
  });

  it('says that nothing is known of a newer one while the list of files is on its way', async () => {
    const loader = create();
    await storeDecember(loader);
    await vi.advanceTimersByTimeAsync(600 * SECOND);
    const release = platform().hold('log');
    const { result } = await runClock(ensure(loader, [DECEMBER], { budgetMs: 5000 }));
    expect(result).toMatchObject({
      value: {
        ready: [
          { stale: "Whether there is a newer one wasn't known in time. Repeat the call to check." },
        ],
      },
    });
    release();
  });

  const damaged = zipOf('x').subarray(0, -5);
  it.each<[string, string | Uint8Array, string, number]>([
    [
      'arrives damaged twice',
      damaged,
      'A file from the ENTSO-E Transparency Platform arrived damaged twice.',
      2,
    ],
    [
      'arrives empty twice',
      new Uint8Array(),
      'A file from the ENTSO-E Transparency Platform arrived damaged twice.',
      2,
    ],
    [
      'lacks a column',
      publishedText('load', [], { columns: ['AreaCode'] }),
      "ENTSO-E's load file for 2026-12 no longer has the shape this version reads.",
      1,
    ],
  ])(
    'stays when a newer one %s, and the answer says so',
    async (_what, content, why, downloads) => {
      const loader = create();
      await storeDecember(loader);
      platform().publish(nameOf(DECEMBER), content, '2026-12-24T06:05:00Z');
      expect(outcomes(await ensure(loader, [DECEMBER]))).toEqual({ '2026-12': `stale: ${why}` });
      expect(valueIn(DECEMBER)).toBe(12);
      expect(platform().count('file')).toBe(1 + downloads);
    },
  );

  it('is replaced when a second download makes up for a damaged first', async () => {
    const loader = create();
    await storeDecember(loader);
    rebuild(13);
    platform().answer('file', (nth) =>
      nth === 1 ? new Response(new Uint8Array(damaged)) : undefined,
    );
    expect(outcomes(await ensure(loader, [DECEMBER]))).toEqual({ '2026-12': 'ready' });
    expect(valueIn(DECEMBER)).toBe(13);
  });

  it('answers with the reason while the export log cannot be read', async () => {
    const loader = create();
    await storeDecember(loader);
    platform().answer('log', () => new Response('', { status: 500 }));
    const { result } = await runClock(ensure(loader, [DECEMBER, NOVEMBER]));
    if (result.status === 'rejected') throw result.reason;
    expect(outcomes(result.value)).toEqual({
      '2026-11': 'failed: upstream_unavailable',
      '2026-12': 'stale: The ENTSO-E Transparency Platform answered with status 500.',
    });
  });

  it('answers with a warning when the platform no longer lists the file', async () => {
    const loader = create();
    await storeDecember(loader);
    platform().logText = `file_name\texport_time(UTC)\n${nameOf(NOVEMBER)}\t24-12-2026 04:00:00\n`;
    expect(outcomes(await ensure(loader, [DECEMBER]))).toEqual({
      '2026-12': 'stale: The platform no longer lists this file.',
    });
  });

  it('of the unit registry counts as current for a day', async () => {
    const registry = (code: string) =>
      publishedText('units', [
        {
          'ValidityPeriodStart(UTC)': '2017-01-01 00:00:00',
          ProductionUnitCode: code,
          AreaCode: 'AREA-1',
        },
      ]);
    const name = 'ProductionAndGenerationUnits_r3.1';
    platform().publish(name, registry('PLANT-1'), '2026-12-24T02:47:32Z');
    await ensure(create(), [UNITS]);
    platform().publish(name, registry('PLANT-2'), '2026-12-24T07:00:00Z');
    // As after a restart, with nothing in memory.
    const later = create();
    await vi.advanceTimersByTimeAsync(86_399 * SECOND);
    expect(outcomes(await ensure(later, [UNITS]))).toEqual({ all: 'ready' });
    expect(platform().count('list')).toBe(1);
    await vi.advanceTimersByTimeAsync(SECOND);
    expect((await ensure(later, [UNITS])).ready).toMatchObject([
      { sourceUpdated: utc('2026-12-24 07:00') },
    ]);
    expect(platform().count('list')).toBe(2);
    expect(platform().count('file')).toBe(2);
  });
});

describe('a login that is refused', () => {
  beforeEach(() => {
    platform().answer('login', () => Response.json({ error: 'invalid_grant' }, { status: 401 }));
  });

  it('is sent once, however many calls and files need it and however much later', async () => {
    publish(DECEMBER, 12);
    const loader = create();
    const refused = { data: { reason: 'credential_rejected' } };
    const calls = [ensure(loader, [DECEMBER, NOVEMBER]), ensure(loader, [UNITS])];
    expect(await Promise.allSettled(calls)).toMatchObject([
      { reason: refused },
      { reason: refused },
    ]);
    await vi.advanceTimersByTimeAsync(3600 * SECOND);
    await expect(ensure(loader, [DECEMBER])).rejects.toMatchObject(refused);
    expect(platform().requests).toEqual(['login']);
  });

  it('leaves the stored copies to answer, with a note', async () => {
    publish(DECEMBER, 12);
    platform().answer('login', undefined);
    await ensure(create(), [DECEMBER]);
    platform().answer('login', () => new Response('', { status: 400 }));
    const result = await ensure(create(), [DECEMBER, NOVEMBER]);
    expect(outcomes(result)).toEqual({
      '2026-11': 'failed: credential_rejected',
      '2026-12':
        'stale: ENTSO-E refused the login in ENTSOE_EMAIL and ENTSOE_PASSWORD. It is not sent again before a restart.',
    });
    // The hourly warm-up goes by this.
    expect(result.ready[0]?.error?.data?.reason).toBe('credential_rejected');
  });
});

describe('the rate limit of the platform', () => {
  it('fails what waits at once, leaves the stored copies to answer, and passes after 10 minutes', async () => {
    const files = Array.from({ length: 6 }, (_, i) => load(`2026-0${i + 1}`));
    for (const file of [...files, DECEMBER]) publish(file, 1);
    const loader = create();
    await ensure(loader, [DECEMBER]);
    platform().answer('file', () => new Response('', { status: 429 }));
    await expect(ensure(loader, files)).rejects.toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'rate_limited', retryable: true, retryAfter: 600 },
    });
    const sent = platform().requests.length;
    expect(platform().count('file')).toBeLessThanOrEqual(1 + 4);
    platform().answer('file', undefined);
    await vi.advanceTimersByTimeAsync(300 * SECOND);
    expect(outcomes(await ensure(loader, [DECEMBER, ...files.slice(0, 1)]))).toEqual({
      '2026-01': 'failed: rate_limited',
      '2026-12': 'ready',
    });
    expect(platform().requests).toHaveLength(sent);
    await vi.advanceTimersByTimeAsync(300 * SECOND);
    expect((await ensure(loader, files)).ready).toHaveLength(6);
  });
});

describe('a file in a shape this version cannot read', () => {
  it('is not downloaded again until the platform has rebuilt it', async () => {
    const changed = publishedText('load', [], { columns: ['AreaCode'] });
    platform().publish(nameOf(DECEMBER), changed, '2026-12-24T04:00:00Z');
    const loader = create();
    const error = {
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: "ENTSO-E's load file for 2026-12 no longer has the shape this version reads.",
      data: { reason: 'upstream_format_changed', retryable: false },
    };
    await expect(ensure(loader, [DECEMBER])).rejects.toMatchObject(error);
    await vi.advanceTimersByTimeAsync(600 * SECOND);
    await expect(ensure(loader, [DECEMBER])).rejects.toMatchObject(error);
    expect(platform().count('file')).toBe(1);
    publish(DECEMBER, 12, '2026-12-24T06:05:00Z');
    await vi.advanceTimersByTimeAsync(600 * SECOND);
    expect(outcomes(await ensure(loader, [DECEMBER]))).toEqual({ '2026-12': 'ready' });
  });
});

describe('making room', () => {
  // At a limit of 0 MB every closed month goes that no call holds.
  it('spares the files of calls in progress, and takes them once they are released', async () => {
    for (const [i, file] of [load('2026-01'), load('2026-02'), DECEMBER].entries())
      publish(file, i + 1);
    const loader = create({ cacheMaxMb: 0 });
    const held = await ensure(loader, [load('2026-01')]);
    const other = await ensure(loader, [load('2026-02')]);
    expect([valueIn(load('2026-01')), valueIn(load('2026-02'))]).toEqual([1, 2]);
    other[Symbol.dispose]();
    await ensure(loader, [DECEMBER]);
    expect([valueIn(load('2026-01')), valueIn(load('2026-02'))]).toEqual([1, undefined]);
    held[Symbol.dispose]();
    publish(NOVEMBER, 11);
    await vi.advanceTimersByTimeAsync(600 * SECOND);
    await ensure(loader, [NOVEMBER]);
    expect(valueIn(load('2026-01'))).toBeUndefined();
    expect(valueIn(DECEMBER)).toBe(3);
  });

  it('does not count a call that gave up as one that holds its files', async () => {
    publish(DECEMBER, 12);
    const release = platform().hold('login');
    const caller = new AbortController();
    const leaving = ensure(create(), [DECEMBER], { signal: caller.signal });
    await until(() => platform().count('login') === 1);
    caller.abort();
    await expect(leaving).rejects.toThrow();
    release();
    await until(() => jobs.length === 1);
    expect(jobs[0]?.keep).toEqual([]);
  });

  it('goes by when a file was last read: a job carries the reads since the last one', async () => {
    for (const file of [OCTOBER, NOVEMBER, DECEMBER]) publish(file, 1);
    let failing = false;
    const loader = create({
      store: async (job) =>
        failing ? { kind: 'failed', cause: 'format_changed', message: 'broken' } : loadFile(job),
    });
    await ensure(loader, [OCTOBER]);
    await vi.advanceTimersByTimeAsync(5 * SECOND);
    failing = true;
    await expect(ensure(loader, [NOVEMBER])).rejects.toThrow();
    failing = false;
    await ensure(loader, [DECEMBER]);
    await ensure(loader, [load('2026-09')]);
    // The failed job marked nothing, so the next one carries its reads again.
    expect(jobs.map(({ read }) => read)).toEqual([[], [OCTOBER], [OCTOBER]]);
    const lastUsed = db.prepare('select last_used from file where period = ?').get('2026-10');
    expect(lastUsed).toEqual({ last_used: utc('2026-12-24 06:00') + 5 });
  });
});

describe('a cache that cannot be written', () => {
  const SECRET_PATH = '/local/path/of/the/user';

  it('fails the call with the variable to change and without the path', async () => {
    publish(DECEMBER, 12);
    const loader = create({ store: (job) => loadFile({ ...job, db: `${SECRET_PATH}/cache.db` }) });
    const error = await ensure(loader, [DECEMBER]).catch((reason: Error) => reason);
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.InternalError,
      message: expect.stringContaining('EUROGRID_CACHE_DIR'),
      data: { reason: 'cache_error', variable: 'EUROGRID_CACHE_DIR' },
    });
    expect(String(error)).not.toContain(SECRET_PATH);
    // Nothing is wrong with the file, so the next call tries again.
    await expect(ensure(loader, [DECEMBER])).rejects.toThrow();
    expect(platform().count('file')).toBe(2);
  });

  it('is no failure when the file was in and only making room failed', async () => {
    publish(DECEMBER, 12);
    const warning = vi.spyOn(logger, 'warning');
    const loader = create({
      store: async (job) => {
        await loadFile(job);
        return { kind: 'failed', cause: 'cache_error', message: 'disk is full' };
      },
    });
    expect(outcomes(await ensure(loader, [DECEMBER]))).toEqual({ '2026-12': 'ready' });
    expect(warning).toHaveBeenCalledWith('Making room in the cache failed', expect.anything());
  });
});

it('warns in the log of rows it had to leave out, since nothing else shows them', async () => {
  const warning = vi.spyOn(logger, 'warning');
  const good = { ResolutionCode: 'PT60M', AreaCode: 'AREA-1', 'TotalLoad[MW]': 1 };
  const rows = ['2026-12-07 12:00:00', 'soon', 'later'].map((time) => ({
    ...good,
    'DateTime(UTC)': time,
  }));
  platform().publish(nameOf(DECEMBER), publishedText('load', rows), '2026-12-24T04:00:00Z');
  await ensure(create(), [DECEMBER]);
  expect(warning).toHaveBeenCalledExactlyOnceWith(
    'Loaded a file without the rows that made no sense',
    expect.objectContaining({
      extra: expect.objectContaining({ dataset: 'load', period: '2026-12', rows: 1, badRows: 2 }),
    }),
  );
});

describe('a platform that takes a request and never answers', () => {
  it.each([
    ['login', 15],
    ['log', 30],
    ['file', 60],
  ] as const)('has %s given up on after %d seconds', async (kind, seconds) => {
    publish(DECEMBER, 12);
    const sent: Request[] = [];
    platform().answer(kind, (_nth, request) => {
      sent.push(request);
      return noAnswer(request);
    });
    const leave = new AbortController();
    const call = ensure(create(), [DECEMBER], { budgetMs: 600 * SECOND, signal: leave.signal });
    await until(() => sent.length === 1);
    await vi.advanceTimersByTimeAsync(seconds * SECOND - 1);
    expect(sent[0]?.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent[0]?.signal.aborted).toBe(true);
    leave.abort(new Error('the test is over'));
    await expect(call).rejects.toThrow('the test is over');
  });
});

describe('shutting down', () => {
  const closing = { message: 'The server is shutting down.' };

  it('ends the download that runs and the calls that wait, and leaves nothing behind', async () => {
    publish(DECEMBER, 12);
    const loader = create();
    platform().hold('file');
    const waiting = ensure(loader, [DECEMBER]);
    await until(() => platform().count('file') === 1);
    const rejected = expect(waiting).rejects.toMatchObject(closing);
    await loader.dispose();
    await rejected;
    expect(readdirSync(paths.tmp)).toEqual([]);
    expect(readFile(db, DECEMBER)).toBeUndefined();
    await expect(ensure(loader, [DECEMBER])).rejects.toMatchObject(closing);
    expect(platform().count('file')).toBe(1);
  });

  it('waits for a file that is being stored', async () => {
    publish(DECEMBER, 12);
    const { promise: gate, resolve: open } = Promise.withResolvers<void>();
    const loader = create({
      store: async (job) => {
        await gate;
        return loadFile(job);
      },
    });
    const waiting = ensure(loader, [DECEMBER]).catch(() => 'ended');
    await until(() => jobs.length === 1);
    let closed = false;
    const disposal = loader.dispose().then(() => {
      closed = true;
    });
    expect(await waiting).toBe('ended');
    expect(closed).toBe(false);
    open();
    await disposal;
    expect(readdirSync(paths.tmp)).toEqual([]);
  });

  it('can come twice, and before anything was asked for', async () => {
    const loader = create();
    await loader.dispose();
    await loader.dispose();
    expect(platform().requests).toEqual([]);
  });
});
