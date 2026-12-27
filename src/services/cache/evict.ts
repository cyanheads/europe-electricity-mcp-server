/**
 * @fileoverview Keeps the cache under its size limit by dropping the closed periods read longest ago. Runs in the worker.
 * @module services/cache/evict
 */

import type { DatabaseSync } from 'node:sqlite';
import type { DatasetId, FileKey } from '@/services/types.js';

const MB = 1024 * 1024;

/** The tables whose rows belong to a file, apart from `day`, whose rows belong to a series. */
const TABLES = ['series', 'notice', 'unit', 'capacity', 'storage_level', 'load_range', 'reserve'];

type FileRow = { dataset: DatasetId; id: number; period: string };

/**
 * Returns the files it dropped. Files in `keep`, and any from the previous month on, stay even above the limit. `now` is
 * epoch seconds. After an error the caller closes the connection, which undoes an unfinished deletion.
 */
export function evict(
  db: DatabaseSync,
  opts: { cacheMaxMb: number; keep: readonly FileKey[]; now: number },
): FileKey[] {
  const now = new Date(opts.now * 1000);
  const previousMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1))
    .toISOString()
    .slice(0, 7);
  const kept = new Set(opts.keep.map(({ dataset, period }) => `${dataset} ${period}`));
  // A year file is compared by its year. `all` sorts after every digit, so a single-file dataset always stays.
  const closed = db.prepare(
    'select id, dataset, period from file where period < substr(?, 1, length(period)) order by last_used, period, id',
  );

  const evicted: FileKey[] = [];
  while (usedBytes(db) > opts.cacheMaxMb * MB) {
    // Chosen under the write lock, because another process can evict or reload the same file.
    db.exec('begin immediate');
    const files = closed.all(previousMonth) as FileRow[];
    const oldest = files.find(({ dataset, period }) => !kept.has(`${dataset} ${period}`));
    if (oldest) deleteFile(db, oldest.id);
    db.exec('commit');
    if (!oldest) break;
    evicted.push({ dataset: oldest.dataset, period: oldest.period });
  }
  if (evicted.length > 0) db.exec('pragma incremental_vacuum');
  return evicted;
}

/** Deletes a stored file with all its rows. Call it inside a transaction. */
export function deleteFile(db: DatabaseSync, id: number): void {
  db.prepare('delete from day where series_id in (select id from series where file_id = ?)').run(
    id,
  );
  for (const table of TABLES) db.prepare(`delete from ${table} where file_id = ?`).run(id);
  db.prepare('delete from file where id = ?').run(id);
}

/** Pages that a deletion freed don't count: the next load reuses them. */
function usedBytes(db: DatabaseSync): number {
  const pragma = (name: string) => Number(db.prepare(`pragma ${name}`).get()?.[name]);
  return (pragma('page_count') - pragma('freelist_count')) * pragma('page_size');
}
