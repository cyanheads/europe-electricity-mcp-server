/**
 * @fileoverview Which of the areas asked for a notice belongs to: its own area, or either end of a border (R16).
 * @module services/outages/ends
 */

import { areaByEic } from '@/services/areas/resolve.js';
import { type FoldedNotice, isControlArea } from '@/services/outages/fold.js';
import type { Eic, StoredNotice } from '@/services/types.js';

/** Finds the end of a notice that was asked for, or undefined when neither was. `byId` holds its folded copies. */
export type EndFinder = (
  notice: FoldedNotice,
  byId: ReadonlyMap<string, StoredNotice>,
) => Eic | undefined;

/** Takes the areas asked for and those on the other side of a border. Each is undefined where any will do. */
export function endFinder(
  wanted: ReadonlySet<Eic> | undefined,
  opposite: ReadonlySet<Eic> | undefined,
): EndFinder {
  const holds = (side: readonly Eic[], asked: ReadonlySet<Eic> | undefined) =>
    asked === undefined || side.some((eic) => asked.has(eic));
  return ({ alsoFiledAs, area, partner }, byId) => {
    const copies = alsoFiledAs.flatMap((id) => byId.get(id) ?? []);
    const from = [...withZones(area), ...copies.map((copy) => copy.area)];
    if (partner === null) return !opposite && holds(from, wanted) ? area : undefined;
    const to = [...withZones(partner), ...copies.flatMap((copy) => copy.partner ?? [])];
    if (holds(from, wanted) && holds(to, opposite)) return wanted || !opposite ? area : partner;
    if (holds(to, wanted) && holds(from, opposite)) return wanted ? partner : area;
    return;
  };
}

/** An area and the price zones a control area stands for while its notice has no copy under one of them. */
function withZones(eic: Eic): readonly Eic[] {
  return isControlArea(eic) ? [eic, ...(areaByEic(eic)?.zones ?? [])] : [eic];
}
