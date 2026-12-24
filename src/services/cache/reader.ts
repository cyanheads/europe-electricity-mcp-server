/**
 * @fileoverview Every read of the cache. Synchronous and on the main thread, so ask for one area, border, unit or month at a time.
 *
 * Tools read through `withFiles()` in `serve-call.ts`, which puts each slice in one transaction and checks that its files
 * are still there. A period that isn't stored contributes nothing here; that alone doesn't mean nothing was published.
 *
 * @module services/cache/reader
 */

import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite';
import type { SeriesColumn, SeriesDataset } from '@/services/cache/cache-db.js';
import type {
  CapacityRow,
  DatasetId,
  Eic,
  FileKey,
  LoadRange,
  NoticeVersion,
  Span,
  StorageRow,
  StoredNotice,
  StoredSeries,
  UnitRecord,
} from '@/services/types.js';

const DAY_SECONDS = 86_400;

/** Which series to read. A filter left out matches everything; an empty one matches nothing. */
export interface SeriesQuery<D extends SeriesDataset = SeriesDataset> {
  areas?: readonly Eic[];
  /** Value columns, listed per dataset in `SERIES_COLUMNS`. */
  columns: readonly SeriesColumn<D>[];
  dataset: D;
  /** Fuels, unit codes or auctions, as `series.item` holds them. */
  items?: readonly string[];
  /** For flows and schedules, the area the power enters. */
  partners?: readonly Eic[];
  span: Span;
}

/** One stored file. Times are epoch seconds. */
export interface StoredFile {
  duplicates: number;
  id: number;
  loadedAt: number;
  sourceUpdated: number;
}

/**
 * Runs `read` on one snapshot of the cache. Reloading a file gives its series new ids, so reads that belong together share
 * one transaction. A nested call joins the outer one.
 */
export function inReadTransaction<T>(db: DatabaseSync, read: () => T): T {
  if (db.isTransaction) return read();
  db.exec('begin');
  try {
    return read();
  } finally {
    db.exec('commit');
  }
}

/** The stored copy of a file, or undefined when there is none. */
export function readFile(db: DatabaseSync, file: FileKey): StoredFile | undefined {
  return rowsOf<StoredFile>(
    db,
    'select id, source_updated sourceUpdated, loaded_at loadedAt, duplicates from file where dataset = ? and period = ?',
    [file.dataset, file.period],
  )[0];
}

/**
 * The series that match, one entry each with the files of the span joined. Days are whole UTC days, every one the span touches.
 * A series that changes resolution or currency inside the span is one entry for each; `label` is the newest.
 */
export function readSeries<D extends SeriesDataset>(
  db: DatabaseSync,
  q: SeriesQuery<D>,
): StoredSeries[] {
  if (q.span.to <= q.span.from) return [];
  return inReadTransaction(db, () => {
    const found = new Map<string, StoredSeries>();
    const byId: [id: number, series: StoredSeries][] = [];
    const files = rowsOf<{ id: number }>(
      db,
      'select id from file where dataset = ? and period between ? and ? order by period desc',
      [q.dataset, monthOf(q.span.from), monthOf(q.span.to - 1)],
    );
    for (const file of files) {
      for (const { id, ...fields } of seriesIn(db, file.id, q)) {
        const { label: _label, ...identity } = fields;
        const key = JSON.stringify(identity);
        let series = found.get(key);
        if (!series) {
          series = { ...fields, days: new Map() };
          found.set(key, series);
        }
        byId.push([id, series]);
      }
    }

    const first = Math.floor(q.span.from / DAY_SECONDS);
    const last = Math.floor((q.span.to - 1) / DAY_SECONDS);
    const days = db.prepare('select day, v from day where series_id = ? and day between ? and ?');
    for (const [id, series] of byId) {
      for (const row of days.all(id, first, last) as DayRow[]) {
        series.days.set(row.day, toFloats(row.v));
      }
    }
    return [...found.values()].filter((series) => series.days.size > 0);
  });
}

/**
 * The newest interval with a value in each area, over every series in `files` that matches. An area without one is absent. Its
 * `from` is what a coverage entry calls `newest`; its `to` is where a window that runs to the newest data ends. Pass the files
 * the answer is made from, `filesRead()`: what others left in the cache would make it depend on chance.
 */
