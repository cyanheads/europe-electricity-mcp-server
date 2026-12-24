/**
 * @fileoverview Reads the excerpts of published files beside it. `source` in each names the files the values were cut from.
 * @module tests/fixtures/published/read-published
 */

import { readFileSync } from 'node:fs';
import { AREAS } from '@/data/areas.generated.js';
import type { StorageRow, StoredNotice, StoredSeries, UnitRecord } from '@/services/types.js';
import type { SeedSeries } from '../../helpers/seed-cache.js';
import { type SeriesSpec, sec, seriesOf } from '../../services/series/series-of.js';

/** An excerpt's rows, each with the fields all rows share. */
function rowsOf<T>(name: string): T[] {
  const text = readFileSync(new URL(`./${name}.json`, import.meta.url), 'utf8');
  const { common, items }: { common: Partial<T>; items: T[] } = JSON.parse(text);
  return items.map((item) => ({ ...common, ...item }));
}

/** EIC code of the price zone with this map code. */
export function eicOf(code: string): string {
  const area = AREAS.find((each) => each.code === code);
  if (!area) throw new Error(`No area ${code}`);
  return area.eic;
}

/** Published series. An area is given by its map code in the file and by its EIC code here. */
export function publishedSeries(
  name:
    | 'forecasts-2026-07-07'
    | 'net-positions-no1'
    | 'prices-2026-07'
    | 'prices-2026-12-19'
    | 'prices-clock-changes'
    | 'prices-dk1-2026-07-02',
): StoredSeries[] {
  return rowsOf<SeriesSpec & { area: string }>(name).map((spec) =>
    seriesOf({ ...spec, area: eicOf(spec.area) }),
  );
}

/** Published prices, as rows to seed a cache with. */
export function publishedPrices(
  name: 'prices-2026-07' | 'prices-2026-12-19' | 'prices-clock-changes' | 'prices-dk1-2026-07-02',
): SeedSeries[] {
  return rowsOf<SeriesSpec & { area: string }>(name).map((spec) => ({
    ...spec,
    area: eicOf(spec.area),
    column: 'price',
    dataset: 'prices',
  }));
}

/** What was forecast for DE-LU on 7 July 2026, as rows to seed a cache with: load, wind and solar, and the net position. */
export function publishedForecasts(): SeedSeries[] {
  return rowsOf<SeriesSpec & { area: string }>('forecasts-2026-07-07').map((spec): SeedSeries => {
    const own = { ...spec, area: eicOf(spec.area) };
    if (own.column === 'load_forecast') return { ...own, column: 'load', dataset: 'load_forecast' };
    return {
      ...own,
      column: 'day_ahead',
      dataset: own.item === undefined ? 'net_positions' : 'wind_solar_forecast',
    };
  });
}

/** Spain's output in July 2026, solar beside the sum of its other fuels, as rows to seed a cache with. */
export function publishedGeneration(): SeedSeries[] {
  return rowsOf<SeriesSpec & { area: string }>('generation-spain-2026-07').map((spec) => ({
    ...spec,
    area: eicOf(spec.area),
    column: 'output',
    dataset: 'generation',
  }));
}

/**
 * Metered flows between France and Great Britain in July 2026, as rows to seed a cache with. The file has the border of the
 * price zone, the same figures again for the United Kingdom as a country, and those of its three cables.
 */
export function publishedFlows(): SeedSeries[] {
  const rows = rowsOf<SeriesSpec & { area: string; partner: string }>(
    'flows-france-britain-2026-07',
  );
  const country = rows
    .filter(({ area, partner }) => area === 'GB' || partner === 'GB')
    .map((row) => (row.area === 'GB' ? { ...row, area: 'UK' } : { ...row, partner: 'UK' }));
  return [...rows, ...country].map((spec) => ({
    ...spec,
    area: eicOf(spec.area),
    column: 'flow',
    dataset: 'flows',
    partner: eicOf(spec.partner),
  }));
}

