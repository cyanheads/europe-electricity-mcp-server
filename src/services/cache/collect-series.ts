/**
 * @fileoverview Collects the rows of a time-series file into `series` and `day` rows (R7, R11).
 * @module services/cache/collect-series
 */

import { SITUATION_VALUES, STATUS_VALUES } from '@/data/datasets.js';
import { fuelFromPublished } from '@/data/fuels.js';
import type { SeriesColumn, SeriesDataset } from '@/services/cache/cache-db.js';
import { BAD_ROW, findColumn, required, type TsvRow } from '@/services/cache/tsv.js';
import type { StoredSeries } from '@/services/types.js';

const DAY_SECONDS = 86_400;
const DAY_MINUTES = 1440;

/** Takes rows until `finish()`. */
export interface SeriesCollector {
  /** Throws `BAD_ROW`, keeping nothing of the row, when it can't be placed. */
  add(row: TsvRow): void;
  /** `duplicates` counts the values that gave way to another for the same series and interval. */
  finish(): { duplicates: number; series: StoredSeries[] };
}

/** Where a stored value comes from: a number as it is, one signed by a word beside it, or a word kept as its index. */
type Source =
  string | { column: string; signedBy: string } | { codes: readonly string[]; column: string };

/** The published columns that make up one dataset's series. `C` is the names of its value columns. */
interface SeriesSpec<C extends string = string> {
  currency?: string;
  /** `name` takes the texts of `columns`, and gives a blank for a row that can't be placed. */
  item?: { columns: readonly string[]; name: (...published: string[]) => string };
  label?: string;
  /** Keep only rows where `column` equals `value`, checked before parsing timestamps or grouping. */
  only?: { column: string; value: string };
  /** Known only once an interval has begun: a row published earlier holds a placeholder. */
  settled?: true;
  /** Rows name two areas: the one the power leaves and the one it enters. */
  twoAreas?: true;
  /** An item can be filed under several areas, and is one series (R11). */
  uniqueItem?: true;
  values: Readonly<Record<C, Source>>;
}

const FUEL = {
  columns: ['ProductionType'],
  name: (published = '') => fuelFromPublished(published) ?? published,
};
const STATUS = { column: 'Status', codes: STATUS_VALUES };

const SPECS: { readonly [D in SeriesDataset]: SeriesSpec<SeriesColumn<D>> } = {
  prices: {
    item: {
      columns: ['ContractType', 'Sequence'],
      name: (contract = '', sequence = '') => {
        const auction = contract.toLowerCase().replaceAll('-', '_');
        return auction && sequence ? `${auction}:${sequence}` : auction;
      },
    },
    currency: 'Currency',
    values: { price: 'Price[Currency/MWh]' },
  },
  load: { values: { load: 'TotalLoad[MW]' } },
  load_forecast: { values: { load: 'TotalLoad[MW]' } },
  wind_solar_forecast: {
    item: FUEL,
    values: {
      day_ahead: 'DayAheadGenerationForecast[MW]',
      intraday: 'IntradayGenerationForecast[MW]',
      current: 'CurrentGenerationForecast[MW]',
    },
  },
  generation: {
    item: FUEL,
    values: { output: 'ActualGenerationOutput[MW]', consumption: 'ActualConsumption[MW]' },
  },
  unit_generation: {
    item: { columns: ['GenerationUnitCode'], name: (code = '') => code },
    label: 'GenerationUnitName',
    uniqueItem: true,
    values: { output: 'ActualGenerationOutput[MW]', consumption: 'ActualConsumption[MW]' },
  },
  flows: { twoAreas: true, values: { flow: 'Flow[MW]' } },
  schedules: {
    twoAreas: true,
    values: { day_ahead: 'DayAheadCapacity[MW]', total: 'TotalCapacity[MW]' },
  },
  net_positions: {
    values: {
      day_ahead: { column: 'DayAheadCapacity[MW]', signedBy: 'DayAheadSchedulesDirection' },
      total: { column: 'TotalCapacity[MW]', signedBy: 'TotalSchedulesDirection' },
    },
  },
  offered_capacity: {
    twoAreas: true,
    only: { column: 'ContractType', value: 'Day-ahead' },
    values: { offered: 'Capacity[MW]' },
  },
  imbalance_prices: {
    settled: true,
    currency: 'Currency',
    values: {
      surplus: 'PositiveImbalancePrice[Currency/MWh]',
      surplus_scarcity: 'PositiveScarcity[Currency/MWh]',
      surplus_incentive: 'PositiveIncentive[Currency/MWh]',
      surplus_financial_neutrality: 'PositiveFinancialNeutrality[Currency/MWh]',
      deficit: 'NegativeImbalancePrice[Currency/MWh]',
      deficit_scarcity: 'NegativeScarcity[Currency/MWh]',
      deficit_incentive: 'NegativeIncentive[Currency/MWh]',
      deficit_financial_neutrality: 'NegativeFinancialNeutrality[Currency/MWh]',
      status: STATUS,
    },
  },
  imbalance_volumes: {
    settled: true,
    values: {
      volume: { column: 'TotalImbalanceVolume[MWh]', signedBy: 'Situation' },
      situation: { column: 'Situation', codes: SITUATION_VALUES },
      status: STATUS,
    },
  },
};

