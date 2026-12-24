/**
 * @fileoverview Joins the parts of a notice that lie in several month files (R15).
 * @module services/outages/merge
 */

import type { NoticeVersion, Segment, StoredNotice } from '@/services/types.js';

/** What one month file holds of a notice: the versions that changed something, and the number of the newest one in it. */
export interface MonthVersions {
  changes: readonly NoticeVersion[];
  newest: number;
}

/**
 * One notice per `instance`, with its header from the highest version and its segments joined in time. A month that only
 * holds a lower version adds nothing: the notice has left it. Pass the rows month by month, oldest first.
 */
export function mergeMonths(rows: readonly StoredNotice[]): StoredNotice[] {
  return [...Map.groupBy(rows, (row) => row.instance).values()].map((parts) => {
    const [first, ...others] = parts as [StoredNotice, ...StoredNotice[]];
    if (others.length === 0) return first;
    const version = Math.max(...parts.map((part) => part.version));
    const newest = parts.filter((part) => part.version === version);
    const segments = joined(newest.map((part) => part.segments));
    return {
      ...(newest[0] as StoredNotice),
      // Files are exported at different times, and a version that was replaced stays replaced.
      current: newest.every((part) => part.current),
      minMw: lowestMw(segments),
      segments,
    };
  });
}

/** The versions of one notice that changed something in any month, by number, each with its segments over all months. */
export function mergeVersions(months: readonly MonthVersions[]): NoticeVersion[] {
  const [only, ...others] = months;
  if (!only) return [];
  if (others.length === 0) return [...only.changes];

  const filed = new Map(months.flatMap(({ changes }) => changes).map((v) => [v.version, v]));
  const numbers = [...filed.keys()].sort((a, b) => a - b);
  const newest = Math.max(...months.map((month) => month.newest));
  return numbers.map((version, i) => ({
    ...(filed.get(version) as NoticeVersion),
    repeats: (numbers[i + 1] ?? newest + 1) - version - 1,
    segments: joined(
      months.map((month) =>
        version > month.newest
          ? []
          : (month.changes.findLast((change) => change.version <= version)?.segments ?? []),
      ),
    ),
  }));
}

/** The lowest value of any segment, or null when none has one. */
export function lowestMw(segments: readonly Segment[]): number | null {
  const values = segments.flatMap(([, , mw]) => mw ?? []);
  return values.length > 0 ? values.reduce((min, mw) => Math.min(min, mw)) : null;
}

/** Segments of consecutive months as one list, in which a segment that was cut at the end of a month is whole again. */
function joined(months: readonly (readonly Segment[])[]): Segment[] {
  const all: Segment[] = [];
  for (const [next, ...rest] of months) {
    if (!next) continue;
    const last = all.at(-1);
    if (last && last[1] === next[0] && last[2] === next[2]) {
      all[all.length - 1] = [last[0], next[1], last[2]];
    } else {
      all.push(next);
    }
    all.push(...rest);
  }
  return all;
}
