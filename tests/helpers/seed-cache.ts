/**
 * @fileoverview Builds a cache file from literal rows, through the server's own schema.
 * @module tests/helpers/seed-cache
 */

import type { SQLInputValue } from 'node:sqlite';
import { openCache, type SeriesColumn, type SeriesDataset } from '@/services/cache/cache-db.js';
import type {
  CapacityRow,
  DatasetId,
  FileKey,
  LoadRange,
  NoticeVersion,
  StorageRow,
  StoredNotice,
  UnitRecord,
} from '@/services/types.js';

/** Consecutive values of one series. They may cross days and months; `null` is an interval without a value. */
export type SeedSeries = {
  [D in SeriesDataset]: {
    area: string;
    column: SeriesColumn<D>;
    currency?: string;
    dataset: D;
    item?: string;
    label?: string;
    minutes: number;
    partner?: string;
    /** Start of the first value: `2026-07-06T22:00Z`. */
    start: string;
    values: readonly (number | null)[];
  };
}[SeriesDataset];

/** A notice as one month file holds it. Fields left out are null; it is current and `Active` unless it says otherwise. */
export type SeedNotice = Partial<StoredNotice> &
  Pick<StoredNotice, 'area' | 'dataset' | 'instance' | 'segments'> & {
    history?: NoticeVersion[];
    /** `2026-07`. */
    month: string;
  };

/** Rows to store. Files are made for the periods the rows fall in. */
export interface Seed {
  capacity?: readonly CapacityRow[];
  /** Files to store without rows, or with an update time or duplicate count of their own. */
  files?: readonly (FileKey & { duplicates?: number; sourceUpdated?: number })[];
  loadRanges?: readonly LoadRange[];
  notices?: readonly SeedNotice[];
  series?: readonly SeedSeries[];
  storage?: readonly StorageRow[];
  units?: readonly (Partial<UnitRecord> & Pick<UnitRecord, 'unitCode'>)[];
}

const DAY_SECONDS = 86_400;
const SEEDED_AT = Date.UTC(2026, 11, 24) / 1000;

