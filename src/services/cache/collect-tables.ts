/**
 * @fileoverview Collects the unit registry, installed capacity, reservoir levels and long-horizon load forecasts.
 * @module services/cache/collect-tables
 */

import { fuelFromPublished } from '@/data/fuels.js';
import { BAD_ROW, findColumn, required, type TsvRow } from '@/services/cache/tsv.js';
import type { CapacityRow, LoadRange, StorageRow, UnitRecord } from '@/services/types.js';

/** The row type of each dataset kept as a table. */
export interface TableRows {
  hydro_storage: StorageRow;
  installed_capacity: CapacityRow;
  load_forecast_long: LoadRange;
  units: UnitRecord;
}

/** Takes rows until `finish()`. */
export interface TableCollector<R> {
  /** Throws `BAD_ROW`, keeping nothing of the row, when it can't be placed. */
  add(row: TsvRow): void;
  finish(): R[];
}

/** Turns a row into a record. Records with the same `key` stand for one thing, and `rank` decides which is kept. */
type Reader<R> = (row: TsvRow) => { key: string; rank: readonly number[]; record: R };

const READERS: { readonly [D in keyof TableRows]: (columns: string[]) => Reader<TableRows[D]> } = {
  hydro_storage: storageReader,
  installed_capacity: capacityReader,
  load_forecast_long: loadRangeReader,
  units: unitReader,
};

/** Keeps the highest-ranking record of each key, or the last of equals. Throws a `FormatChangedError` when a column is missing. */
export function collectTable<D extends keyof TableRows>(
  dataset: D,
  columns: string[],
): TableCollector<TableRows[D]> {
  const read = READERS[dataset](columns);
  const kept = new Map<string, { rank: readonly number[]; record: TableRows[D] }>();
  return {
    add(row) {
      const { key, rank, record } = read(row);
      const known = kept.get(key);
      if (!known || compareRanks(rank, known.rank) >= 0) kept.set(key, { rank, record });
    },
    finish: () => [...kept.values()].map(({ record }) => record),
  };
}

function compareRanks(a: readonly number[], b: readonly number[]): number {
  for (const [i, value] of a.entries()) {
    const difference = value - (b[i] as number);
    if (difference !== 0) return difference;
  }
  return 0;
}

function storageReader(columns: string[]): Reader<StorageRow> {
  const area = findColumn(columns, 'AreaCode');
  const year = findColumn(columns, 'Year');
  const week = findColumn(columns, 'Week');
  const stored = findColumn(columns, 'StoredEnergy[MWh]');
  const update = findColumn(columns, 'UpdateTime(UTC)');
  return (row) => {
    const record = {
      area: required(row.text(area)),
      year: required(row.number(year)),
      week: required(row.number(week)),
      mwh: orNull(row.number(stored)),
    };
    const key = `${record.area} ${record.year} ${record.week}`;
    return { key, rank: [row.time(update) || 0], record };
  };
}

function capacityReader(columns: string[]): Reader<CapacityRow> {
  const area = findColumn(columns, 'AreaCode');
  const year = findColumn(columns, 'Year');
  const type = findColumn(columns, 'ProductionType');
  const installed = findColumn(columns, 'AggregatedInstalledCapacity[MW]');
  const update = findColumn(columns, 'UpdateTime(UTC)');
  return (row) => {
    const record = {
      area: required(row.text(area)),
      year: required(row.number(year)),
      fuel: fuelName(required(row.text(type))),
      mw: orNull(row.number(installed)),
    };
    const key = `${record.area} ${record.year} ${record.fuel}`;
    return { key, rank: [row.time(update) || 0], record };
  };
}

function loadRangeReader(columns: string[]): Reader<LoadRange> {
  const area = findColumn(columns, 'AreaCode');
  const contract = findColumn(columns, 'ContractType');
  const start = findColumn(columns, 'DateTime(UTC)');
  const length = findColumn(columns, 'ResolutionCode');
  const min = findColumn(columns, 'MinimumLoadForecast[MW]');
  const max = findColumn(columns, 'MaximumLoadForecast[MW]');
  const update = findColumn(columns, 'UpdateTime(UTC)');
  return (row) => {
    const resolution = row.text(length);
    if (resolution !== 'P1D' && resolution !== 'P7D') throw BAD_ROW;
    const record = {
      area: required(row.text(area)),
      horizon: required(row.text(contract)).toLowerCase().replaceAll('-', '_'),
      start: required(row.time(start)),
      resolution,
      minMw: orNull(row.number(min)),
      maxMw: orNull(row.number(max)),
    };
    const key = `${record.area} ${record.horizon} ${record.start}`;
    return { key, rank: [row.time(update) || 0], record };
  };
}

/**
 * One record per unit code and validity period (R11). Of two copies it keeps the price zone's, then a commissioned one: a
 * unit that changed plants is listed under both, as decommissioned in the old one.
 *
 * A fifth of the rows are plants without units, and more than half of the outage notices for a whole plant are about one of
 * them. Such a plant is stored as its own unit, as the registry itself does for some, so its capacity can be found.
 */
function unitReader(columns: string[]): Reader<UnitRecord> {
  const at = (name: string) => findColumn(columns, name);
  const area = at('AreaCode');
  const areaTypes = at('AreaTypeCode');
  const from = at('ValidityPeriodStart(UTC)');
  const to = at('ValidityPeriodEnd(UTC)');
  const voltage = at('ProductionUnitVoltage[kV]');
  const update = at('UpdateTime(UTC)');
  const columnsOf = (prefix: 'GenerationUnit' | 'ProductionUnit') => ({
    code: at(`${prefix}Code`),
    installed: at(`${prefix}InstalledCapacity[MW]`),
    location: at(`${prefix}Location`),
    name: at(`${prefix}Name`),
    status: at(`${prefix}Status`),
    type: at(`${prefix}Type`),
  });
  const plant = columnsOf('ProductionUnit');
  const generationUnit = columnsOf('GenerationUnit');

  return (row) => {
    const isUnit = row.text(generationUnit.code) !== '';
    const unit = isUnit ? generationUnit : plant;
    const type = row.text(unit.type);
    const record: UnitRecord = {
      unitCode: required(row.text(unit.code)),
      plantCode: row.text(plant.code) || null,
      unitName: row.text(unit.name) || null,
      plantName: row.text(plant.name) || null,
      fuel: type === '' ? null : fuelName(type),
      area: required(row.text(area)),
      areaTypes: row.text(areaTypes) || null,
      unitMw: orNull(row.number(unit.installed)),
      plantMw: orNull(row.number(plant.installed)),
      voltageKv: orNull(row.number(voltage)),
      location: row.text(unit.location) || row.text(plant.location) || null,
      status: row.text(unit.status) || null,
      validFrom: required(row.time(from)),
      validTo: orNull(row.time(to)),
    };
    const isZone = record.areaTypes?.split('/').includes('BZN') ?? false;
    const isCommissioned = record.status === 'COMMISSIONED';
    return {
      key: `${record.unitCode} ${record.validFrom} ${record.validTo}`,
      rank: [Number(isUnit), Number(isZone), Number(isCommissioned), row.time(update) || 0],
      record,
    };
  };
}

/** A type this version doesn't know keeps its published name. */
function fuelName(published: string): string {
  return fuelFromPublished(published) ?? published;
}

function orNull(value: number): number | null {
  return Number.isNaN(value) ? null : value;
}
