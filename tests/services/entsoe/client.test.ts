/**
 * @fileoverview Requests to the platform: pacing, second attempts, time limits, and what a failure is called.
 * @module tests/services/entsoe/client.test
 */

import { readdirSync, readFileSync } from 'node:fs';
import { inspect } from 'node:util';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DamagedZipError } from '@/services/cache/zip.js';
import { createAuth } from '@/services/entsoe/auth.js';
import {
  createFileLibrary,
  createPost,
  type FileLibrary,
  type Post,
} from '@/services/entsoe/client.js';
import { runClock, until, useFakeClock } from '../../helpers/clock.js';
import {
  ACCOUNT,
  CREDENTIAL_MARKERS,
  endlessAnswer,
  errorAnswer,
  noAnswer,
} from '../../helpers/fake-platform.js';
import { zipOf } from '../../helpers/published-files.js';
import { useTempDir } from '../../helpers/temp-dir.js';
import { useFakePlatform } from '../../helpers/use-fake-platform.js';

const platform = useFakePlatform();
const dir = useTempDir();
useFakeClock('2026-12-24T06:00:00Z');

let life: AbortController;
let post: Post;
let library: FileLibrary;
beforeEach(() => {
  life = new AbortController();
  post = createPost(life.signal);
  library = createFileLibrary(createAuth(ACCOUNT, post), post);
});

/** Sends one listing request without a login. */
const ask = (timeoutMs = 15_000) =>
  post({
    url: 'https://fms.tp.entsoe.eu/listFolder',
    body: JSON.stringify({ path: '/TP_export/x/' }),
    timeoutMs,
    read: (response) => response.text(),
  });
const ok = () => new Response('fine');
const unavailable = (status?: number) =>
  expect.objectContaining({
    code: JsonRpcErrorCode.ServiceUnavailable,
    data: { reason: 'upstream_unavailable', retryable: true, ...(status && { status }) },
  });

describe('a second attempt', () => {
  it.each([500, 502, 503, 504])('follows a %d, once', async (status) => {
    platform().answer('list', () => new Response('busy', { status }));
    const { result } = await runClock(ask());
    expect(result).toEqual({ status: 'rejected', reason: unavailable(status) });
    expect(platform().count('list')).toBe(2);
  });

  it('gives the answer when it succeeds', async () => {
    platform().answer('list', (nth) => (nth === 1 ? new Response('', { status: 503 }) : ok()));
    expect((await runClock(ask())).result).toEqual({ status: 'fulfilled', value: 'fine' });
  });

  it.each([400, 401, 403, 404, 422, 501])('does not follow a %d', async (status) => {
    platform().answer('list', () => new Response('no', { status }));
    const { ms, result } = await runClock(ask());
    expect(result).toEqual({ status: 'rejected', reason: unavailable(status) });
    expect(platform().count('list')).toBe(1);
    expect(ms).toBe(0);
  });

  it('follows a connection that failed, or broke off in the middle of the body', async () => {
    const broken = () =>
      new ReadableStream({
        start: (body) => body.enqueue(new Uint8Array([1])),
        pull: (body) => body.error(new TypeError('terminated')),
      });
    platform().answer('list', (nth) => {
      if (nth === 1) throw new TypeError('fetch failed');
      return new Response(broken());
    });
    const { result } = await runClock(ask());
    expect(result).toEqual({
      status: 'rejected',
      reason: expect.objectContaining({
        message: "The ENTSO-E Transparency Platform couldn't be reached.",
        data: { reason: 'upstream_unavailable', retryable: true },
      }),
    });
    expect(platform().count('list')).toBe(2);
  });
});

describe('the time limit', () => {
  it.each<[string, (request: Request) => Promise<Response> | Response]>([
    ['no answer comes', noAnswer],
    ['the body never ends', endlessAnswer],
  ])('counts for each attempt when %s: 15 s, a second, and 15 s again', async (_name, answer) => {
    platform().answer('list', (_nth, request) => answer(request));
    const { ms, result } = await runClock(ask(15_000));
    expect(result).toMatchObject({
      reason: { message: "The ENTSO-E Transparency Platform didn't answer in time." },
    });
    expect(ms).toBe(31_000);
    expect(platform().count('list')).toBe(2);
  });
});