/** Writes the rows to the cache at `path`, created if needed, and returns the files now stored by this call. */
export function seedCache(path: string, seed: Seed): FileKey[] {
  const db = openCache(path);
  const insert = (table: string, row: Record<string, SQLInputValue>) => {
    const names = Object.keys(row);
    const marks = names.map(() => '?').join();
    const columns = names.map((name) => `"${name}"`).join();
    const { lastInsertRowid } = db
      .prepare(`insert into ${table}(${columns}) values(${marks})`)
      .run(...Object.values(row));
    return Number(lastInsertRowid);
  };

  const stored = new Map<string, { file: FileKey; id: number }>();
  const fileId = (dataset: DatasetId, period: string): number => {
    const key = `${dataset} ${period}`;
    let entry = stored.get(key);
    if (!entry) {
      const own = seed.files?.find((file) => file.dataset === dataset && file.period === period);
      const id = insert('file', {
        dataset,
        period,
        source_updated: own?.sourceUpdated ?? SEEDED_AT,
        loaded_at: SEEDED_AT,
        last_used: SEEDED_AT,
        rows: 0,
        duplicates: own?.duplicates ?? 0,
      });
      entry = { file: { dataset, period }, id };
      stored.set(key, entry);
    }
    return entry.id;
  };

  db.exec('begin immediate');
  for (const file of seed.files ?? []) fileId(file.dataset, file.period);
  for (const series of seed.series ?? []) {
    const ids = new Map<string, number>();
    for (const [day, values] of byUtcDay(series)) {
      const month = new Date(day * DAY_SECONDS * 1000).toISOString().slice(0, 7);
      let id = ids.get(month);
      if (id === undefined) {
        id = insert('series', {
          file_id: fileId(series.dataset, month),
          column_name: series.column,
          area: series.area,
          partner: series.partner ?? null,
          item: series.item ?? null,
          label: series.label ?? null,
          currency: series.currency ?? null,
          minutes: series.minutes,
        });
        ids.set(month, id);
      }
      insert('day', { series_id: id, day, v: new Uint8Array(values.buffer) });
    }
  }
  for (const notice of seed.notices ?? []) {
    const mw = notice.segments.flatMap(([, , value]) => value ?? []);
    insert('notice', {
      file_id: fileId(notice.dataset, notice.month),
      instance: notice.instance,
      version: notice.version ?? 1,
      current: notice.current === false ? 0 : 1,
      status: notice.status ?? 'Active',
      type: notice.type ?? null,
      start: notice.start ?? Math.min(...notice.segments.map(([start]) => start)),
      end: notice.end ?? Math.max(...notice.segments.map(([, end]) => end)),
      published: notice.published ?? null,
      area: notice.area,
      area_types: notice.areaTypes ?? null,
      partner: notice.partner ?? null,
      partner_types: notice.partnerTypes ?? null,
      asset_codes: notice.assetCodes ?? null,
      asset_names: notice.assetNames ?? null,
      asset_type: notice.assetType ?? null,
      fuel: notice.fuel ?? null,
      installed_mw: notice.installedMw ?? null,
      min_mw: notice.minMw ?? (mw.length > 0 ? Math.min(...mw) : null),
      reason: notice.reason ?? null,
      comment: notice.comment ?? null,
      segments: JSON.stringify(notice.segments),
      history: notice.history ? JSON.stringify(notice.history) : null,
    });
  }
  for (const unit of seed.units ?? []) {
    insert('unit', {
      file_id: fileId('units', 'all'),
      unit_code: unit.unitCode,
      plant_code: unit.plantCode ?? null,
      unit_name: unit.unitName ?? null,
      plant_name: unit.plantName ?? null,
      fuel: unit.fuel ?? null,
      area: unit.area ?? null,
      area_types: unit.areaTypes ?? null,
      unit_mw: unit.unitMw ?? null,
      plant_mw: unit.plantMw ?? null,
      voltage_kv: unit.voltageKv ?? null,
      location: unit.location ?? null,
      status: unit.status ?? null,
      valid_from: unit.validFrom ?? 0,
      valid_to: unit.validTo ?? null,
    });
  }
  for (const { area, fuel, mw, year } of seed.capacity ?? []) {
    insert('capacity', { file_id: fileId('installed_capacity', 'all'), area, year, fuel, mw });
  }
  for (const { area, mwh, week, year } of seed.storage ?? []) {
    insert('storage_level', {
      file_id: fileId('hydro_storage', String(year)),
      area,
      year,
      week,
      mwh,
    });
  }
  for (const range of seed.loadRanges ?? []) {
    const month = new Date(range.start * 1000).toISOString().slice(0, 7);
    insert('load_range', {
      file_id: fileId('load_forecast_long', month),
      area: range.area,
      horizon: range.horizon,
      start: range.start,
      resolution: range.resolution,
      min_mw: range.minMw,
      max_mw: range.maxMw,
    });
  }
  db.exec('commit');
  db.close();
  return [...stored.values()].map((entry) => entry.file);
}

/** Splits a series into UTC days of one value per interval. A day without any value has no entry, as in a loaded file. */
function byUtcDay(series: SeedSeries): Map<number, Float64Array<ArrayBuffer>> {
  const first = Date.parse(series.start) / 1000;
  if (Number.isNaN(first)) throw new Error(`Unreadable start: ${series.start}`);
  const days = new Map<number, Float64Array<ArrayBuffer>>();
  for (const [index, value] of series.values.entries()) {
    if (value === null) continue;
    const sec = first + index * series.minutes * 60;
    const day = Math.floor(sec / DAY_SECONDS);
    let values = days.get(day);
    if (!values) {
      values = new Float64Array(1440 / series.minutes).fill(Number.NaN);
      days.set(day, values);
    }
    values[(sec - day * DAY_SECONDS) / 60 / series.minutes] = value;
  }
  return days;
}
