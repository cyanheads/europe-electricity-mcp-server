/**
 * @fileoverview Run by Bun as a process of its own: loads files through the server's real worker thread into a cache that others
 * share. Prints `ready`, waits for a line, and answers with the replies as one line of JSON.
 * @module tests/helpers/child-load
 */

import { once } from 'node:events';
import { prepareCacheDir } from '@/services/cache/cache-dir.js';
import { createLoadWorker } from '@/services/cache/load-thread.js';
import type { FileKey } from '@/services/types.js';

/** The argument, as JSON: the cache directory, and the files to load in order. */
export interface ChildLoads {
  dir: string;
  loads: { file: FileKey; sourceUpdated: number; zip: string }[];
}

const { dir, loads } = JSON.parse(process.argv[2] ?? '') as ChildLoads;
process.stdout.write('ready\n');
await once(process.stdin, 'data');

const { db } = prepareCacheDir(dir);
const worker = createLoadWorker();
const replies = await Promise.all(
  loads.map((load) => worker.run(() => ({ ...load, cacheMaxMb: 2048, db, keep: [], read: [] }))),
);
process.stdout.write(`${JSON.stringify(replies)}\n`);
// Nothing holds the process open now: it ends by itself, as the server does.
process.stdin.unref();
