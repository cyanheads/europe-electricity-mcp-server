/**
 * @fileoverview The thread that stores files: when it runs, and what happens when it stops. Small scripts stand in for the parser,
 * which `tests/integration/loading-worker.int.test.ts` runs in a real thread.
 * @module tests/services/cache/load-worker.test
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { LoadJob } from '@/services/cache/load-file.js';
import { createLoadWorker, type LoadWorker } from '@/services/cache/loader.js';
import { until } from '../../helpers/clock.js';
import { useTempDir } from '../../helpers/temp-dir.js';

const dir = useTempDir();
const workers: LoadWorker[] = [];
afterEach(async () => {
  await Promise.all(workers.splice(0).map((worker) => worker.dispose()));
});

/** A worker whose thread notes its start in `threads.txt` and answers a job by the word in the job's `zip`. */
function create(): LoadWorker {
  const script = join(dir(), 'thread.mjs');
  const threads = join(dir(), 'threads.txt');
  writeFileSync(threads, '');
  writeFileSync(
    script,
    `import { appendFileSync } from 'node:fs';
    import { parentPort } from 'node:worker_threads';
    appendFileSync(${JSON.stringify(threads)}, 'x');
    parentPort.on('message', ({ zip, sourceUpdated }) => {
      if (zip === 'exit') process.exit(7);
      if (zip === 'throw') throw new Error('out of memory');
      if (zip === 'silent') return appendFileSync(${JSON.stringify(threads)}, 's');
      parentPort.postMessage({ kind: 'loaded', rows: sourceUpdated, badRows: 0, duplicates: 0, evicted: [] });
    });`,
  );
  const worker = createLoadWorker(pathToFileURL(script));
  workers.push(worker);
  return worker;
}

const threads = () => readFileSync(join(dir(), 'threads.txt'), 'utf8');
const job =
  (zip: string, number = 0) =>
  (): LoadJob => ({
    cacheMaxMb: 1,
    db: '',
    file: { dataset: 'load', period: '2026-07' },
    keep: [],
    read: [],
    sourceUpdated: number,
    zip,
  });
const loaded = (number: number) => expect.objectContaining({ kind: 'loaded', rows: number });
const failed = (message: string) => ({ kind: 'failed', cause: 'cache_error', message });
const STOPPED = failed('The thread that stores files stopped.');

describe('jobs', () => {
  it('run one after the other in one thread, each made when its turn comes', async () => {
    const worker = create();
    const made: number[] = [];
    const run = (number: number) =>
      worker.run(() => {
        made.push(number);
        return job('ok', number)();
      });
    const first = run(1);
    const others = [run(2), run(3)];
    expect(await first).toEqual(loaded(1));
    expect(made.length).toBeLessThan(3);
    expect(await Promise.all(others)).toEqual([loaded(2), loaded(3)]);
    expect(made).toEqual([1, 2, 3]);
    expect(threads()).toBe('x');
  });

  it('start a new thread once the last one ended with nothing left to do', async () => {
    const worker = create();
    expect(await worker.run(job('ok', 1))).toEqual(loaded(1));
    expect(await worker.run(job('ok', 2))).toEqual(loaded(2));
    expect(threads()).toBe('xx');
  });

  it.each([
    ['exit', STOPPED],
    ['throw', failed('out of memory')],
  ])('fail when the thread dies on them (%s), and the next gets a new one', async (how, reply) => {
    const worker = create();
    const replies = [worker.run(job(how)), worker.run(job('ok', 2)), worker.run(job('ok', 3))];
    expect(await Promise.all(replies)).toEqual([reply, loaded(2), loaded(3)]);
    expect(threads()).toBe('xx');
  });

  it('that cannot be made fail with the cause, and the next one runs', async () => {
    const worker = create();
    const broken = worker.run(() => {
      throw new Error('no directory');
    });
    const next = worker.run(job('ok', 2));
    expect(await broken).toEqual(failed('no directory'));
    expect(await next).toEqual(loaded(2));
  });

  it('fail when there is no script to run', async () => {
    const worker = createLoadWorker(pathToFileURL(join(dir(), 'nowhere.mjs')));
    workers.push(worker);
    expect(await worker.run(job('ok'))).toMatchObject({ kind: 'failed', cause: 'cache_error' });
  });
});

describe('disposal', () => {
  it('fails the job that runs, those that wait and those that come later', async () => {
    const worker = create();
    const replies = [worker.run(job('silent')), worker.run(job('ok'))];
    await until(() => threads() === 'xs');
    await worker.dispose();
    expect(await Promise.all(replies)).toEqual([STOPPED, STOPPED]);
    expect(await worker.run(job('ok'))).toEqual(STOPPED);
    expect(threads()).toBe('xs');
  });

  it('can come before any job', async () => {
    await create().dispose();
    expect(threads()).toBe('');
  });
});
