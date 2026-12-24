/**
 * @fileoverview Puts published text through the server's own parser into a cache file.
 * @module tests/helpers/load-text
 */

import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { openCache } from '@/services/cache/cache-db.js';
import { type LoadJob, type LoadReply, loadFile } from '@/services/cache/load-file.js';
import type { FileKey } from '@/services/types.js';
import { type PublishedRow, publishedText, zipOf } from './published-files.js';

/** Loads `content` as `file` into `cache.db` in `dir`. Bytes are taken as the zip itself, text is zipped first. */
export async function loadText(
  dir: string,
  file: FileKey,
  content: string | Uint8Array,
  job: Partial<LoadJob> = {},
): Promise<LoadReply> {
  const zip = join(dir, `${randomUUID()}.zip`);
  writeFileSync(zip, typeof content === 'string' ? zipOf(content) : content);
  return await loadFile({
    cacheMaxMb: 2048,
    db: join(dir, 'cache.db'),
    file,
    keep: [],
    read: [],
    sourceUpdated: Date.UTC(2026, 11, 24, 4) / 1000,
    zip,
    ...job,
  });
}

/** Loads rows under the published header, hands the cache to `read`, and closes it. Fails when the file isn't loaded. */
export async function loadRows<T>(
  dir: string,
  file: FileKey,
  rows: readonly PublishedRow[],
  read: (db: DatabaseSync, reply: Extract<LoadReply, { kind: 'loaded' }>) => T,
): Promise<T> {
  const reply = await loadText(dir, file, publishedText(file.dataset, rows));
  if (reply.kind !== 'loaded') throw new Error(`Not loaded: ${reply.cause}, ${reply.message}`);
  const db = openCache(join(dir, 'cache.db'), { reader: true });
  try {
    return read(db, reply);
  } finally {
    db.close();
  }
}
