/**
 * @fileoverview Parses one downloaded file and replaces its stored copy in one transaction. Runs in the worker.
 * @module services/cache/load-file
 */

import type { DatabaseSync } from 'node:sqlite';
import { openCache } from '@/services/cache/cache-db.js';
import { collectNotices } from '@/services/cache/collect-notices.js';
import { collectSeries } from '@/services/cache/collect-series.js';
import { collectTable, type TableRows } from '@/services/cache/collect-tables.js';
import { deleteFile, evict } from '@/services/cache/evict.js';
import { collectReserves } from '@/services/cache/reserves.js';
import { FormatChangedError, readTsv, type TsvRow } from '@/services/cache/tsv.js';
import { DamagedZipError, unzip } from '@/services/cache/zip.js';
import type {
  DatasetId,
  FileKey,
  NoticeVersion,
  StoredNotice,
  StoredSeries,
} from '@/services/types.js';

/** One file to load, and the bookkeeping that rides along. */
export interface LoadJob {
  cacheMaxMb: number;
  /** Path of the cache database. */
  db: string;
  file: FileKey;
  /** Files that calls in progress need, never evicted. */
  keep: FileKey[];
  /** Files read since the last job, for `last_used`. */
  read: FileKey[];
  /** Epoch seconds, from the export log. */
  sourceUpdated: number;
  /** Path of the downloaded zip. */
  zip: string;
}

/** The worker's answer. */
export type LoadReply =
  | { badRows: number; duplicates: number; evicted: FileKey[]; kind: 'loaded'; rows: number }
  | {
      cause: 'bad_download' | 'cache_error' | 'format_changed';
      kind: 'failed';
      message: string;
    };

/** A file's rows, ready to be stored. */
interface Contents {
  duplicates: number;
  /** Inserts them for the file with this id, inside a transaction. */
  write(db: DatabaseSync, fileId: number): void;
}

interface Collector {
  add(row: TsvRow): void;
  finish(): Contents;
}

/**
 * Parses everything before it writes, so a failure leaves the stored copy as it was. Never rejects: whatever isn't the
 * download's fault or its format's is a `cache_error`. The zip stays where it is.
 */
