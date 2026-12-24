/**
 * @fileoverview Worker thread entry: takes one `LoadJob` message at a time and answers each with a `LoadReply`.
 * @module services/cache/load-worker
 */

import { on } from 'node:events';
import { parentPort } from 'node:worker_threads';
import { type LoadJob, loadFile } from '@/services/cache/load-file.js';

if (!parentPort) throw new Error('load-worker only runs as a worker thread.');

// The iterator queues a job that arrives while another is loading.
for await (const [job] of on(parentPort, 'message') as AsyncIterable<[LoadJob]>) {
  parentPort.postMessage(await loadFile(job));
}
