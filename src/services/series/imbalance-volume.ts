/**
 * @fileoverview The system volume that goes with an area's imbalance prices: which areas file it, and how it adds up over
 * them and over time (R13, R18).
 * @module services/series/imbalance-volume
 */

import { AREAS } from '@/data/areas.generated.js';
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

/** The energy of each stretch of time, NaN where none is published. */
export interface Energy {
  /** Intervals without a value. */
  absent: Uint16Array;
  /** 1 where the stretch is exactly one interval, whose published value `mwh` then is. */
  isWhole: Uint8Array;
  mwh: Float64Array;
}

/** Adds up energy over stretches in order. An interval that a stretch covers in part counts with that part of its energy. */
export function energyIn(
  t: Timeline,
  { end, start }: { end: Float64Array; start: Float64Array },
): Energy {
  const mwh = new Float64Array(start.length).fill(Number.NaN);
  const absent = new Uint16Array(start.length);
  const isWhole = new Uint8Array(start.length);
  const endOf = (i: number) => (t.start[i] as number) + (t.minutes[i] as number) * 60;
  let first = 0;
  for (let at = 0; at < start.length; at++) {
    const from = start[at] as number;
    const to = end[at] as number;
    while (first < t.start.length && endOf(first) <= from) first++;
    let sum = 0;
    let isPublished = false;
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
      isPublished = true;
      if (own === from && until === to) isWhole[at] = 1;
    }
    absent[at] = missing;
    if (isPublished) mwh[at] = sum;
  }
  return { absent, isWhole, mwh };
}
