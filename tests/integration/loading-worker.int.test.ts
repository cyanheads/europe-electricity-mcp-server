/**
 * @fileoverview Files stored by the real worker thread, from one process and from two that share a cache. The thread runs the
 * source under Bun, in processes of their own, whatever runs the tests.
 * @module tests/integration/loading-worker.int.test
 */

import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { openCache } from '@/services/cache/cache-db.js';
import type { LoadReply } from '@/services/cache/load-file.js';
import { readFile, readSeries } from '@/services/cache/reader.js';
import type { FileKey } from '@/services/types.js';
import type { ChildLoads } from '../helpers/child-load.js';
import { publishedText, zipOf } from '../helpers/published-files.js';
import { plain, utc, valuesOf } from '../helpers/stored-values.js';
import { useTempDir } from '../helpers/temp-dir.js';

const dir = useTempDir();
const BUN = process.versions.bun ? process.execPath : 'bun';
const children: ChildProcess[] = [];
afterEach(() => {
  for (const child of children.splice(0)) child.kill();
});

/** Starts a script of `tests/helpers` with nothing of this process's settings but its path. */
function start(script: string, ...args: string[]) {
  const path = fileURLToPath(new URL(`../helpers/${script}`, import.meta.url));
  const child = spawn(BUN, [path, ...args], {
    // Away from the repository, where a local `.env` would be read.
    cwd: dir(),
    env: { PATH: process.env.PATH, HOME: dir(), NODE_ENV: 'test' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  children.push(child);
  const errors = text(child.stderr);
  const exited = once(child, 'exit').then(async ([code]) => {
    if (code !== 0) throw new Error(`${script} ended with ${code}: ${await errors}`);
  });
  return { child, exited };
}

/** Starts a process that loads when told to. */
async function startLoads(loads: ChildLoads['loads']) {
  const { child, exited } = start('child-load.ts', JSON.stringify({ dir: dir(), loads }));
  let output = '';
  child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
    output += chunk;
  });
  await Promise.race([once(child.stdout ?? child, 'data'), exited]);
  return {
    async load(): Promise<LoadReply[]> {
      child.stdin?.write('go\n');
      await exited;
      return JSON.parse(output.split('\n')[1] ?? '') as LoadReply[];
    },
  };
}

const AREAS = 200;
/** A month of load in which every area has the same value. */
function publish(file: FileKey, mw: number) {
  const zip = join(dir(), `${file.period}-${mw}.zip`);
  const rows = Array.from({ length: AREAS }, (_, i) => ({
    'DateTime(UTC)': `${file.period}-07 12:00:00`,
    ResolutionCode: 'PT60M',
    AreaCode: `AREA-${i}`,
    'TotalLoad[MW]': mw,
  }));
  if (!existsSync(zip)) writeFileSync(zip, zipOf(publishedText('load', rows)));
  return { file, sourceUpdated: mw, zip };
}
const JUNE: FileKey = { dataset: 'load', period: '2026-06' };
const JULY: FileKey = { dataset: 'load', period: '2026-07' };

it('a thread stores one file after another and says what became of each', async () => {
  const damaged = join(dir(), 'damaged.zip');
  writeFileSync(damaged, zipOf('x').subarray(0, 40));
  const child = await startLoads([
    publish(JUNE, 6),
    { file: JULY, sourceUpdated: 1, zip: damaged },
    publish(JULY, 7),
  ]);
  const loaded = { kind: 'loaded', rows: AREAS, badRows: 0, duplicates: 0, evicted: [] };
  expect(await child.load()).toEqual([
    loaded,
    expect.objectContaining({ kind: 'failed', cause: 'bad_download' }),
    loaded,
  ]);
  const db = openCache(join(dir(), 'cache-v1.db'), { reader: true });
  expect(readFile(db, JUNE)).toMatchObject({ sourceUpdated: 6 });
  expect(readFile(db, JULY)).toMatchObject({ sourceUpdated: 7 });
  db.close();
});

it('two processes that load one file into a new cache leave one whole copy, and a reader never sees less', async () => {
  // Each stores the file 15 times, one always with the value 1 and the other with 2.
  const copies = [1, 2].map((mw) => Array.from({ length: 15 }, () => publish(JULY, mw)));
  const processes = await Promise.all(copies.map(startLoads));
  let running = true;
  const loading = Promise.all(processes.map((child) => child.load())).finally(() => {
    running = false;
  });

  // Opened while they create it.
  const db = openCache(join(dir(), 'cache-v1.db'), { reader: true });
  const span = { from: utc('2026-07-01'), to: utc('2026-08-01') };
  const seen = new Set<string>();
  while (running) {
    const series = readSeries(db, { dataset: 'load', columns: ['load'], span });
    const values = new Set(series.flatMap((one) => Object.values(valuesOf(one))));
    seen.add(`${series.length} areas: ${[...values].join()}`);
    await new Promise((resolve) => setImmediate(resolve));
  }

  const replies = (await loading).flat();
  expect(replies).toHaveLength(30);
  expect(replies.filter(({ kind }) => kind !== 'loaded')).toEqual([]);
  const whole = [`${AREAS} areas: 1`, `${AREAS} areas: 2`];
  expect([...seen].filter((state) => state !== '0 areas: ' && !whole.includes(state))).toEqual([]);
  expect(whole.some((state) => seen.has(state))).toBe(true);
  const count = (table: string) => db.prepare(`select count(*) n from ${table}`).get()?.n;
  expect(['file', 'series', 'day'].map(count)).toEqual([1, AREAS, AREAS]);
  expect(db.prepare('pragma integrity_check').get()).toEqual({ integrity_check: 'ok' });
  db.close();
});

it('the services as startup builds them bring a published file from the platform to the reader', async () => {
  // Ten rows of the platform's price file for July 2026.
  const excerpt = fileURLToPath(
    new URL('../fixtures/upstream/prices-2026-07.tsv', import.meta.url),
  );
  const name = '2026_07_EnergyPrices_12.1.D_r3.1';
  const { child, exited } = start('child-serve.ts', dir(), name, excerpt);
  const output = text(child.stdout ?? process.stdin);
  await exited;
  const call = {
    ready: [
      {
        file: { dataset: 'prices', period: '2026-07' },
        duplicates: 0,
        sourceUpdated: utc('2026-12-11 20:47') + 56,
      },
    ],
    pending: [],
  };
  expect(JSON.parse(await output)).toEqual({
    calls: [call, call],
    requests: ['login', 'log', `file ${name}.csv`],
  });
  expect(readdirSync(join(dir(), 'tmp'))).toEqual([]);

  const db = openCache(join(dir(), 'cache-v1.db'), { reader: true });
  const series = readSeries(db, {
    dataset: 'prices',
    columns: ['price'],
    span: { from: utc('2026-07-01'), to: utc('2026-08-01') },
  }).map(plain);
  db.close();
  const hour = (...prices: number[]) =>
    Object.fromEntries(
      prices.map((price, i) => [`2026-07-07 09:${['00', '15', '30', '45'][i]}`, price]),
    );
  const base = { column: 'price', currency: 'EUR', minutes: 15 };
  expect(series).toEqual(
    expect.arrayContaining([
      // The hour from 11:00 in Germany: 4.92 on average, with one interval below zero.
      {
        ...base,
        area: '10Y1001A1001A82H',
        item: 'day_ahead:1',
        values: hour(18.22, 1.48, 0, -0.01),
      },
      {
        ...base,
        area: '10Y1001A1001A82H',
        item: 'day_ahead:2',
        values: hour(3.42, 12.46, 9.3, 2.02),
      },
      {
        ...base,
        area: '10YDK-1--------W',
        item: 'day_ahead',
        values: { '2026-07-01 22:00': 167.37 },
      },
      {
        ...base,
        area: '10YDK-1--------W',
        item: 'day_ahead:2',
        values: { '2026-07-01 22:00': 167.369995 },
      },
    ]),
  );
  expect(series).toHaveLength(4);
});