/** The sign a direction or situation gives the number beside it (R13). */
const SIGNS = new Map([
  ['Export', 1],
  ['Import', -1],
  ['Surplus', 1],
  ['Deficit', -1],
  ['Symmetric', 0],
]);

/** What a series is, apart from its value column. */
type Identity = Omit<StoredSeries, 'column' | 'days' | 'label'>;

/** The series of one identity, a value column each. */
interface Group extends Identity {
  /** Update times of rows whose interval hadn't begun by then. Read only for a settled dataset. */
  ahead: Set<number>;
  /** UTC day to that day's values by value column, with a hole for a column without any. */
  days: Map<number, (Slots | undefined)[]>;
  /** Filed under a price zone. Read only for a unique item. */
  isZone: boolean;
  label: string | null;
}

/** One day of one series, an entry per interval. */
interface Slots {
  /** Update time of each value, epoch seconds. */
  updated: Uint32Array;
  values: Float64Array;
}

/** Throws a `FormatChangedError` when a column the dataset needs is missing. */
export function collectSeries(dataset: SeriesDataset, columns: string[]): SeriesCollector {
  const spec: SeriesSpec = SPECS[dataset];
  const at = (name: string) => findColumn(columns, name);
  const optional = (name: string | undefined) => (name === undefined ? undefined : at(name));

  const time = at('DateTime(UTC)');
  const update = at('UpdateTime(UTC)');
  const resolution = at('ResolutionCode');
  const area = at(spec.twoAreas ? 'OutAreaCode' : 'AreaCode');
  const partner = optional(spec.twoAreas && 'InAreaCode');
  const areaTypes = optional(spec.uniqueItem && 'AreaTypeCode');
  const item = spec.item?.columns.map(at) ?? [];
  const label = optional(spec.label);
  const only = spec.only && { column: at(spec.only.column), value: spec.only.value };
  const currency = optional(spec.currency);
  const names = Object.keys(spec.values);
  const readers = Object.values(spec.values).map((source) => valueReader(source, at));

  const identifying = [resolution, area, partner, ...item, label, currency]
    .filter((column) => column !== undefined)
    .sort((a, b) => a - b);
  const byBytes = new Map<string, Group>();
  const byIdentity = new Map<string, Group>();
  const values = new Float64Array(readers.length);
  let duplicates = 0;

  /** The same identity can be written in several ways, such as a blank or a space, so new bytes don't always mean a new group. */
  const groupOf = (row: TsvRow): Group => {
    const bytes = row.key(identifying);
    let group = byBytes.get(bytes);
    if (group) return group;
    const identity: Identity = {
      area: required(row.text(area)),
      partner: partner === undefined ? null : required(row.text(partner)),
      item: spec.item ? required(spec.item.name(...item.map((column) => row.text(column)))) : null,
      currency: currency === undefined ? null : row.text(currency) || null,
      minutes: minutesOf(row.text(resolution)),
    };
    const key = JSON.stringify(identity);
    group = byIdentity.get(key);
    if (!group) {
      const isZone = areaTypes !== undefined && row.text(areaTypes).split('/').includes('BZN');
      group = { ...identity, ahead: new Set(), isZone, label: null, days: new Map() };
      byIdentity.set(key, group);
    }
    // Rows come in order of time, so a name seen later is the newer one. A blank says nothing about it.
    if (label !== undefined) group.label = row.text(label) || group.label;
    byBytes.set(bytes, group);
    return group;
  };

  return {
    add(row) {
      if (only && row.text(only.column) !== only.value) return;
      const start = required(row.time(time));
      const updated = row.time(update) || 0;
      const group = groupOf(row);
      if (spec.settled && updated > 0 && updated < start) {
        group.ahead.add(updated);
        return;
      }
      const day = Math.floor(start / DAY_SECONDS);
      const slot = (start - day * DAY_SECONDS) / 60 / group.minutes;
      if (!Number.isInteger(slot)) throw BAD_ROW;
      for (const [index, read] of readers.entries()) values[index] = read(row);

      let slots = group.days.get(day);
      if (!slots) {
        slots = new Array<Slots | undefined>(readers.length).fill(undefined);
        group.days.set(day, slots);
      }
      for (const [index, value] of values.entries()) {
        if (Number.isNaN(value)) continue;
        const stored = slots[index] ?? emptySlots(group.minutes);
        slots[index] = stored;
        if (!Number.isNaN(stored.values[slot])) {
          duplicates++;
          if (updated < (stored.updated[slot] as number)) continue;
        }
        stored.values[slot] = value;
        stored.updated[slot] = updated;
      }
    },

    finish() {
      const groups = [...byIdentity.values()];
      groups.forEach(dropPlaceholders);
      const series = (spec.uniqueItem ? joinCopies(groups) : groups).flatMap((group) => {
        const { ahead: _ahead, isZone: _isZone, days, ...identity } = group;
        return names.map((column, index): StoredSeries => {
          const own = new Map<number, Float64Array>();
          for (const [day, slots] of days) {
            const stored = slots[index];
            if (stored) own.set(day, stored.values);
          }
          return { ...identity, column, days: own };
        });
      });
      return { duplicates, series: series.filter(({ days }) => days.size > 0) };
    },
  };
}

