/**
 * @fileoverview Types shared by the services and the tools. Times are epoch seconds, ends are exclusive, and power is in MW unless a name says otherwise.
 * @module services/types
 */

/** An area, unit or asset's Energy Identification Code. */
export type Eic = string;

/** The File Library extracts this server reads. */
export type DatasetId =
  | 'prices'
  | 'load'
  | 'load_forecast'
  | 'load_forecast_long'
  | 'wind_solar_forecast'
  | 'generation'
  | 'installed_capacity'
  | 'units'
  | 'unit_generation'
  | 'flows'
  | 'schedules'
  | 'net_positions'
  | 'offered_capacity'
  | 'generation_outages'
  | 'transmission_outages'
  | 'transmission_asset_outages'
  | 'offshore_grid_outages'
  | 'imbalance_prices'
  | 'imbalance_volumes'
  | 'hydro_storage';

/** One upstream file: `period` is `2026-07` for a month, `2026` for a year, `all` for a single-file dataset. */
export interface FileKey {
  dataset: DatasetId;
  period: string;
}

/** A stretch of time, `to` exclusive. */
export interface Span {
  from: number;
  to: number;
}

/** Row size a caller can ask for. Weeks start on Monday. */
export type Resolution = 'native' | 'hour' | 'day' | 'week' | 'month';

/** How much of what was asked for is in the answer, and why the rest isn't. */
export type Outcome =
  'complete' | 'partial' | 'not_yet_published' | 'missing_upstream' | 'not_reported' | 'loading';

/** A value and the local start of the interval that holds it. */
export interface Point {
  start: string;
  value: number;
}

/** How completely one area reported one dataset over a window. */
export interface CoverageEntry {
  /** Zone code, or a counterpart's or unit's code where the tool has one entry for each. */
  area: string;
  dataset: DatasetId;
  expected: number;
  gaps: { span: Span; state: 'missing' | 'not_yet_published' }[];
  /** Newest published resolution. */
  intervalMinutes: number | null;
  /** Start of the newest interval with a value in the files the answer is made from, inside the window or not. */
  newest: number | null;
  outcome: Outcome;
  present: number;
}

/** A data problem ENTSO-E has announced. Every string is third-party text. */
export interface KnownIssue {
  category: string;
  id: string;
  reported: string;
  text: string;
  title: string;
  updated: string;
  url: string;
}

/** Area types as published: price zone (`BZN`), control area (`CTA`), country (`CTY`). */
export type AreaType = 'BZN' | 'CTA' | 'CTY';

/** One area of the bundled table. */
export interface AreaRecord {
  aliases: readonly string[];
  /** Zone code, such as `DE_LU` or `NO2`. Two areas can share one, so key on `eic`. */
  code: string;
  /** ISO 3166-1 alpha-2. */
  country: string;
  eic: Eic;
  /** First local date the area is valid; absent when it always was. */
  from?: string;
  /** Clock of the area's market day (R4). */
  marketZone: string;
  name: string;
  neighbourSince?: Readonly<Record<Eic, string>>;
  /** Zones across a border, also one that opened late: `neighbourSince` has the first local date with flow for those. */
  neighbours: readonly Eic[];
  /** What a reader of the area's data in `dataset` has to know. Added to the notes of every answer that reads it. */
  note?: { dataset: DatasetId; text: string };
  parent?: Eic;
  /**
   * Local dates between which the area publishes a dataset, where they differ from the area's own; `to` is the first date
   * without it. Great Britain's prices, for one, end with 2020 while its borders are still reported.
   */
  published?: Partial<Record<DatasetId, { from?: string; to?: string }>>;
  /** Datasets the area appears in, today or in the past. */
  reports: readonly DatasetId[];
  timeZone: string;
  /** Local date from which the area is no longer valid; absent while it is. */
  to?: string;
  types: readonly AreaType[];
  /** Price zones inside a country or control area. */
  zones?: readonly Eic[];
}

/** What a country name stands for depends on what the tool reads (R1). */
export type AreaUse = 'price' | 'national' | 'flow' | 'outage' | 'unit' | 'imbalance';

/** What the caller's area names became. */
export interface AreaResolution {
  /** `span` is the window clipped to when the area is valid and publishes the dataset. `input` is null when no area was named. */
  areas: { input: string | null; record: AreaRecord; span?: Span }[];
  notes: string[];
  unresolved: { closest: string[]; input: string }[];
}

