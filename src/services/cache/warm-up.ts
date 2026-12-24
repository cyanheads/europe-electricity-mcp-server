/**
 * @fileoverview Keeps the current files loaded on a shared HTTP deployment, so that callers rarely wait for a download.
 * @module services/cache/warm-up
 */

import { setTimeout as sleep } from 'node:timers/promises';
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { logger, requestContextService } from '@cyanheads/mcp-ts-core/utils';
import { DATASETS } from '@/data/datasets.js';
import type { Loader } from '@/services/cache/loader.js';
import type { FileKey } from '@/services/types.js';

const INTERVAL_MS = 3_600_000;
/** Longer than any one file takes, both attempts included. */
const FILE_BUDGET_MS = 600_000;

/** Starts the hourly loop and returns the function that stops it. `now` is epoch seconds. */
export function startWarmUp(loader: Loader, now: () => number): () => Promise<void> {
  const stop = new AbortController();
  const { signal } = stop;
  const loop = async () => {
    try {
      for (;;) {
        await loadCurrent(loader, now(), signal);
        await sleep(INTERVAL_MS, undefined, { ref: false, signal });
      }
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  };
  const running = loop();
  return async () => {
    stop.abort();
    await running;
  };
}

/** One file at a time, so that a caller waits behind at most one. A rate limit or a refused login ends the pass. */
async function loadCurrent(loader: Loader, now: number, signal: AbortSignal): Promise<void> {
  for (const file of currentFiles(now)) {
    const reason = await failureOf(loader, file, signal);
    // The loader has logged it. The other files can still load, unless the platform turned the server away.
    if (reason === 'rate_limited' || reason === 'credential_rejected') {
      logger.warning(
        'The warm-up stopped until the next hour',
        requestContextService.createRequestContext({
          operation: 'cache warm-up',
          additionalContext: { reason },
        }),
      );
      return;
    }
  }
}

/** Loads one file. Returns why that failed, whether or not a stored copy stands in for it, or undefined. */
async function failureOf(loader: Loader, file: FileKey, signal: AbortSignal): Promise<unknown> {
  try {
    using ensured = await loader.ensure([file], {
      budgetMs: FILE_BUDGET_MS,
      optional: file.dataset === 'offered_capacity',
      signal,
    });
    return ensured.ready[0]?.error?.data?.reason;
  } catch (error) {
    signal.throwIfAborted();
    return error instanceof McpError ? error.data?.reason : undefined;
  }
}

/** This month and the last of every monthly dataset but the long-term forecasts, this year's reservoirs, and the single files. */
function currentFiles(now: number): FileKey[] {
  const today = new Date(now * 1000);
  const [year, month] = [today.getUTCFullYear(), today.getUTCMonth()];
  const months = [month, month - 1].map((m) =>
    new Date(Date.UTC(year, m)).toISOString().slice(0, 7),
  );
  const periods = { all: ['all'], month: months, year: [String(year)] };
  return Object.values(DATASETS)
    .filter(({ id }) => id !== 'load_forecast_long')
    .flatMap(({ id, span }) => periods[span].map((period) => ({ dataset: id, period })));
}