export async function loadFile(job: LoadJob): Promise<LoadReply> {
  try {
    const { badRows, contents, rows } = await parse(job);
    const evicted = store(job, contents, rows);
    return { kind: 'loaded', rows, badRows, duplicates: contents.duplicates, evicted };
  } catch (error) {
    return {
      kind: 'failed',
      cause:
        error instanceof DamagedZipError
          ? 'bad_download'
          : error instanceof FormatChangedError
            ? 'format_changed'
            : 'cache_error',
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

async function parse({
  file,
  zip,
}: LoadJob): Promise<{ badRows: number; contents: Contents; rows: number }> {
  let collector!: Collector;
  let counts: { badRows: number; rows: number };
  try {
    counts = await readTsv(unzip(zip), (columns) => {
      collector = collectorFor(file.dataset, columns);
      return (row) => collector.add(row);
    });
  } catch (error) {
    // Damage can garble the header long before the checksum is reached, so read on: a damaged zip throws here instead.
    if (error instanceof FormatChangedError) for await (const _chunk of unzip(zip));
    throw error;
  }
  if (counts.rows === 0 && counts.badRows > 0) {
    throw new FormatChangedError(`None of the ${counts.badRows} rows could be read.`);
  }
  return { ...counts, contents: collector.finish() };
}

/** Replaces the stored copy, then makes room. The write lock is held for the inserts alone. */
function store(job: LoadJob, contents: Contents, rows: number): FileKey[] {
  const now = Math.floor(Date.now() / 1000);
  const { dataset, period } = job.file;
  const db = openCache(job.db);
  try {
    db.exec('begin immediate');
    const markRead = db.prepare('update file set last_used = ? where dataset = ? and period = ?');
    for (const file of job.read) markRead.run(now, file.dataset, file.period);
    const old = db
      .prepare('select id from file where dataset = ? and period = ?')
      .get(dataset, period);
    if (old) deleteFile(db, Number(old.id));
    const { lastInsertRowid } = db
      .prepare(
        'insert into file(dataset, period, source_updated, loaded_at, last_used, rows, duplicates) values(?, ?, ?, ?, ?, ?, ?)',
      )
      .run(dataset, period, job.sourceUpdated, now, now, rows, contents.duplicates);
    contents.write(db, Number(lastInsertRowid));
    db.exec('commit');
    return evict(db, { cacheMaxMb: job.cacheMaxMb, keep: [...job.keep, job.file], now });
  } finally {
    // Closing undoes whatever wasn't committed.
    db.close();
  }
}

function collectorFor(dataset: DatasetId, columns: string[]): Collector {
  switch (dataset) {
    case 'contracted_reserves':
      return collectReserves(columns);
    case 'hydro_storage':
    case 'installed_capacity':
    case 'load_forecast_long':
    case 'units': {
      const table = collectTable(dataset, columns);
      return {
        add: table.add,
        finish: () => {
          const records = table.finish();
          return {
            duplicates: 0,
            write(db, fileId) {
              const insert = db.prepare(INSERT_RECORD[dataset]);
              for (const record of records) insert.run({ fileId, ...record });
            },
          };
        },
      };
    }
    case 'generation_outages':
    case 'offshore_grid_outages':
    case 'transmission_asset_outages':
    case 'transmission_outages': {
      const collector = collectNotices(dataset, columns);
      return {
        add: collector.add,
        finish: () => {
          const notices = collector.finish();
          return { duplicates: 0, write: (db, fileId) => insertNotices(db, fileId, notices) };
        },
      };
    }
    default: {
      const collector = collectSeries(dataset, columns);
      return {
        add: collector.add,
        finish: () => {
          const { duplicates, series } = collector.finish();
          return { duplicates, write: (db, fileId) => insertSeries(db, fileId, series) };
        },
      };
    }
  }
}

/** The parameters are the fields of each dataset's record. */
const INSERT_RECORD: Readonly<Record<keyof TableRows, string>> = {
  hydro_storage:
    'insert into storage_level(file_id, area, year, week, mwh) values(:fileId, :area, :year, :week, :mwh)',
  installed_capacity:
    'insert into capacity(file_id, area, year, fuel, mw) values(:fileId, :area, :year, :fuel, :mw)',
  load_forecast_long: `insert into load_range(file_id, area, horizon, start, resolution, min_mw, max_mw)
    values(:fileId, :area, :horizon, :start, :resolution, :minMw, :maxMw)`,
  units: `insert into unit(file_id, unit_code, plant_code, unit_name, plant_name, fuel, area, area_types, unit_mw, plant_mw,
      voltage_kv, location, status, valid_from, valid_to)
    values(:fileId, :unitCode, :plantCode, :unitName, :plantName, :fuel, :area, :areaTypes, :unitMw, :plantMw,
      :voltageKv, :location, :status, :validFrom, :validTo)`,
};

function insertNotices(
  db: DatabaseSync,
  fileId: number,
  notices: readonly (StoredNotice & { history: NoticeVersion[] | null })[],
): void {
  const insert = db.prepare(
    `insert into notice(file_id, instance, version, current, status, type, start, "end", published, area, area_types, partner,
        partner_types, asset_codes, asset_names, asset_type, fuel, installed_mw, min_mw, reason, comment, segments, history)
      values(:fileId, :instance, :version, :current, :status, :type, :start, :end, :published, :area, :areaTypes, :partner,
        :partnerTypes, :assetCodes, :assetNames, :assetType, :fuel, :installedMw, :minMw, :reason, :comment, :segments, :history)`,
  );
  for (const { dataset: _dataset, ...notice } of notices) {
    insert.run({
      ...notice,
      fileId,
      current: Number(notice.current),
      segments: JSON.stringify(notice.segments),
      history: notice.history && JSON.stringify(notice.history),
    });
  }
}

function insertSeries(db: DatabaseSync, fileId: number, series: readonly StoredSeries[]): void {
  const insertOne = db.prepare(
    `insert into series(file_id, column_name, area, partner, item, label, currency, minutes)
      values(:fileId, :column, :area, :partner, :item, :label, :currency, :minutes)`,
  );
  const insertDay = db.prepare('insert into day(series_id, day, v) values(?, ?, ?)');
  for (const { days, ...identity } of series) {
    const { lastInsertRowid } = insertOne.run({ fileId, ...identity });
    for (const [day, { buffer, byteLength, byteOffset }] of days) {
      insertDay.run(lastInsertRowid, day, new Uint8Array(buffer, byteOffset, byteLength));
    }
  }
}
