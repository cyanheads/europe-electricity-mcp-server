/**
 * @fileoverview Folds an outage filed under both a price zone and its control area into one notice (R16).
 * @module services/outages/fold
 */

import { areaByEic } from '@/services/areas/resolve.js';
import type { Eic, StoredNotice } from '@/services/types.js';

/** A notice with the ids of its copies. */
export type FoldedNotice = StoredNotice & { alsoFiledAs: string[] };

/**
 * The zone's notice stays, with the ids of its copies in `alsoFiledAs`. A control-area notice without a match stays too.
 * A copy has the same assets, type, status, times and capacity, and each of its ends is the zone itself or a control area
 * around it. Each notice takes part in one match only, so two equal outages that were both filed twice are still two.
 */
export function foldCopies(notices: readonly StoredNotice[]): FoldedNotice[] {
  const isCopy = ({ area, partner }: StoredNotice) =>
    isControlArea(area) || (partner !== null && isControlArea(partner));
  const kept = new Map(
    notices.map((notice) => [notice, { ...notice, alsoFiledAs: [] as string[] }]),
  );
  const copies = notices.filter(isCopy);
  const copied = new Set(copies.map(assetOf));
  const originals = Map.groupBy(
    notices.filter((notice) => copied.has(assetOf(notice)) && !isCopy(notice)),
    contentOf,
  );
  for (const copy of copies) {
    const equals = originals.get(contentOf(copy)) ?? [];
    const at = equals.findIndex(
      ({ area, partner }) => liesIn(area, copy.area) && liesIn(partner, copy.partner),
    );
    const [original] = at === -1 ? [] : equals.splice(at, 1);
    if (!original) continue;
    kept.get(original)?.alsoFiledAs.push(copy.instance);
    kept.delete(copy);
  }
  return [...kept.values()];
}

/** Whether an area is a control area and not a price zone as well. */
export function isControlArea(eic: Eic): boolean {
  return areaByEic(eic)?.types.includes('BZN') === false;
}

/** Whether a zone is the area itself or inside it. */
function liesIn(zone: Eic | null, area: Eic | null): boolean {
  if (zone === area) return true;
  return zone !== null && area !== null && (areaByEic(area)?.zones?.includes(zone) ?? false);
}

/** Everything a copy shares with the notice it repeats. */
function contentOf(notice: StoredNotice): string {
  const { dataset, end, segments, start, status, type } = notice;
  return JSON.stringify([dataset, assetOf(notice), type, status, start, end, segments]);
}

/** The asset a notice is about. Some notices name an asset without giving its code. */
export function assetOf({ assetCodes, assetNames }: StoredNotice): string | null {
  return assetCodes ?? assetNames;
}
