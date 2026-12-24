/**
 * @fileoverview Finds the notices of some areas in a window: months joined, copies folded, each measured against the window
 * of its area, and their earlier versions (R14 to R16).
 * @module services/outages/search
 */

import { areaByEic } from '@/services/areas/resolve.js';
import { readVersions } from '@/services/cache/reader.js';
import type { ReadSlice } from '@/services/cache/serve-call.js';
import type { EndFinder } from '@/services/outages/ends.js';
import { foldCopies } from '@/services/outages/fold.js';
import { isElsewhere, type Match, measure } from '@/services/outages/match.js';
import { mergeMonths, mergeVersions } from '@/services/outages/merge.js';
import { readMonth } from '@/services/outages/months.js';
import { monthsAround } from '@/services/series/side-by-side.js';
import { chunksOf, eachSlice } from '@/services/series/slices.js';
import { monthsOf } from '@/services/time/window.js';
import type { DatasetId, NoticeVersion, Span, StoredNotice } from '@/services/types.js';
import type { UnitIndex } from '@/services/units/registry.js';

/** Notices folded and measured in one go. */
const NOTICES_PER_SLICE = 2000;
/** Notices whose versions are read in one go. */
const VERSIONS_PER_SLICE = 500;

/** What to look for. */
export interface OutageSearch {
  datasets: readonly DatasetId[];
  /** Whether the notice was asked for, and by which end. */
  endOf: EndFinder;
  /** Also cancelled and withdrawn notices. */
  inactive: boolean;
  /** Also notices whose newest version has left the window, as the last version that was in it had them. */
  moved: boolean;
  /** Everything the areas' windows take in. */
  span: Span;
  /** The registry, for notices about plants and units. */
  units: UnitIndex | undefined;
  /** The window in one area's clock. */
  windowIn(zone: string): Span;
}

/** What was found, in no particular order. */
export interface FoundOutages {
  matches: Match[];
  /** The versions of some of the matches that changed something, by notice. One that never changed has no entry. */
  versionsOf(matches: readonly Match[]): Map<string, NoticeVersion[]>;
}

/** Reads the months of the window and returns every notice in force in it. Call it inside `withFiles()`. */
export async function findOutages(
  read: ReadSlice,
  signal: AbortSignal,
  { datasets, endOf, inactive, moved, span, units, windowIn }: OutageSearch,
): Promise<FoundOutages> {
  const parts: Part[] = [];
  for (const dataset of datasets) {
    for (const month of monthsOf(span)) {
      const notices = await readMonth(read, signal, {
        dataset,
        inactive,
        month,
        // A notice that left the window can still lie in one of its months.
        span: moved ? monthsAround(span) : span,
        superseded: moved,
      });
      parts.push(...notices.map((notice) => ({ month, notice })));
    }
  }
  const [merged = []] = await eachSlice([parts], signal, (all) =>
    mergeMonths(all.map(({ notice }) => notice)),
  );
  const byId = new Map(merged.map((notice) => [notice.instance, notice]));
  // A notice and its copy name the same asset, so assets can be worked through in turn.
  const byAsset = Map.groupBy(merged, ({ assetCodes, assetNames }) => assetCodes ?? assetNames);
  const measured = await eachSlice(chunksOf(byAsset.values(), NOTICES_PER_SLICE), signal, (chunk) =>
    foldCopies(chunk).flatMap((notice): Match[] => {
      const end = endOf(notice, byId);
      if (end === undefined) return [];
      const zone = areaByEic(end)?.timeZone ?? 'UTC';
      return [measure(notice, zone, windowIn(zone), units)];
    }),
  );
  const near = measured.flat();
  const versionsOf = versionReader(read, parts);
  const elsewhere = moved ? near.filter(isElsewhere).map((match) => [match]) : [];
  const last = await eachSlice(chunksOf(elsewhere, VERSIONS_PER_SLICE), signal, (chunk) =>
    lastInWindow(chunk, versionsOf(chunk), units, inactive),
  );
  return {
    matches: [...near.filter((match) => !isElsewhere(match)), ...last.flat()],
    versionsOf,
  };
}

/** What one month file holds of a notice. */
interface Part {
  month: string;
  notice: StoredNotice;
}

/** Reads the versions of some notices, joined over the months. */
function versionReader(read: ReadSlice, parts: readonly Part[]): FoundOutages['versionsOf'] {
  let byId: Map<string, Part[]> | undefined;
  return (matches) => {
    byId ??= Map.groupBy(parts, ({ notice }) => notice.instance);
    const wanted = new Map(
      matches.map(({ notice: { instance } }) => [instance, byId?.get(instance) ?? []]),
    );
    const fileOf = ({ month, notice }: Part) => `${notice.dataset} ${month}`;
    const stored = new Map(
      [...Map.groupBy([...wanted.values()].flat(), fileOf)].map(([file, held]) => {
        const [{ month, notice }] = held as [Part];
        const ids = held.map((part) => part.notice.instance);
        return [file, read((db) => readVersions(db, notice.dataset, [month], ids))];
      }),
    );
    return new Map(
      [...wanted].flatMap(([id, held]) => {
        const months = held.map((part) => ({ part, changes: stored.get(fileOf(part))?.get(id) }));
        if (months.every(({ changes }) => changes === undefined)) return [];
        const versions = mergeVersions(
          months.map(({ changes, part: { notice } }) => ({
            changes: changes ?? [asFirstVersion(notice)],
            newest: notice.version,
          })),
        );
        return [[id, versions]];
      }),
    );
  };
}

/** The one state that a month without changes has seen. */
function asFirstVersion(notice: StoredNotice): NoticeVersion {
  return {
    comment: notice.comment ?? '',
    end: notice.end ?? 0,
    published: notice.published ?? 0,
    reason: notice.reason ?? '',
    repeats: 0,
    segments: notice.segments,
    start: notice.start ?? 0,
    status: notice.status,
    type: notice.type ?? '',
    version: 1,
  };
}

/** Notices whose newest version is elsewhere, as the last version that was still in the window had them. */
function lastInWindow(
  matches: readonly Match[],
  versions: ReadonlyMap<string, NoticeVersion[]>,
  units: UnitIndex | undefined,
  inactive: boolean,
): Match[] {
  return matches.flatMap(({ notice, window, zone }) => {
    const own = versions.get(notice.instance) ?? [];
    for (const { repeats: _repeats, type, ...version } of own.toReversed()) {
      if (!inactive && version.status !== 'Active') continue;
      const earlier = { ...notice, ...version, type: type || null, current: false };
      const match = measure(earlier, zone, window, units);
      if (!isElsewhere(match)) return [match];
    }
    return [];
  });
}
