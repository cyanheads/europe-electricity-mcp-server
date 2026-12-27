/**
 * @fileoverview Notes for published zeros that can stand for missing values, grouped per dataset.
 * @module mcp-server/tools/zero-notes
 */

import { DATASETS } from '@/data/datasets.js';
import { formatLocal } from '@/services/time/zones.js';
import type { DatasetId, Timeline } from '@/services/types.js';

/** One area's first and last affected interval, ISO week or year. */
export interface ZeroSpan {
  area: string;
  comparison?: boolean;
  count: number;
  first: string;
  last: string;
}

/**
 * Formats one note per dataset naming every affected area with its first and last affected interval, ISO week or year.
 * Returns an empty array when no area is affected.
 */
export function zeroNote(dataset: DatasetId, spans: readonly (ZeroSpan | undefined)[]): string[] {
  const present = spans.filter((span) => span !== undefined);
  if (present.length === 0) return [];
  const unit =
    dataset === 'installed_capacity' ? 'year' : dataset === 'hydro_storage' ? 'week' : 'interval';
  const affected = present
    .map(({ area, count, first, last, comparison }) => {
      const kind = comparison ? 'comparison week' : unit;
      const when = count === 1 ? first : `first ${first}, last ${last}`;
      return `${area} (${count} ${kind}${count === 1 ? '' : 's'}, ${when})`;
    })
    .join(', ');
  return [
    `${DATASETS[dataset].title}: published 0 for ${affected}. A zero here is as published and can stand for a missing value, so means, totals, lows, changes or forecast errors that include it can be wrong.`,
  ];
}

/** First and last interval in `timeline` whose published value is 0, formatted in `zone`. */
export function timelineZeroSpan(
  area: string,
  { start, value }: Timeline,
  zone: string,
): ZeroSpan | undefined {
  const first = value.indexOf(0);
  if (first < 0) return;
  const last = value.lastIndexOf(0);
  let count = 1;
  for (let i = first + 1; i <= last; i++) if (value[i] === 0) count++;
  return {
    area,
    count,
    first: formatLocal(start[first] as number, zone),
    last: formatLocal(start[last] as number, zone),
  };
}

/** Earliest and latest Unix timestamp (seconds) in `timestamps`, formatted in `zone`. */
export function timestampZeroSpan(
  area: string,
  timestamps: readonly number[],
  zone: string,
): ZeroSpan | undefined {
  const [head] = timestamps;
  if (head === undefined) return;
  let first = head;
  let last = head;
  // A like-day interval can contribute to several price-driver periods.
  const distinct = new Set(timestamps);
  for (const at of distinct) {
    if (at < first) first = at;
    if (at > last) last = at;
  }
  return {
    area,
    count: distinct.size,
    first: formatLocal(first, zone),
    last: formatLocal(last, zone),
  };
}