export function newestInterval<D extends SeriesDataset>(
  db: DatabaseSync,
  q: Omit<SeriesQuery<D>, 'span'>,
  files: readonly FileKey[],
): Map<Eic, Span> {
  return inReadTransaction(db, () => {
    const newest = new Map<Eic, Span>();
    const days = db.prepare('select day, v from day where series_id = ? order by day desc');
    const periods = periodsOf(files, q.dataset);
    const stored = rowsOf<{ id: number }>(
      db,
      `select id from file where dataset = ? and period in ${marks(periods)} order by period desc`,
      [q.dataset, ...periods],
    );
    for (const file of stored) {
      const missing = q.areas?.filter((area) => !newest.has(area));
      if (missing?.length === 0) break;
      const inFile = new Map<Eic, Span>();
      for (const series of seriesIn(db, file.id, missing ? { ...q, areas: missing } : q)) {
        if (newest.has(series.area)) continue;
        const interval = lastInterval(days.iterate(series.id), series.minutes);
        const best = inFile.get(series.area);
        if (interval && (!best || interval.to > best.to)) inFile.set(series.area, interval);
      }
      for (const [area, interval] of inFile) newest.set(area, interval);
    }
    return newest;
  });
}

/** Stops at the first day that holds a value, which is nearly always the first one read. */
function lastInterval(days: Iterable<Record<string, SQLOutputValue>>, minutes: number) {
  for (const row of days as Iterable<DayRow>) {
    const index = toFloats(row.v).findLastIndex((value) => !Number.isNaN(value));
    if (index < 0) continue;
    const from = row.day * DAY_SECONDS + index * minutes * 60;
    return { from, to: from + minutes * 60 };
  }
  return;
}

/**
 * One month file's notices whose published start and end overlap the span, by id: current and `Active` by default. Whether a segment
 * overlaps it too, which is what in force means (R14), is for the caller to check once the months are merged.
 */
export function readNotices(
  db: DatabaseSync,
  q: {
    dataset: DatasetId;
    /** Also cancelled and withdrawn ones. */
    inactive?: boolean;
    /** `2026-07`. */
    month: string;
    /** The next `limit` of them past the id `after`, for a month that is too much for one slice. */
    page?: { after: string; limit: number };
    span: Span;
    /** Also ones whose current version has left this month. */
    superseded?: boolean;
  },
): StoredNotice[] {
  type Row = Omit<StoredNotice, 'current' | 'dataset' | 'segments'> & {
    current: number;
    segments: string;
  };
  const rows = rowsOf<Row>(
    db,
    `select n.instance, n.version, n.current, n.status, n.type, n.start, n."end", n.published, n.area,
      n.area_types areaTypes, n.partner, n.partner_types partnerTypes, n.asset_codes assetCodes, n.asset_names assetNames,
      n.asset_type assetType, n.fuel, n.installed_mw installedMw, n.min_mw minMw, n.reason, n.comment, n.segments
    from file f join notice n on n.file_id = f.id
    where f.dataset = ? and f.period = ?${q.superseded ? '' : ' and n.current = 1'}${q.inactive ? '' : " and n.status = 'Active'"}
      and (n."end" is null or n."end" > ?) and (n.start is null or n.start < ?)${q.page ? ' and n.instance > ?' : ''}
    order by n.instance${q.page ? ' limit ?' : ''}`,
    [q.dataset, q.month, q.span.from, q.span.to, ...(q.page ? [q.page.after, q.page.limit] : [])],
  );
  return rows.map((row) => ({
    ...row,
    dataset: q.dataset,
    current: row.current === 1,
    segments: JSON.parse(row.segments) as StoredNotice['segments'],
  }));
}

/**
 * The versions of each notice that changed something, month after month as stored. A version present in several months comes
 * once for each, with its segments clipped to that month; joining them by version number is R15. A notice that never changed
 * has no entry.
 */
export function readVersions(
  db: DatabaseSync,
  dataset: DatasetId,
  months: readonly string[],
  instances: readonly string[],
): Map<string, NoticeVersion[]> {
  const versions = new Map<string, NoticeVersion[]>();
  const rows = rowsOf<{ history: string; instance: string }>(
    db,
    `select n.instance, n.history from file f join notice n on n.file_id = f.id
    where f.dataset = ? and f.period in ${marks(months)} and n.instance in ${marks(instances)} and n.history is not null
    order by f.period`,
    [dataset, ...months, ...instances],
  );
  for (const row of rows) {
    const earlier = versions.get(row.instance) ?? [];
    versions.set(row.instance, [...earlier, ...(JSON.parse(row.history) as NoticeVersion[])]);
  }
  return versions;
}

