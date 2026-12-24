/**
 * @fileoverview The thread that parses and stores files: when it starts and ends, and what a job gets when it dies.
 * @module services/cache/load-thread
 */

import { Worker } from 'node:worker_threads';
import type { LoadJob, LoadReply } from '@/services/cache/load-file.js';

/** Runs load jobs one at a time, required jobs ahead of optional ones. */
export interface LoadWorker {
  /** Stops at once. The running job and those that wait fail. */
  dispose(): Promise<void>;
  /** `job` is called when its turn comes. Never rejects. */
  run(job: () => LoadJob, opts?: { optional?: boolean }): Promise<LoadReply>;
}

interface QueuedJob {
  job: () => LoadJob;
  resolve: (reply: LoadReply) => void;
}

/** A thread that starts with the first job and ends when none is left. After it dies, the next job starts a new one. */
export function createLoadWorker(entry = new URL('./load-worker.js', import.meta.url)): LoadWorker {
  let thread: Worker | undefined;
  let answer: ((reply: LoadReply) => void) | undefined;
  let busy = false;
  let idle: Promise<void> = Promise.resolve();
  let disposed = false;
  const required: QueuedJob[] = [];
  const optional: QueuedJob[] = [];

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
      return await promise;
    } catch (error) {
      return notStored(error);
    } finally {
      if (answer === resolve) answer = undefined;
    }
  }

  async function drain(): Promise<void> {
    busy = true;
    try {
      for (;;) {
        const next = required.shift() ?? optional.shift();
        if (next) {
          next.resolve(await handOver(next.job));
          continue;
        }
        await stop();
        if (required.length === 0 && optional.length === 0) break;
      }
    } finally {
      busy = false;
    }
  }

  return {
    run(job, opts = {}) {
      if (disposed) return Promise.resolve(notStored());
      const { promise, resolve } = Promise.withResolvers<LoadReply>();
      (opts.optional ? optional : required).push({ job, resolve });
      if (!busy) idle = drain();
      return promise;
    },
    async dispose() {
      disposed = true;
      await stop();
      answer?.(notStored());
      await idle;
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
