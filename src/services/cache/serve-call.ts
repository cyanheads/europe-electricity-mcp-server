/**
 * @fileoverview How a tool reads the cache: load the files, hold them, read in slices, and start over once if one disappears.
 * @module services/cache/serve-call
 */

import type { DatabaseSync } from 'node:sqlite';
import type { Context } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { getServices } from '@/services/app-services.js';
import type { SeriesDataset } from '@/services/cache/cache-db.js';
import type { EnsureResult } from '@/services/cache/loader.js';
import {
  inReadTransaction,
  newestInterval,
  readFile,
  type SeriesQuery,
} from '@/services/cache/reader.js';
import { monthsOf } from '@/services/time/window.js';
import type { Eic, FileKey, Span } from '@/services/types.js';

/**
 * How long one tool call waits for downloads, over all its `withFiles()` together. Many clients give a call 60 seconds, and
 * reading a long window for many areas takes a good part of them.
 */
const CALL_BUDGET_MS = 30_000;
const DAY_SECONDS = 86_400;

/** Reads one slice on one snapshot of the cache. Use the reader functions on the `db` it passes, and nothing asynchronous. */
export type ReadSlice = <T>(slice: (db: DatabaseSync) => T) => T;

/** Another process sharing the cache dropped a file between loading and reading it. */
class FileEvicted extends McpError {
  constructor(file: FileKey) {
    super(
      JsonRpcErrorCode.ServiceUnavailable,
      `The stored ${file.dataset} file for ${file.period} was removed while it was being read.`,
      { reason: 'upstream_unavailable', retryable: true },
    );
  }
}

/**
 * Loads `files`, then runs `use` while they are held. `ensured` says what became of each file and goes to `buildEnvelope()`;
 * every read goes through `read`. `use` runs a second time when another process evicted a file in between, so it must only
 * read and return.
 */
export function withFiles<T>(
  ctx: Context,
  files: readonly FileKey[],
  use: (ensured: EnsureResult, read: ReadSlice) => Promise<T> | T,
): Promise<T> {
  return runWithFiles(ctx, files, use, false);
}

/**
 * Loads optional side-data `files` behind required work using the remaining call budget, holds them while `use` reads, and
 * catches operational `McpError`s into `{ error }`. Caller cancellation and programmer errors still throw.
 */
export async function withOptionalFiles<T>(
  ctx: Context,
  files: readonly FileKey[],
  use: (ensured: EnsureResult, read: ReadSlice) => Promise<T> | T,
): Promise<{ ensured: EnsureResult; value: T } | { error: McpError }> {
  try {
    return await runWithFiles(
      ctx,
      files,
      async (ensured, read) => ({ ensured, value: await use(ensured, read) }),
      true,
    );
  } catch (error) {
    if (ctx.signal.aborted || !(error instanceof McpError)) throw error;
    return { error };
  }
}

async function runWithFiles<T>(
  ctx: Context,
  files: readonly FileKey[],
  use: (ensured: EnsureResult, read: ReadSlice) => Promise<T> | T,
  optional: boolean,
): Promise<T> {
  const attempt = async () => {
    const { db, loader } = getServices();
    const spentMs = Date.now() - Date.parse(ctx.timestamp);
    using ensured = await loader.ensure(files, {
      signal: ctx.signal,
      budgetMs: Math.max(0, CALL_BUDGET_MS - spentMs),
      ...(optional && { optional: true }),
    });
    const read: ReadSlice = (slice) =>
      inReadTransaction(db(), () => {
        for (const { file } of ensured.ready) {
          if (!readFile(db(), file)) throw new FileEvicted(file);
        }
        return slice(db());
      });
    return await use(ensured, read);
  };
  try {
    return await attempt();
  } catch (error) {
    if (!(error instanceof FileEvicted)) throw error;
    return attempt();
  }
}

/** The files an answer is made from: the stored ones of each of these results. */
export function filesRead(results: readonly EnsureResult[]): FileKey[] {
  return results.flatMap(({ ready }) => ready.map(({ file }) => file));
}

/** What `newestPublished()` found. */
export interface NewestPublished {
  /** What became of the files it read. One that is pending or failed can hold newer values, so the answer has to name it. */
  ensured: EnsureResult;
  /** By area. Without an entry nothing was found in this month and the last. */
  newest: Map<Eic, Span>;
}

/**
 * The newest published interval of each area, for a window that has no end of its own: from the current UTC month, and for
 * areas it holds nothing for, the month before. Near the end of a month the next one is read too, since day-ahead data for
 * tomorrow lies there. Fails only when neither month has a usable file.
 */
export async function newestPublished<D extends SeriesDataset>(
  ctx: Context,
  q: Omit<SeriesQuery<D>, 'span'>,
): Promise<NewestPublished> {
  const now = getServices().now();
  const today = new Date(now * 1000);
  const previousMonth = Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1) / 1000;
  const newestIn = (span: Span) =>
    withFiles(
      ctx,
      monthsOf(span).map((period): FileKey => ({ dataset: q.dataset, period })),
      (ensured, read): NewestPublished => ({
        ensured,
        newest: read((db) => newestInterval(db, q, filesRead([ensured]))),
      }),
    );

  const recent = { from: now, to: now + 2 * DAY_SECONDS };
  try {
    const found = await newestIn(recent);
    const { newest } = found;
    if (q.areas ? q.areas.every((area) => newest.has(area)) : newest.size > 0) return found;
  } catch (error) {
    // This month's file can't be had. The last one may be stored, and the second try names what is missing.
    if (!(error instanceof McpError)) throw error;
  }
  return newestIn({ from: previousMonth, to: recent.to });
}
