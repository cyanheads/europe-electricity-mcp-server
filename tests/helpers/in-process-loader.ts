/**
 * @fileoverview A real loader whose parser runs in the test's own process, since only the built server can start its thread
 * everywhere.
 * @module tests/helpers/in-process-loader
 */

import type { DatabaseSync } from 'node:sqlite';
import { openCache } from '@/services/cache/cache-db.js';
import { type CachePaths, prepareCacheDir } from '@/services/cache/cache-dir.js';
import { type LoadJob, type LoadReply, loadFile } from '@/services/cache/load-file.js';
import { createLoader, type Loader, type LoaderDeps } from '@/services/cache/loader.js';
import { ACCOUNT } from './fake-platform.js';

export interface LoaderRig {
  /** Disposes every loader and closes the cache. */
  close(): Promise<void>;
  /** A new loader on the same cache, as after a restart. `store` replaces what becomes of a job. */
  create(opts?: Partial<LoaderDeps> & { store?: (job: LoadJob) => Promise<LoadReply> }): Loader;
  db: DatabaseSync;
  /** The jobs handed to the parser, in order. */
  jobs: LoadJob[];
  /** The time in epoch seconds, by the clock the test sets. */
  now(): number;
  paths: CachePaths;
}

/** Opens a cache in `dir` for loaders that log in with the account the fake platform accepts. */
export function openLoaderRig(dir: string): LoaderRig {
  const paths = prepareCacheDir(dir);
  const db = openCache(paths.db, { reader: true });
  const jobs: LoadJob[] = [];
  const loaders: Loader[] = [];
  const now = () => Math.floor(Date.now() / 1000);
  return {
    db,
    jobs,
    now,
    paths,
    create({ store = loadFile, ...deps } = {}) {
      const loader = createLoader({
        account: ACCOUNT,
        cacheMaxMb: 2048,
        db: () => db,
        now,
        paths: () => paths,
        worker: {
          run: (job) => {
            const next = job();
            jobs.push(next);
            return store(next);
          },
          dispose: async () => {},
        },
        ...deps,
      });
      loaders.push(loader);
      return loader;
    },
    async close() {
      await Promise.all(loaders.map((loader) => loader.dispose()));
      db.close();
    },
  };
}
