/**
 * @fileoverview Brings the files a call needs into the cache, and holds them there while it reads.
 * @module services/cache/loader
 */

import type { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { internalError, McpError, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { logger, requestContextService } from '@cyanheads/mcp-ts-core/utils';
import type { Account } from '@/config/server-config.js';
import type { CachePaths } from '@/services/cache/cache-dir.js';
import type { LoadJob, LoadReply } from '@/services/cache/load-file.js';
import { readFile } from '@/services/cache/reader.js';
import { DamagedZipError } from '@/services/cache/zip.js';
import { createAuth } from '@/services/entsoe/auth.js';
import { createFileLibrary, createPost, formatChanged } from '@/services/entsoe/client.js';
import { createUpstreamFiles, type ExportedFile, keyOf } from '@/services/entsoe/export-log.js';
import type { FileKey } from '@/services/types.js';

const BUDGET_MS = 45_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;
const LOADS_AT_ONCE = 4;
const DAY_SECONDS = 86_400;

/** What became of the files a call asked for. Disposing it releases them for eviction. */
export interface EnsureResult extends Disposable {
  /** Files that don't exist upstream. */
  absent: FileKey[];
  /** Files that couldn't be loaded and have no stored copy. */
  failed: { error: McpError; file: FileKey }[];
  /** Files still loading when the time was up. */
  pending: FileKey[];
  /**
   * Stored files, current unless `stale` is set: a sentence for the caller on why the copy may not be the newest. `error` is
   * there when loading a newer one failed.
   */
  ready: {
    duplicates: number;
    error?: McpError;
    file: FileKey;
    sourceUpdated: number;
    stale?: string;
  }[];
}

/** Loads files on demand, one load per file however many calls want it. */
export interface Loader {
  /** Aborts the loads that are running, and resolves when nothing of them is left. A call still waiting fails. */
  dispose(): Promise<void>;
  /**
   * Resolves when every file is settled or `budgetMs` (45 seconds by default) has passed; loading goes on after that.
   * Throws the cause when none of the files is usable. Tools call it through `withFiles()`.
   */
  ensure(
    files: readonly FileKey[],
    opts: { budgetMs?: number; signal: AbortSignal },
  ): Promise<EnsureResult>;
}

/** What the loader works with. `db` and `paths` prepare the cache directory on their first call. */
export interface LoaderDeps {
  account: Account | undefined;
  cacheMaxMb: number;
  /** The main thread's connection, which can only read. */
  db: () => DatabaseSync;
  now: () => number;
  paths: () => CachePaths;
  /** Stores the downloaded files. A worker thread unless given. */
  worker?: LoadWorker;
}

/** Runs load jobs one at a time, in order. */
export interface LoadWorker {
  /** Stops at once. The running job and those that wait fail. */
  dispose(): Promise<void>;
  /** `job` is called when its turn comes. Never rejects. */
  run(job: () => LoadJob): Promise<LoadReply>;
}

type Settled = { error: McpError; kind: 'failed' } | { kind: 'absent' } | { kind: 'current' };

/** Starts nothing: the first `ensure()` does. */
export function createLoader({
  account,
  cacheMaxMb,
  db,
  now,
  paths,
  worker = createLoadWorker(),
}: LoaderDeps): Loader {
  // Requests end with the loader and never with a call, since other calls can want the same file.
  const life = new AbortController();
  const post = createPost(life.signal);
  const library = createFileLibrary(createAuth(account, post), post);
  const upstream = createUpstreamFiles(library, () => paths().tmp, now);
  const inTurn = createQueue(LOADS_AT_ONCE);

  const loads = new Map<string, Promise<Settled>>();
  /** What each call has set going, for as long as that takes, whether the call still waits or not. */
  const running = new Set<Promise<unknown>>();
  /** The files of each call in progress. */
  const held = new Set<readonly FileKey[]>();
  /** Files read since the last job. */
  const read = new Map<string, FileKey>();
  /** Files in a shape this version can't read, not downloaded again until upstream rebuilds them. */
  const unreadable = new Map<string, { error: McpError; exported: number }>();

  /** Makes sure that the stored copy is the current one, joining a load that is running already. */
  async function bring(file: FileKey): Promise<Settled> {
    const key = keyOf(file);
    const loading = loads.get(key);
    if (loading) return loading;
    if (file.dataset === 'units') {
      const stored = readFile(db(), file);
      if (stored && now() - stored.loadedAt < DAY_SECONDS) return { kind: 'current' };
    }
    let listed: ExportedFile | undefined;
    try {
      listed = await upstream.find(file);
    } catch (error) {
      return { kind: 'failed', error: toMcpError(error) };
    }
    life.signal.throwIfAborted();
    if (!listed) return { kind: 'absent' };
    const stored = readFile(db(), file);
    if (stored && stored.sourceUpdated >= listed.exported) return { kind: 'current' };
    const known = unreadable.get(key);
    if (known?.exported === listed.exported) return { kind: 'failed', error: known.error };
    return loads.get(key) ?? startLoad(key, listed);
  }

  function startLoad(key: string, listed: ExportedFile): Promise<Settled> {
    const load = async (): Promise<Settled> => {
      try {
        await inTurn(() =>
          library.download(listed, { dir: paths().tmp, timeoutMs: DOWNLOAD_TIMEOUT_MS }, (zip) =>
            store(listed, zip),
          ),
        );
        return { kind: 'current' };
      } catch (cause) {
        const error = toMcpError(cause);
        const { reason } = error.data ?? {};
        if (reason === 'upstream_format_changed') {
          unreadable.set(key, { error, exported: listed.exported });
        }
        if (!life.signal.aborted) {
          const detail = error.cause instanceof Error ? error.cause.message : undefined;
          logger.warning(
            'Loading a file failed',
            contextOf(listed.file, { reason, problem: error.message, detail }),
          );
        }
        return { kind: 'failed', error };
      }
    };
    const settled = load().finally(() => loads.delete(key));
    loads.set(key, settled);
    return settled;
  }

  async function store({ exported, file }: ExportedFile, zip: string): Promise<void> {
    let marked: FileKey[] = [];
    const reply = await worker.run(() => {
      marked = [...read.values()];
      read.clear();
      return {
        cacheMaxMb,
        db: paths().db,
        file,
        keep: [...held].flat(),
        read: marked,
        sourceUpdated: exported,
        zip,
      };
    });
    if (reply.kind === 'loaded') {
      const { badRows, duplicates, evicted, rows } = reply;
      const context = contextOf(file, { rows, badRows, duplicates, evicted: evicted.length });
      // Nothing else shows that the format has changed in part.
      if (badRows > 0) logger.warning('Loaded a file without the rows that made no sense', context);
      else logger.info('Loaded a file', context);
      return;
    }
    for (const other of marked) read.set(keyOf(other), other);
    switch (reply.cause) {
      case 'bad_download':
        throw new DamagedZipError(reply.message);
      case 'format_changed':
        throw formatChanged(
          `ENTSO-E's ${file.dataset} file for ${file.period} no longer has the shape this version reads.`,
          reply.message,
        );
      case 'cache_error':
        // The file can be in all the same, when it was making room for the next one that failed.
        if ((readFile(db(), file)?.sourceUpdated ?? 0) < exported) throw new Error(reply.message);
        logger.warning(
          'Making room in the cache failed',
          contextOf(file, { detail: reply.message }),
        );
    }
  }

  return {
    async ensure(files, { budgetMs = BUDGET_MS, signal }) {
      const stop = AbortSignal.any([signal, life.signal]);
      stop.throwIfAborted();
      const wanted = [...new Map(files.map((file) => [keyOf(file), file])).values()];
      held.add(wanted);
      const release = () => void held.delete(wanted);
      try {
        // Fails here when the cache directory can't be written, before anything is downloaded.
        db();
        const settled = new Map<FileKey, Settled>();
        const settleAll = async () => {
          try {
            await Promise.all(wanted.map(async (file) => settled.set(file, await bring(file))));
          } finally {
            running.delete(all);
          }
        };
        const all: Promise<void> = settleAll();
        running.add(all);
        await waitFor(all, budgetMs, stop);

        const result: EnsureResult = {
          absent: [],
          failed: [],
          pending: [],
          ready: [],
          [Symbol.dispose]: release,
        };
        for (const file of wanted) {
          const state = settled.get(file);
          const stored = readFile(db(), file);
          if (stored) {
            const { duplicates, sourceUpdated } = stored;
            const stale = whyStale(state, loads.has(keyOf(file)));
            result.ready.push({
              duplicates,
              file,
              sourceUpdated,
              ...(stale && { stale }),
              ...(state?.kind === 'failed' && { error: state.error }),
            });
            read.set(keyOf(file), file);
          } else if (state?.kind === 'absent') {
            result.absent.push(file);
          } else if (state?.kind === 'failed') {
            result.failed.push({ error: state.error, file });
          } else {
            result.pending.push(file);
          }
        }
        const [failure] = result.failed;
        if (failure && result.ready.length === 0 && result.pending.length === 0) {
          throw failure.error;
        }
        return result;
      } catch (error) {
        release();
        throw error;
      }
    },

    async dispose() {
      life.abort(serviceUnavailable('The server is shutting down.'));
      await worker.dispose();
      await Promise.allSettled([...running, ...loads.values()]);
    },
  };
}

/** Why a stored copy may not be the newest, or undefined when it is. A file without a state was still being looked up or loaded. */
function whyStale(state: Settled | undefined, loading: boolean): string | undefined {
  switch (state?.kind) {
    case 'current':
      return;
    case 'failed':
      return state.error.message;
    case 'absent':
      return 'The platform no longer lists this file.';
    case undefined:
      return loading
        ? 'A newer one was still loading. Repeat the call to get it.'
        : "Whether there is a newer one wasn't known in time. Repeat the call to check.";
    default:
      return state satisfies never;
  }
}

/**
 * What isn't classified by now went wrong on this machine: a full disk, a file that can't be written. The cause can hold a
 * local path, so it stays out of what the caller reads.
 */
function toMcpError(cause: unknown): McpError {
  if (cause instanceof McpError) return cause;
  return internalError(
    "Storing a file in the server's cache directory failed. Check that its disk has room and that the server can write there, or set EUROGRID_CACHE_DIR to another directory and restart it.",
    { reason: 'cache_error', variable: 'EUROGRID_CACHE_DIR' },
    { cause },
  );
}

function contextOf({ dataset, period }: FileKey, details: Record<string, unknown>) {
  return requestContextService.createRequestContext({
    operation: 'cache load',
    additionalContext: { dataset, period, ...details },
  });
}

/** Resolves once `work` has, or after `ms`. Rejects when `work` or `signal` does so first. */
async function waitFor(work: Promise<unknown>, ms: number, signal: AbortSignal): Promise<void> {
  const { promise: stopped, reject, resolve } = Promise.withResolvers<void>();
  const timer = setTimeout(resolve, ms);
  const abort = () => reject(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  try {
    await Promise.race([work, stopped]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}

/** Runs at most `most` tasks at once, the others in the order they came. */
function createQueue(most: number): <T>(task: () => Promise<T>) => Promise<T> {
  let free = most;
  const waiting: (() => void)[] = [];
  return async (task) => {
    if (free > 0) free--;
    else await new Promise<void>((go) => waiting.push(go));
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free++;
    }
  };
}

/** A thread that starts with the first job and ends when none is left. After it dies, the next job starts a new one. */
export function createLoadWorker(entry = new URL('./load-worker.js', import.meta.url)): LoadWorker {
  let thread: Worker | undefined;
  let answer: ((reply: LoadReply) => void) | undefined;
  let jobs = 0;
  let last: Promise<unknown> = Promise.resolve();
  let disposed = false;

  function start(): Worker {
    const started = new Worker(entry);
    const died = (error?: unknown) => {
      // Its exit follows an error, and by then another thread can have taken over.
      if (thread !== started) return;
      thread = undefined;
      answer?.(notStored(error));
    };
    started.on('message', (reply: LoadReply) => answer?.(reply));
    started.on('error', died);
    started.on('exit', () => died());
    return started;
  }

  async function stop(): Promise<void> {
    const stopping = thread;
    thread = undefined;
    await stopping?.terminate();
  }

  async function handOver(job: () => LoadJob): Promise<LoadReply> {
    if (disposed) return notStored();
    const { promise, resolve } = Promise.withResolvers<LoadReply>();
    answer = resolve;
    try {
      thread ??= start();
      thread.postMessage(job());
    } catch (error) {
      return notStored(error);
    }
    return await promise;
  }

  return {
    run(job) {
      jobs++;
      const reply = last.then(() => handOver(job));
      last = reply.then(async () => {
        jobs--;
        if (jobs === 0) await stop();
      });
      return reply;
    },
    async dispose() {
      disposed = true;
      await stop();
      answer?.(notStored());
      await last;
    },
  };
}

function notStored(error?: unknown): LoadReply {
  return {
    kind: 'failed',
    cause: 'cache_error',
    message: error instanceof Error ? error.message : 'The thread that stores files stopped.',
  };
}