describe('the rate limit', () => {
  const limited = (retryAfter: number) =>
    expect.objectContaining({
      code: JsonRpcErrorCode.RateLimited,
      message: `ENTSO-E's request limit is reached. Downloads can go on in ${retryAfter} seconds.`,
      data: { reason: 'rate_limited', retryable: true, retryAfter },
    });

  it('stops every request for 10 minutes, whatever the platform names, and is not tried again', async () => {
    platform().answer('list', (nth) =>
      nth === 1 ? new Response('', { status: 429, headers: { 'retry-after': '5' } }) : ok(),
    );
    await expect(ask()).rejects.toEqual(limited(600));
    await vi.advanceTimersByTimeAsync(300_000);
    await expect(ask()).rejects.toEqual(limited(300));
    expect(platform().count('list')).toBe(1);
    // A wait of up to a minute is worth it.
    await vi.advanceTimersByTimeAsync(239_999);
    await expect(ask()).rejects.toEqual(limited(61));
    await vi.advanceTimersByTimeAsync(1);
    const waiting = ask();
    await vi.advanceTimersByTimeAsync(59_999);
    expect(platform().count('list')).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(waiting).resolves.toBe('fine');
  });

  it('turns away at once the requests that were waiting for their turn', async () => {
    const release = platform().hold('list');
    platform().answer('list', (nth) => (nth === 1 ? new Response('', { status: 429 }) : ok()));
    const all = Promise.allSettled(Array.from({ length: 9 }, () => ask()));
    await until(() => platform().count('list') === 4);
    release();
    const results = await all;
    expect(results.map(({ status }) => status)).toEqual([
      'rejected',
      ...Array(3).fill('fulfilled'),
      ...Array(5).fill('rejected'),
    ]);
    expect(platform().count('list')).toBe(4);
  });

  it('is kept from being reached: 80 requests a minute, 4 at a time', async () => {
    let running = 0;
    let most = 0;
    platform().answer('list', async () => {
      most = Math.max(most, ++running);
      await Promise.resolve();
      running--;
      return ok();
    });
    const all = Promise.allSettled(Array.from({ length: 161 }, () => ask()));
    await until(() => platform().count('list') === 80);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(platform().count('list')).toBe(80);
    await vi.advanceTimersByTimeAsync(1);
    await until(() => platform().count('list') === 160);
    const results = await all;
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(160);
    // The turn of the last would come after two minutes, and a request waits one at most.
    expect(results.at(-1)).toMatchObject({ reason: { data: { reason: 'rate_limited' } } });
    expect(most).toBe(4);
  });
});

it('sends a login nowhere else when it is answered with a redirect', async () => {
  platform().answer('login', () => Response.redirect('https://elsewhere.example.test/', 307));
  const { result } = await runClock(createAuth(ACCOUNT, post).token());
  expect(result).toEqual({ status: 'rejected', reason: unavailable(307) });
  expect(platform().requests).toEqual(['login']);
});

it('ends the running and the waiting requests when its signal aborts', async () => {
  platform().answer('list', (_nth, request) => noAnswer(request));
  const all = Promise.allSettled(Array.from({ length: 6 }, () => ask()));
  await until(() => platform().count('list') === 4);
  const reason = new Error('closing');
  life.abort(reason);
  expect(await all).toEqual(Array(6).fill({ status: 'rejected', reason }));
  await expect(ask()).rejects.toBe(reason);
  expect(platform().count('list')).toBe(4);
});