/** One stored series, joined over the files that hold it. */
export interface StoredSeries {
  area: Eic;
  column: string;
  currency: string | null;
  /** UTC day (days since 1970) to that day's values, one per interval, NaN where nothing was published. */
  days: Map<number, Float64Array>;
  /** Fuel, unit code, or auction such as `day_ahead:1`. */
  item: string | null;
  /** Unit name. */
  label: string | null;
  minutes: number;
  partner: Eic | null;
}

/** Every interval of a window in order, NaN where the value is absent. */
export interface Timeline {
  /** Length of each interval, clipped to the window. */
  minutes: Uint16Array;
  /** Unclipped published length of each interval, when built from stored series. */
  publishedMinutes?: Uint16Array;
  start: Float64Array;
  value: Float64Array;
}

/** Every bucket of a window at a coarser resolution. `mean`, `min` and `max` are NaN in a bucket with no value. */
export interface Buckets {
  absent: Uint16Array;
  end: Float64Array;
  max: Float64Array;
  mean: Float64Array;
  min: Float64Array;
  /** Intervals below 0. */
  negative: Uint16Array;
  /** How much of the bucket they take up. */
  negativeSeconds: Float64Array;
  /** How much of the bucket has a value. */
  seconds: Float64Array;
  start: Float64Array;
}

/** One step of an outage's capacity. `mw` is null when none was published. */
export type Segment = [start: number, end: number, mw: number | null];

/** An outage notice as stored: the newest version of one `InstanceCode` in one month file. */
export interface StoredNotice {
  area: Eic;
  areaTypes: string | null;
  /** Joined as published when a notice names several assets. */
  assetCodes: string | null;
  assetNames: string | null;
  assetType: string | null;
  comment: string | null;
  /** False when every version in the file is superseded (R14). */
  current: boolean;
  dataset: DatasetId;
  /** Published end of the whole outage. */
  end: number | null;
  fuel: string | null;
  installedMw: number | null;
  instance: string;
  /** Lowest value over the segments. */
  minMw: number | null;
  partner: Eic | null;
  partnerTypes: string | null;
  published: number | null;
  reason: string | null;
  segments: Segment[];
  /** Published start of the whole outage. */
  start: number | null;
  status: string;
  type: string | null;
  version: number;
}

/** An earlier version of a notice that differs from the one before it. */
export interface NoticeVersion {
  comment: string;
  end: number;
  published: number;
  reason: string;
  /** Identical versions that followed. */
  repeats: number;
  segments: Segment[];
  start: number;
  status: string;
  type: string;
  version: number;
}

/** Outage totals for one fuel, each unit counted once (R17). */
export interface FuelTotal {
  fuel: string;
  installed_mw: number;
  /** Each unit at its lowest point, not always the same moment. */
  unavailable_mw: number;
  /** Energy inside the window; absent for "now". */
  unavailable_mwh?: number;
  units: number;
  units_at_zero: number;
  /** Units without a registered capacity: counted here and in `units`, absent from the MW and MWh. */
  units_without_installed: number;
}

/** Energy lost on one local date, each unit counted once (R17). */
export interface DayLoss {
  /** `2026-07-07` */
  date: string;
  unavailable_mwh: number;
}

/** What one unit lost to all its notices together, overlaps counted once (R17). */
export interface UnitLoss {
  /** Code of the area its newest notice is filed for. */
  area: string;
  code: string;
  /** Latest end among the unit's notices. */
  expected_end: string;
  fuel: string;
  installed_mw?: number;
  notices: number;
  unavailable_mw?: number;
  unavailable_mwh?: number;
  unit: string;
}

/**
 * A generating unit over one validity period of the registry. A plant that lists no units is its own unit: the unit fields
 * hold the plant's code, name and MW (R11). `status` is as published, in capitals.
 */
export interface UnitRecord {
  area: Eic | null;
  areaTypes: string | null;
  fuel: string | null;
  location: string | null;
  plantCode: string | null;
  plantMw: number | null;
  plantName: string | null;
  status: string | null;
  unitCode: string;
  unitMw: number | null;
  unitName: string | null;
  validFrom: number;
  validTo: number | null;
  voltageKv: number | null;
}

/** Installed capacity of one fuel in one area on 1 January. */
export interface CapacityRow {
  area: Eic;
  fuel: string;
  mw: number | null;
  year: number;
}

/** Stored energy of one area in one ISO week. */
export interface StorageRow {
  area: Eic;
  mwh: number | null;
  week: number;
  year: number;
}

/** Published minimum and maximum load forecast for one day or week. */
export interface LoadRange {
  area: Eic;
  horizon: string;
  maxMw: number | null;
  minMw: number | null;
  /** ISO 8601 duration as published, such as `P1D`. */
  resolution: string;
  start: number;
}
