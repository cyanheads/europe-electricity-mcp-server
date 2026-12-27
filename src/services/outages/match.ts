/**
 * @fileoverview One notice against the window of its area: what is left and what is lost there, and the orders for a list.
 * @module services/outages/match
 */

import type { FoldedNotice } from '@/services/outages/fold.js';
import { lowestMw } from '@/services/outages/merge.js';
import { energyOf, generationLoss, segmentsIn } from '@/services/outages/totals.js';
import type { Segment, Span, StoredNotice } from '@/services/types.js';
import type { UnitIndex } from '@/services/units/registry.js';

/** A notice against the window of its area. */
export interface Match {
  /** Only for a generation asset. Undefined MW means no step had both capacities. */
  generation?: { mw: number | undefined; mwh: number | undefined };
  /** Registered for a plant or unit, as filed for a line or a wind farm connection. */
  installed: number | undefined;
  /** Capacity left at peak generation loss, otherwise the lowest published capacity. */
  lowest: number | null;
  notice: FoldedNotice;
  /** The notice's segments inside the window. None when it isn't in force there. */
  steps: Segment[];
  window: Span;
  /** The clock of the area asked for. */
  zone: string;
}

/** `units` is given for notices about plants and units, whose capacity the registry holds. */
export function measure(
  notice: FoldedNotice,
  zone: string,
  window: Span,
  units: UnitIndex | undefined,
): Match {
  const steps = segmentsIn(notice, window);
  if (units && notice.assetCodes && steps.length > 0) {
    const { installed, available, lost, peak } = generationLoss(units, notice.assetCodes, steps);
    return {
      installed,
      lowest: available,
      notice,
      steps,
      window,
      zone,
      generation: {
        mw: peak,
        mwh: peak === undefined || window.from === window.to ? undefined : energyOf(lost),
      },
    };
  }
  const installed = notice.installedMw ?? undefined;
  return { installed, lowest: lowestMw(steps), notice, steps, window, zone };
}

/** Whether the notice's newest version lies outside the window. */
export const isElsewhere = ({ steps }: Match): boolean => steps.length === 0;

/** Whether a notice counts in totals (R14). */
export const isLive = ({ current, status }: StoredNotice): boolean =>
  current && status === 'Active';

/** Greatest known loss in MW, absent when the capacity isn't known. */
export function unavailableMw({ generation, installed, lowest }: Match): number | undefined {
  if (generation) return generation.mw;
  if (installed === undefined || lowest === null) return;
  return Math.max(0, installed - lowest);
}

/** Smaller first. What a line or cable loses isn't what a border has left, so lines come after borders. */
function lossRank(match: Match): [group: number, rank: number] {
  if (match.notice.dataset === 'transmission_outages') return [0, match.lowest ?? Infinity];
  const lost = unavailableMw(match);
  return lost === undefined ? [2, match.lowest ?? Infinity] : [1, -lost];
}

const byPublished = (a: Match, b: Match) =>
  (b.notice.published ?? 0) - (a.notice.published ?? 0) ||
  (a.notice.instance < b.notice.instance ? -1 : 1);

/** Greatest loss, newest start, soonest end or newest report first. The newer report decides between equals. */
export const ORDERS = {
  largest(a: Match, b: Match) {
    const [groupA, rankA] = lossRank(a);
    const [groupB, rankB] = lossRank(b);
    // Two infinite ranks have no difference to subtract.
    return groupA - groupB || (rankA === rankB ? byPublished(a, b) : rankA - rankB);
  },
  start: (a: Match, b: Match) => (b.notice.start ?? 0) - (a.notice.start ?? 0) || byPublished(a, b),
  end: (a: Match, b: Match) =>
    (a.notice.end ?? Infinity) - (b.notice.end ?? Infinity) || byPublished(a, b),
  published: byPublished,
};
