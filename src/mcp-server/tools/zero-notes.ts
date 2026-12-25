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
  const affected = present
    .map(({ area, first, last }) =>
      first === last ? `${area} (${first})` : `${area} (${first} to ${last})`,
    )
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
  return {
    area,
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
  for (const at of timestamps) {
    if (at < first) first = at;
    if (at > last) last = at;
  }
  return { area, first: formatLocal(first, zone), last: formatLocal(last, zone) };
}