function valueReader(source: Source, at: (name: string) => number): (row: TsvRow) => number {
  if (typeof source === 'string') {
    const column = at(source);
    return (row) => row.number(column);
  }
  const column = at(source.column);
  if ('codes' in source) {
    const { codes } = source;
    // A word this version doesn't know says no more than a blank one.
    return (row) => Math.max(0, codes.indexOf(row.text(column)));
  }
  const direction = at(source.signedBy);
  return (row) => {
    const size = row.number(column);
    // Zero has no direction, and is often published without one. Any other number without one can't be placed.
    return size === 0 ? 0 : size * (SIGNS.get(row.text(direction)) ?? Number.NaN);
  };
}

/** `PT15M` and the like, as long as the interval divides a day. */
function minutesOf(resolution: string): number {
  const minutes = Number(/^PT(\d+)M$/.exec(resolution)?.[1]);
  if (DAY_MINUTES % minutes !== 0) throw BAD_ROW;
  return minutes;
}

function emptySlots(minutes: number): Slots {
  const intervals = DAY_MINUTES / minutes;
  return {
    values: new Float64Array(intervals).fill(Number.NaN),
    updated: new Uint32Array(intervals),
  };
}

/**
 * Removes the values filed together with rows for intervals that hadn't begun: they are no more settled than those. Cyprus
 * files a month of zeros marked final on its first day, and the real figures months later.
 */
function dropPlaceholders({ ahead, days }: Group): void {
  if (ahead.size === 0) return;
  for (const slots of days.values()) {
    for (const [index, stored] of slots.entries()) {
      if (!stored) continue;
      for (const [slot, updated] of stored.updated.entries()) {
        if (ahead.has(updated)) stored.values[slot] = Number.NaN;
      }
      if (stored.values.every(Number.isNaN)) slots[index] = undefined;
    }
  }
}

/**
 * Makes one group of each item and resolution (R11). It takes the area and label of the price zone's copy where there is
 * one, and each value from whichever copy has it: neither is always complete.
 */
function joinCopies(groups: Group[]): Group[] {
  const joined = new Map<string, Group>();
  const zonesFirst = groups.toSorted(
    (a, b) =>
      Number(b.isZone) - Number(a.isZone) || Number(a.area > b.area) - Number(a.area < b.area),
  );
  for (const copy of zonesFirst) {
    const key = `${copy.minutes} ${copy.item}`;
    const group = joined.get(key);
    if (!group) {
      joined.set(key, copy);
      continue;
    }
    for (const [day, slots] of copy.days) {
      const own = group.days.get(day);
      if (own) for (const [index, from] of slots.entries()) own[index] = fill(own[index], from);
      else group.days.set(day, slots);
    }
  }
  return [...joined.values()];
}

/** Fills the holes of one copy from another. Where both have a value, the newer one wins. */
function fill(own: Slots | undefined, other: Slots | undefined): Slots | undefined {
  if (!own || !other) return own ?? other;
  for (const [slot, value] of other.values.entries()) {
    const updated = other.updated[slot] as number;
    if (Number.isNaN(value)) continue;
    if (Number.isNaN(own.values[slot]) || updated > (own.updated[slot] as number)) {
      own.values[slot] = value;
      own.updated[slot] = updated;
    }
  }
  return own;
}