/** The whole unit registry. Tools use `getServices().units()`, which keeps it indexed. */
export function readUnits(db: DatabaseSync): UnitRecord[] {
  return rowsOf<UnitRecord>(
    db,
    `select unit_code unitCode, plant_code plantCode, unit_name unitName, plant_name plantName, fuel, area, area_types areaTypes,
      unit_mw unitMw, plant_mw plantMw, voltage_kv voltageKv, location, status, valid_from validFrom, valid_to validTo from unit`,
  );
}

/** Installed capacity by fuel on 1 January of each year. */
export function readCapacity(
  db: DatabaseSync,
  years: readonly number[],
  areas?: readonly Eic[],
): CapacityRow[] {
  return rowsOf<CapacityRow>(
    db,
    `select area, fuel, mw, year from capacity where year in ${marks(years)}${filter('area', areas)} order by year, area, fuel`,
    [...years, ...(areas ?? [])],
  );
}

/** Stored energy in every week on file, oldest first within an area. */
export function readStorageLevels(db: DatabaseSync, areas?: readonly Eic[]): StorageRow[] {
  return rowsOf<StorageRow>(
    db,
    `select area, year, week, mwh from storage_level where true${filter('area', areas)} order by area, year, week`,
    areas,
  );
}

/** Forecast ranges of one horizon in `files` whose day or week overlaps the span, by start. */
export function readLoadRanges(
  db: DatabaseSync,
  horizon: string,
  span: Span,
  files: readonly FileKey[],
  areas?: readonly Eic[],
): LoadRange[] {
  const periods = periodsOf(files, 'load_forecast_long');
  const rows = rowsOf<LoadRange>(
    db,
    `select r.area, r.horizon, r.start, r.resolution, r.min_mw minMw, r.max_mw maxMw
    from file f join load_range r on r.file_id = f.id
    where f.dataset = 'load_forecast_long' and f.period in ${marks(periods)} and r.horizon = ?
      and r.start < ?${filter('r.area', areas)}
    order by r.start, r.area`,
    [...periods, horizon, span.to, ...(areas ?? [])],
  );
  return rows.filter((row) => row.start + durationSeconds(row.resolution) > span.from);
}

function periodsOf(files: readonly FileKey[], dataset: DatasetId): string[] {
  return files.flatMap((file) => (file.dataset === dataset ? file.period : []));
}

type DayRow = { day: number; v: Uint8Array };
type SeriesRow = Omit<StoredSeries, 'days'> & { id: number };

/** Series of one file. With items but no area, only `series_item` keeps this from walking the whole file. */
function seriesIn(db: DatabaseSync, fileId: number, q: Omit<SeriesQuery, 'span'>): SeriesRow[] {
  return rowsOf<SeriesRow>(
    db,
    `select id, column_name "column", area, partner, item, label, currency, minutes
    from series indexed by ${q.items && !q.areas ? 'series_item' : 'series_area'}
    where file_id = ? and column_name in ${marks(q.columns)}${filter('area', q.areas)}${filter('partner', q.partners)}${filter('item', q.items)}`,
    [fileId, ...q.columns, ...(q.areas ?? []), ...(q.partners ?? []), ...(q.items ?? [])],
  );
}

/** Runs a query whose select list names exactly the fields of `T`. */
function rowsOf<T extends { [K in keyof T]: SQLOutputValue }>(
  db: DatabaseSync,
  sql: string,
  args: readonly SQLInputValue[] = [],
): T[] {
  return db.prepare(sql).all(...args) as T[];
}

function filter(column: string, values: readonly string[] | undefined): string {
  return values ? ` and ${column} in ${marks(values)}` : '';
}

/** `(?, ?, ?)`, or `()`, which SQLite reads as a list that matches nothing. */
function marks(values: readonly unknown[]): string {
  return `(${values.map(() => '?').join(', ')})`;
}

/** SQLite can hand back bytes at an offset that isn't a multiple of 8, which a view needs. */
function toFloats(bytes: Uint8Array): Float64Array {
  return bytes.byteOffset % 8 === 0
    ? new Float64Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 8)
    : new Float64Array(bytes.slice().buffer);
}

/** The UTC month holding a moment, as a file period. */
function monthOf(sec: number): string {
  return new Date(sec * 1000).toISOString().slice(0, 7);
}

/** Forecast ranges are published for whole days: `P1D` or `P7D`. */
function durationSeconds(iso: string): number {
  const days = /^P(\d+)D$/.exec(iso)?.[1];
  if (days === undefined) throw new Error(`Unknown length of a load forecast range: ${iso}`);
  return Number(days) * DAY_SECONDS;
}