/** Net positions of Southeastern Norway from 10:00Z on 7 July 2026, as rows to seed a cache with. */
export function publishedNetPositions(): SeedSeries[] {
  type Spec = SeriesSpec & { area: string; column: 'day_ahead' | 'total' };
  return rowsOf<Spec>('net-positions-no1').map((spec) => ({
    ...spec,
    area: eicOf(spec.area),
    dataset: 'net_positions',
  }));
}

/** Belgian imbalance prices and volumes of 21 to 23 December 2026, as rows to seed a cache with. All were provisional. */
export function publishedImbalance(): SeedSeries[] {
  type Spec = SeriesSpec & { area: string; column: 'deficit' | 'surplus' | 'volume' };
  const PROVISIONAL = 2;
  return rowsOf<Spec>('imbalance-belgium-2026-12').flatMap((spec): SeedSeries[] => {
    const own = { ...spec, area: eicOf(spec.area) };
    const status = {
      ...own,
      column: 'status',
      values: spec.values.map(() => PROVISIONAL),
    } as const;
    if (own.column === 'volume') {
      return [
        { ...own, column: own.column, dataset: 'imbalance_volumes' },
        { ...status, dataset: 'imbalance_volumes' },
      ];
    }
    const prices: SeedSeries = { ...own, column: own.column, dataset: 'imbalance_prices' };
    // Both prices stand in one row, which has one status.
    return own.column === 'surplus'
      ? [prices, { ...status, dataset: 'imbalance_prices' }]
      : [prices];
  });
}

/** Published notices, current and as one month's file holds them. */
export function publishedNotices(
  name:
    | 'outages-filed-twice-2026-07'
    | 'outages-french-nuclear-2026-07'
    | 'outages-norway-germany-2026-07',
): StoredNotice[] {
  return rowsOf<Partial<StoredNotice> & Pick<StoredNotice, 'segments'>>(name).map((row) => ({
    area: '',
    areaTypes: null,
    assetCodes: null,
    assetNames: null,
    assetType: null,
    comment: null,
    current: true,
    dataset: 'generation_outages',
    end: null,
    fuel: null,
    installedMw: null,
    instance: '',
    minMw: Math.min(...row.segments.map(([, , mw]) => mw ?? Number.POSITIVE_INFINITY)),
    partner: null,
    partnerTypes: null,
    published: null,
    reason: null,
    start: null,
    status: 'Active',
    type: null,
    version: 1,
    ...row,
  }));
}

/** Registry records of the units in the notices, and of the three units called Flamanville. */
export function publishedUnits(): UnitRecord[] {
  return rowsOf<Partial<UnitRecord> & Pick<UnitRecord, 'unitCode' | 'validFrom'>>('units').map(
    (row) => ({
      area: null,
      areaTypes: 'BZN',
      fuel: null,
      location: null,
      plantCode: null,
      plantMw: null,
      plantName: null,
      status: null,
      unitMw: null,
      unitName: null,
      validTo: null,
      voltageKv: null,
      ...row,
    }),
  );
}

/**
 * What the units called Flamanville produced: 1 and 2 on 1 July 2026, 3 in the whole month. The file leaves output blank
 * while a unit only draws power, so it is given here in runs without a blank.
 */
export function publishedUnitOutput(): SeedSeries[] {
  type Run = { item: string; minutes: number; start: string; values: number[] };
  const runs = rowsOf<Run & { area: string; column: 'consumption' | 'output' }>(
    'unit-output-flamanville-2026-07',
  );
  return [...Map.groupBy(runs, ({ column, item }) => `${item} ${column}`).values()].map((own) => {
    const [first] = own as [(typeof own)[number]];
    const values: (number | null)[] = [];
    for (const run of own) {
      const at = (sec(run.start) - sec(first.start)) / 60 / run.minutes;
      while (values.length < at) values.push(null);
      values.push(...run.values);
    }
    return { ...first, area: eicOf(first.area), dataset: 'unit_generation', values };
  });
}

/** Norway's reservoirs in weeks 50 and 51 of 2025 and 2026, and those of its zones in week 51. */
export function publishedStorage(): StorageRow[] {
  return rowsOf<StorageRow>('reservoirs-norway').map((row) => ({ ...row, area: eicOf(row.area) }));
}
