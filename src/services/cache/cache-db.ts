/**
 * @fileoverview The cache's schema, what each column holds, and opening the file. The loader writes it; `reader.ts` reads it.
 * @module services/cache/cache-db
 */

import { rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { logger, requestContextService } from '@cyanheads/mcp-ts-core/utils';
import type { DatasetId } from '@/services/types.js';

/** Raise it with any change to `SCHEMA`: every version has a file of its own. */
export const SCHEMA_VERSION = 2;

/** Name of the database in the cache directory. */
export const CACHE_FILE = `cache-v${SCHEMA_VERSION}.db`;

/**
 * The value columns of each dataset kept as series, by `series.column_name`. Values are as published, with four exceptions
 * made on loading:
 *
 * - `net_positions` are signed: positive is export.
 * - `volume` is signed: positive for a surplus, negative for a deficit, 0 when symmetric.
 * - `status` holds an index into `STATUS_VALUES`, and `situation` one into `SITUATION_VALUES`; 0 is blank.
 *
 * `series.area` is the area, or the area the power leaves for `flows`, `schedules` and `offered_capacity`, whose `partner` is the area it enters.
 * `series.item` is a fuel of ours for `generation` and `wind_solar_forecast`, a unit code for `unit_generation` (with the
 * unit's name as `label`), and an auction for `prices`: the contract, then the sequence where one is published, as in
 * `day_ahead`, `day_ahead:1` or `intraday:3`.
 */
export const SERIES_COLUMNS = {
  prices: ['price'],
  load: ['load'],
  load_forecast: ['load'],
  wind_solar_forecast: ['day_ahead', 'intraday', 'current'],
  generation: ['output', 'consumption'],
  unit_generation: ['output', 'consumption'],
  flows: ['flow'],
  schedules: ['day_ahead', 'total'],
  net_positions: ['day_ahead', 'total'],
  offered_capacity: ['offered'],
  imbalance_prices: [
    'surplus',
    'surplus_scarcity',
    'surplus_incentive',
    'surplus_financial_neutrality',
    'deficit',
    'deficit_scarcity',
    'deficit_incentive',
    'deficit_financial_neutrality',
    'status',
  ],
  imbalance_volumes: ['volume', 'situation', 'status'],
} as const satisfies Partial<Record<DatasetId, readonly string[]>>;

/** A dataset kept as series. */
export type SeriesDataset = keyof typeof SERIES_COLUMNS;

/** A value column of `D`. */
export type SeriesColumn<D extends SeriesDataset> = (typeof SERIES_COLUMNS)[D][number];

/**
 * Epoch seconds throughout, apart from `day.day`, which counts UTC days since 1970. `day.v` is one Float64 per interval of
 * the day, NaN where nothing was published, and a day without any value has no row. `notice.type` and `notice.status` are as
 * published (`Planned`, `Active`); `load_range.horizon` is `week_ahead`, `month_ahead` or `year_ahead`.
 */
const SCHEMA = `
create table file(id integer primary key, dataset text not null, period text not null,
  source_updated integer not null, loaded_at integer not null, last_used integer not null,
  rows integer not null, duplicates integer not null, unique(dataset, period));
create table series(id integer primary key, file_id integer not null, column_name text not null,
  area text not null, partner text, item text, label text, currency text, minutes integer not null);
create index series_area on series(file_id, column_name, area);
create index series_item on series(file_id, item);
create table day(series_id integer not null, day integer not null, v blob not null,
  primary key(series_id, day)) without rowid;
create table notice(file_id integer not null, instance text not null, version integer not null, current integer not null,
  status text not null, type text, start integer, "end" integer, published integer,
  area text not null, area_types text, partner text, partner_types text,
  asset_codes text, asset_names text, asset_type text, fuel text, installed_mw real,
  min_mw real, reason text, comment text, segments text not null,
  history text, primary key(file_id, instance));
create index notice_window on notice(file_id, current, "end");
create table unit(file_id integer not null, unit_code text not null, plant_code text, unit_name text, plant_name text,
  fuel text, area text, area_types text, unit_mw real, plant_mw real, voltage_kv real, location text, status text,
  valid_from integer not null, valid_to integer);
create index unit_code on unit(unit_code);
create table capacity(file_id integer not null, area text not null, year integer not null, fuel text not null, mw real);
create table storage_level(file_id integer not null, area text not null, year integer not null, week integer not null, mwh real);
create table load_range(file_id integer not null, area text not null, horizon text not null, start integer not null,
  resolution text not null, min_mw real, max_mw real);
create table reserve(file_id integer not null, area text not null, instance text not null,
  delivery_start integer, delivery_end integer, procurement integer, horizon text, reserve_type text,
  product text, source text, direction text, resolution text not null, currency text, price_type text,
  first_start integer not null, last_start integer not null, periods text not null);
create index reserve_window on reserve(file_id, area, first_start);
`;

const BUSY_TIMEOUT_MS = 15_000;
const SQLITE_BUSY = 5;
/** `SQLITE_CORRUPT` and `SQLITE_NOTADB`. */
const UNREADABLE = new Set<number | undefined>([11, 26]);

/**
 * Opens the cache, creating the schema in a new file. The directory must exist. A `reader` can't write.
 *
 * Bun on macOS can't open a cold WAL file read-only, so a reader opens it read-write and then forbids writes. On a new
 * file the switch to WAL raises `SQLITE_BUSY` at once while another connection makes it, whatever `busy_timeout` says,
 * so that step is retried here.
 */
export function openCache(path: string, opts: { reader?: boolean } = {}): DatabaseSync {
  const db = new DatabaseSync(path);
  try {
    db.exec(`pragma busy_timeout=${BUSY_TIMEOUT_MS}`);
    const deadline = Date.now() + BUSY_TIMEOUT_MS;
    for (;;) {
      try {
        db.exec('pragma auto_vacuum=incremental; pragma journal_mode=wal');
        break;
      } catch (error) {
        if (resultCode(error) !== SQLITE_BUSY || Date.now() > deadline) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
    }
    db.exec('pragma synchronous=normal; pragma journal_size_limit=67108864');
    if (schemaVersion(db) !== SCHEMA_VERSION) {
      db.exec('begin immediate');
      if (schemaVersion(db) !== SCHEMA_VERSION) {
        db.exec(`${SCHEMA} pragma user_version=${SCHEMA_VERSION}`);
      }
      db.exec('commit');
    }
    if (opts.reader) db.exec('pragma query_only=1');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** Opens the cache as a `reader`. A file that isn't a readable database makes way for a new one: what it held can be downloaded. */
export function openOrReplace(path: string): DatabaseSync {
  try {
    return openCache(path, { reader: true });
  } catch (error) {
    if (!UNREADABLE.has(resultCode(error))) throw error;
    logger.warning(
      'Replaced a cache file that could not be read',
      requestContextService.createRequestContext({ operation: 'cache open' }),
    );
    for (const file of [path, `${path}-wal`, `${path}-shm`]) rmSync(file, { force: true });
    return openCache(path, { reader: true });
  }
}

function schemaVersion(db: DatabaseSync): unknown {
  return db.prepare('pragma user_version').get()?.user_version;
}

/** SQLite's result code. Its extended codes keep the primary one in the low byte. */
function resultCode(error: unknown): number | undefined {
  return error instanceof Error && 'errcode' in error && typeof error.errcode === 'number'
    ? error.errcode & 0xff
    : undefined;
}
