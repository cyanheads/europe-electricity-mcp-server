/**
 * @fileoverview The system volume that goes with an area's imbalance prices: which areas file it, and how it adds up over
 * them and over time (R13, R18).
 * @module services/series/imbalance-volume
 */

import { AREAS } from '@/data/areas.generated.js';
import { STATUS_VALUES } from '@/data/datasets.js';
import { areaByEic } from '@/services/areas/resolve.js';
import type { AreaRecord, StoredSeries, Timeline } from '@/services/types.js';

/** Where an area's system volume is filed. */
export interface VolumeSource {
  /** What the volume is for: the country where it is national, as in Italy, else the area itself. */
  holder: AreaRecord;
  /** The areas that file it. Several, such as Germany's control areas, are added up. */
  sources: readonly AreaRecord[];
}

/** Whether the area files system volumes of its own. */
export function filesVolumes(area: AreaRecord): boolean {
  return area.reports.includes('imbalance_volumes');
}

/** The volume of an area is its own, its country's, or that of its country's control areas together. */
export function volumeSourceOf(record: AreaRecord): VolumeSource {
  const country = record.types.includes('CTY') ? record : record.parent && areaByEic(record.parent);
  if (filesVolumes(record) || !country) return { holder: record, sources: [record] };
  if (filesVolumes(country)) return { holder: country, sources: [country] };
  const controlAreas = AREAS.filter(
    (area) => area.parent === country.eic && area.types.includes('CTA') && filesVolumes(area),
  );
  return { holder: record, sources: controlAreas.length > 0 ? controlAreas : [record] };
}

/** Adds up the volumes of `count` areas, interval by interval. Where one of them has no value there is no sum. */
export function addUp(series: readonly StoredSeries[], count: number): StoredSeries[] {
  if (count === 1) return [...series];
  return [...Map.groupBy(series, ({ minutes }) => minutes).values()].flatMap((own) => {
    const byDay = Map.groupBy(
      own.flatMap(({ days }) => [...days]),
      ([day]) => day,
    );
    const days = new Map(
      [...byDay].flatMap(([day, values]): [number, Float64Array][] =>
        values.length === count ? [[day, sumOf(values.map(([, value]) => value))]] : [],
      ),
    );
    return own.slice(0, 1).map((first) => ({ ...first, days }));
  });
}

/** NaN in one is NaN in the sum. */
function sumOf([first = new Float64Array(), ...others]: readonly Float64Array[]): Float64Array {
  return first.map((value, i) => others.reduce((sum, own) => sum + (own[i] as number), value));
}

/** Price and volume settlement, from the most final to the least. */
export const STATUSES = ['final', 'not_stated', 'provisional'] as const;
const RANKS = STATUS_VALUES.map((status) =>
  STATUSES.indexOf(
    status === 'Final' ? 'final' : status === 'Intermediate' ? 'provisional' : 'not_stated',
  ),
);

/** A missing status says as little as a blank one. */
export function statusRank(code: number): number {
  return RANKS[code] ?? STATUSES.indexOf('not_stated');
}

/** One rank per native volume, after summing control areas. */
export interface VolumeTimeline extends Timeline {
  ranks: Float64Array;
}

/** Read status from the same resolution that supplied each value, even where a finer series has gaps. */
export function rankedVolumes(
  grid: Timeline,
  volumes: readonly StoredSeries[],
  statuses: readonly StoredSeries[],
  count: number,
): VolumeTimeline {
  const layers = volumes
    .toSorted((a, b) => a.minutes - b.minutes)
    .map(({ days, minutes }) => ({
      days,
      minutes,
      own: statuses.filter((series) => series.minutes === minutes),
    }));
  const ranks = grid.value.map((value, i) => {
    if (Number.isNaN(value)) return Number.NaN;
    const at = grid.start[i] as number;
    const day = Math.floor(at / 86_400);
    for (const { days, minutes, own } of layers) {
      const slot = Math.floor((at - day * 86_400) / (minutes * 60));
      if (Number.isNaN(days.get(day)?.[slot] ?? Number.NaN)) continue;
      let rank = own.length === count ? 0 : STATUSES.indexOf('not_stated');
      for (const status of own) {
        rank = Math.max(rank, statusRank(status.days.get(day)?.[slot] ?? Number.NaN));
      }
      return rank;
    }
    throw new Error('A published volume has no source interval.');
  });
  return { ...grid, ranks };
}

/** The energy of each stretch of time, NaN where none is published. */
export interface Energy {
  /** Intervals without a value. */
  absent: Uint16Array;
  /** Native intervals contributing to any of the stretches, counted once each. */
  counts: Record<(typeof STATUSES)[number], number>;
  /** 1 where the stretch is exactly one interval, whose published value `mwh` then is. */
  isWhole: Uint8Array;
  mwh: Float64Array;
  /** Least final rank among the intervals contributing to each sum. */
  ranks: Float64Array;
}

/** Adds up energy over stretches in order. An interval that a stretch covers in part counts with that part of its energy. */
export function energyIn(
  t: VolumeTimeline,
  { end, start }: { end: Float64Array; start: Float64Array },
): Energy {
  const mwh = new Float64Array(start.length).fill(Number.NaN);
  const absent = new Uint16Array(start.length);
  const isWhole = new Uint8Array(start.length);
  const ranks = new Float64Array(start.length).fill(Number.NaN);
  const counts = { final: 0, not_stated: 0, provisional: 0 };
  const endOf = (i: number) => (t.start[i] as number) + (t.minutes[i] as number) * 60;
  let first = 0;
  let counted = -1;
  for (let at = 0; at < start.length; at++) {
    const from = start[at] as number;
    const to = end[at] as number;
    while (first < t.start.length && endOf(first) <= from) first++;
    let sum = 0;
    let leastFinal = -1;
    let missing = 0;
    for (let i = first; i < t.start.length && (t.start[i] as number) < to; i++) {
      const value = t.value[i] as number;
      if (Number.isNaN(value)) {
        missing++;
        continue;
      }
      const own = t.start[i] as number;
      const until = endOf(i);
      const covered = Math.min(until, to) - Math.max(own, from);
      // Only a cut interval is divided, so that a whole one stays exactly as published.
      sum += covered === until - own ? value : (value * covered) / (until - own);
      const rank = t.ranks[i] as number;
      leastFinal = Math.max(leastFinal, rank);
      if (i > counted) {
        counts[STATUSES[rank] as keyof typeof counts]++;
        counted = i;
      }
      if (own === from && until === to) isWhole[at] = 1;
    }
    absent[at] = missing;
    if (leastFinal >= 0) {
      mwh[at] = sum;
      ranks[at] = leastFinal;
    }
  }
  return { absent, counts, isWhole, mwh, ranks };
}