describe('a download', () => {
  const NAME = '2026_07_ActualTotalLoad_6.1.A_r3';
  const FILE = { folder: 'ActualTotalLoad_6.1.A_r3', filename: `${NAME}.csv` };
  const download = <T>(use: (zip: string) => Promise<T>) =>
    library.download(FILE, { dir: dir(), timeoutMs: 60_000 }, use);
  beforeEach(() => {
    platform().publish(NAME, 'the text', '2026-12-24T04:00:00Z');
  });

  it('hands over a file with exactly the bytes sent, and deletes it afterwards', async () => {
    const zip = await download(async (path) => readFileSync(path));
    expect(zip.equals(zipOf('the text', FILE.filename))).toBe(true);
    expect(readdirSync(dir())).toEqual([]);
  });

  it('deletes the file when its use fails, and passes that error on', async () => {
    const error = new Error('disk full');
    await expect(download(() => Promise.reject(error))).rejects.toBe(error);
    expect(platform().count('file')).toBe(1);
    expect(readdirSync(dir())).toEqual([]);
  });

  it('is repeated once when the zip was damaged, and then given up', async () => {
    const damaged = new DamagedZipError('cut short');
    const use = vi.fn().mockRejectedValueOnce(damaged).mockResolvedValue('good');
    await expect(download(use)).resolves.toBe('good');
    expect(platform().count('file')).toBe(2);
    const always = vi.fn().mockRejectedValue(damaged);
    await expect(download(always)).rejects.toMatchObject({
      message: 'A file from the ENTSO-E Transparency Platform arrived damaged twice.',
      data: { reason: 'upstream_unavailable', retryable: true },
    });
    expect(always).toHaveBeenCalledTimes(2);
    expect(readdirSync(dir())).toEqual([]);
  });

  it('of a file the platform does not have fails with its 400 and none of its text', async () => {
    const missing = library.download(
      { folder: 'Nothing_r3', filename: 'Nothing_r3.csv' },
      { dir: dir(), timeoutMs: 60_000 },
      async () => 'never',
    );
    await expect(missing).rejects.toEqual(unavailable(400));
    await expect(missing).rejects.toMatchObject({
      message: 'The ENTSO-E Transparency Platform answered with status 400.',
    });
  });

  it('logs in again, once, when the token is refused', async () => {
    await download(async () => 'first');
    platform().revokeTokens();
    await expect(download(async () => 'second')).resolves.toBe('second');
    const file = `file ${FILE.filename}`;
    expect(platform().requests).toEqual(['login', file, file, 'login', file]);
  });

  it('gives up when the new token is refused as well', async () => {
    platform().answer('file', () => new Response('', { status: 401 }));
    await expect(download(async () => 'never')).rejects.toEqual(unavailable(401));
    expect(platform().count('login')).toBe(2);
    expect(platform().count('file')).toBe(2);
  });
});

describe('a listing', () => {
  it('gives names and update times, of a folder or of the root', async () => {
    platform().publish('ProductionAndGenerationUnits_r3.1', '', '2026-12-24T02:47:32.816Z');
    const updated = Date.UTC(2026, 11, 24, 2, 47, 32) / 1000;
    expect(await library.list('ProductionAndGenerationUnits_r3.1')).toEqual([
      { name: 'ProductionAndGenerationUnits_r3.1.csv', updated },
    ]);
    expect(await library.list('')).toEqual([
      { name: 'ProductionAndGenerationUnits_r3.1', updated },
    ]);
  });

  it.each(['<html>sorry</html>', '{}', '{"contentItemList": [{"name": "marker-body"}]}'])(
    'in another shape is a changed format, and its text stays out of the error: %s',
    async (body) => {
      platform().answer('list', () => new Response(body));
      const failing = library.list('x');
      await expect(failing).rejects.toMatchObject({
        message: "The File Library's listing no longer has the shape this version reads.",
        data: { reason: 'upstream_format_changed', retryable: false },
      });
      await expect(failing).rejects.not.toHaveProperty('cause');
    },
  );
});

it('keeps what the platform says and what was sent out of its errors', async () => {
  platform().answer('list', async (_nth, request) =>
    errorAnswer(400, 'x', `${await request.text()} ${request.headers.get('authorization')}`),
  );
  const error = await library.list('marker-folder').catch((reason: unknown) => reason);
  const shown = inspect(error, { depth: 10, showHidden: true });
  expect(shown).toContain('status 400');
  for (const marker of [...CREDENTIAL_MARKERS, 'marker-folder'])
    expect(shown).not.toContain(marker);
});
