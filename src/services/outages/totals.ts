/**
 * @fileoverview Unavailable capacity and energy, each unit counted once however many notices it has (R17).
 * @module services/outages/totals
 */

import { areaByEic } from '@/services/areas/resolve.js';
import { lossByDay, type WindowLoss } from '@/services/outages/by-day.js';
import { lowestMw } from '@/services/outages/merge.js';
import { roundPower } from '@/services/rounding.js';
import { chunksOf, eachSlice } from '@/services/series/slices.js';
import { formatLocal } from '@/services/time/zones.js';
import type {
  DayLoss,
  FuelTotal,
  Segment,
  Span,
  StoredNotice,
  UnitLoss,
} from '@/services/types.js';
import type { UnitIndex } from '@/services/units/registry.js';

const HOUR = 3600;
/** Notices put together by asset in one go. */
const NOTICES_PER_SLICE = 1500;

/** What was lost, by day, by fuel and by unit. */
export interface OutageTotals {
  /** Every date of the window, in order. They add up to the energy in `byFuel`, and there are none where that has none. */
  byDay: DayLoss[];
  byFuel: FuelTotal[];
  units: UnitLoss[];
}

/** A stretch of time with one value: MW lost, or MW left. */
interface Step extends Span {
  mw: number;
}

/** One asset's live notices, and what they take away together. */
interface Asset {
  /** Whether nothing was left at some moment. */
  atZero: boolean;
  code: string;
  fuel: string;
  /** Undefined when the registry has no capacity for the code. */
  installed: number | undefined;
  /** Empty when that or the capacity left isn't known. A stretch without a loss has 0. */
  lost: Step[];
  /** Newest first. */
  notices: StoredNotice[];
  /** The plant a unit belongs to. */
  plantCode: string | null | undefined;
}

/**
 * The part of a notice's segments inside the window; empty when it isn't in force there (R14). A window whose `from` equals
 * its `to` is one moment.
 */
export function segmentsIn(notice: StoredNotice, { from, to }: Span): Segment[] {
  const end = Math.max(to, from + 1);
  return notice.segments.flatMap(([starts, ends, mw]): Segment[] =>
    starts < end && ends > from ? [[Math.max(starts, from), Math.min(ends, end), mw]] : [],
  );
}

/** The index with its answers kept, for one search: thousands of notices ask about the same assets at the same time. */
export function withMemory(units: UnitIndex): UnitIndex {
  const keep = <T>(look: (code: string, at: number) => T) => {
    const known = new Map<string, { answer: T }>();
    return (code: string, at: number): T => {
      const key = `${code} ${at}`;
      const kept = known.get(key) ?? { answer: look(code, at) };
      known.set(key, kept);
      return kept.answer;
    };
  };
  return { ...units, byCode: keep(units.byCode), plantUnits: keep(units.plantUnits) };
}

/** Capacity at the start of one step, or the next usable registration (R17). */
export function registeredMw(
  units: UnitIndex,
  code: string,
  window: Pick<Span, 'from'>,
): number | undefined {
  const unit = units.byCode(code, window.from);
  if (!unit || unit.validFrom > window.from) {
    const plant = units.plantUnits(code, window.from).find(({ plantMw }) => plantMw !== null);
    if (plant) return plant.plantMw ?? undefined;
  }
  for (let next = unit; next; next = units.byCode(code, next.validTo)) {
    if (next.unitMw !== null) return next.unitMw;
    if (next.validTo === null) break;
  }
  return;
}

/** A registration can start during a constant published step, or overlap an earlier open-ended one. */
function splitAtRegistrations(steps: readonly Step[], boundaries: readonly number[]): Step[] {
  const split: Step[] = [];
  let next = 0;
  for (const step of steps) {
    let from = step.from;
    for (let end = boundaries[next]; end !== undefined && end < step.to; end = boundaries[++next]) {
      if (end > from) split.push({ from, to: end, mw: step.mw });
      from = Math.max(from, end);
    }
    split.push({ from, to: step.to, mw: step.mw });
  }
  return split;
}

/** Compute notice and combined losses on the same timeline. The first positive peak fixes the reported pair of capacities. */
export function generationLoss(units: UnitIndex, code: string, segments: readonly Segment[]) {
  const start = segments.reduce((earliest, [from]) => Math.min(earliest, from), Infinity);
  const left = splitAtRegistrations(leftOver(segments), units.boundaries(code));
  const lost: Step[] = [];
  let installed = registeredMw(units, code, { from: start });
  let available = lowestMw(segments);
  let peak: number | undefined;
  for (const step of left) {
    const capacity = registeredMw(units, code, step);
    if (capacity === undefined) continue;
    const mw = Math.max(0, capacity - step.mw);
    if (mw > (peak ?? 0)) {
      installed = capacity;
      available = step.mw;
    }
    peak = Math.max(mw, peak ?? 0);
    lost.push({ ...step, mw });
  }
  return { installed, available, lost, peak, start };
}

/**
 * Totals by day, by fuel and by unit, over the notices that are current, active and in force in the window. Fuels and units
 * come by energy lost, then by MW. A window whose `from` equals its `to` is one moment and has no energy. Pass a function when
 * areas in several time zones each have their own window. Copies have to be folded first, or `notices` counts them.
 */
export function outageTotals(
  notices: readonly StoredNotice[],
  units: UnitIndex,
  window: Span | ((notice: StoredNotice) => Span),
): OutageTotals {
  const windowOf = typeof window === 'function' ? window : () => window;
  return totalsOf(assetsOf(notices, units, windowOf), windowOf, units);
}

/** The same a slice at a time, for more notices than one country has. */
export async function outageTotalsInSlices(
  notices: readonly StoredNotice[],
  units: UnitIndex,
  windowOf: (notice: StoredNotice) => Span,
  signal: AbortSignal,
): Promise<OutageTotals> {
  const byAsset = Map.groupBy(notices, ({ assetCodes }) => assetCodes);
  const slices = await eachSlice(chunksOf(byAsset.values(), NOTICES_PER_SLICE), signal, (chunk) =>
    assetsOf(chunk, units, windowOf),
  );
  const [totals] = await eachSlice([slices.flatMap((assets) => [...assets])], signal, (assets) =>
    totalsOf(new Map(assets), windowOf, units),
  );
  return totals as OutageTotals;
}

function totalsOf(
  assets: ReadonlyMap<string, Asset>,
  windowOf: (notice: StoredNotice) => Span,
  units: UnitIndex,
): OutageTotals {
  const entries = takeInUnits(assets, units).map((asset) => summarize(asset, windowOf));

  const byFuel = new Map<string, FuelTotal>();
  for (const { atZero, loss, lostMwh } of entries) {
    const total = byFuel.get(loss.fuel) ?? {
      fuel: loss.fuel,
      units: 0,
      units_at_zero: 0,
      unavailable_mw: 0,
      installed_mw: 0,
      units_without_installed: 0,
    };
    byFuel.set(loss.fuel, total);
    total.units++;
    if (atZero) total.units_at_zero++;
    // A member can establish a plant's loss even when the plant has no rating at that peak.
    if (loss.installed_mw === undefined || loss.unavailable_mw === undefined) {
      total.units_without_installed++;
    } else {
      total.installed_mw += loss.installed_mw;
    }
    if (loss.unavailable_mw === undefined) continue;
    total.unavailable_mw += loss.unavailable_mw;
    if (lostMwh !== undefined) total.unavailable_mwh = (total.unavailable_mwh ?? 0) + lostMwh;
  }
  return {
    byDay: lossByDay(
      entries.flatMap(({ inWindow, lostMwh }) => (lostMwh === undefined ? [] : inWindow)),
    ),
    byFuel: [...byFuel.values()].sort(byLoss).map(({ unavailable_mwh: mwh, ...total }) => ({
      ...total,
      installed_mw: roundPower(total.installed_mw),
      unavailable_mw: roundPower(total.unavailable_mw),
      ...(mwh !== undefined && { unavailable_mwh: roundPower(mwh) }),
    })),
    units: entries
      .map(({ loss }) => loss)
      .sort((a, b) => byLoss(a, b) || a.code.localeCompare(b.code)),
  };
}

/** The assets with a live notice, by code. */
function assetsOf(
  notices: readonly StoredNotice[],
  units: UnitIndex,
  windowOf: (notice: StoredNotice) => Span,
): Map<string, Asset> {
  const live = new Map<string, { left: Segment[]; notices: StoredNotice[] }>();
  for (const notice of notices) {
    if (!notice.current || notice.status !== 'Active' || !notice.assetCodes) continue;
    const inForce = segmentsIn(notice, windowOf(notice));
    if (inForce.length === 0) continue;
    const known = live.get(notice.assetCodes) ?? { left: [], notices: [] };
    known.left.push(...inForce);
    known.notices.push(notice);
    live.set(notice.assetCodes, known);
  }

  const assets = new Map<string, Asset>();
  for (const [code, { left, notices: own }] of live) {
    own.sort((a, b) => (b.published ?? 0) - (a.published ?? 0));
    const newest = own[0] as StoredNotice;
    const { installed, lost, start } = generationLoss(units, code, left);
    const record = units.byCode(code, start);
    assets.set(code, {
      code,
      installed,
      notices: own,
      fuel: newest.fuel ?? record?.fuel ?? 'unknown',
      atZero: left.some(([, , mw]) => mw === 0),
      lost,
      plantCode: record?.plantCode,
    });
  }
  return assets;
}

/**
 * Makes a plant with a notice of its own and its units one entry, which at each moment loses what the plant's notice says or
 * what its units' notices add up to, whichever is more. Units stay on their own when the plant's capacity isn't known.
 */
function takeInUnits(assets: ReadonlyMap<string, Asset>, units: UnitIndex): Asset[] {
  const taken = new Map<Asset, Asset[]>();
  const entries: Asset[] = [];
  for (const asset of assets.values()) {
    const plant = asset.plantCode ? assets.get(asset.plantCode) : undefined;
    if (!plant || plant === asset || plant.installed === undefined) entries.push(asset);
    else taken.set(plant, [...(taken.get(plant) ?? []), asset]);
  }
  return entries.map((entry) => {
    const members = taken.get(entry);
    if (!members) return entry;
    const ofMembers = overlaid(
      members.flatMap(({ lost }) => lost),
      (covering) => covering.reduce((sum, { mw }) => sum + mw, 0),
    );
    const lost = splitAtRegistrations(
      overlaid([...entry.lost, ...ofMembers], highest),
      units.boundaries(entry.code),
    );
    let installed = entry.installed;
    let atZero = entry.atZero;
    let peak = 0;
    for (const step of lost) {
      const capacity = registeredMw(units, entry.code, step);
      if (capacity !== undefined && step.mw >= capacity) atZero = true;
      if (step.mw > peak) {
        installed = capacity;
        peak = step.mw;
      }
    }
    return {
      ...entry,
      lost,
      installed,
      atZero,
      notices: [...entry.notices, ...members.flatMap(({ notices }) => notices)],
    };
  });
}

function summarize(
  { atZero, code, fuel, installed, lost, notices }: Asset,
  windowOf: (notice: StoredNotice) => Span,
): { atZero: boolean; inWindow: WindowLoss; loss: UnitLoss; lostMwh: number | undefined } {
  const newest = notices[0] as StoredNotice;
  const area = areaByEic(newest.area);
  const zone = area?.timeZone ?? 'UTC';
  const window = windowOf(newest);
  const lostMwh = lost.length === 0 || window.from === window.to ? undefined : energyOf(lost);
  const end = Math.max(...notices.map((notice) => notice.end ?? 0));
  return {
    atZero,
    inWindow: { lost, window, zone },
    lostMwh,
    loss: {
      unit: newest.assetNames ?? code,
      code,
      area: area?.code ?? newest.area,
      fuel,
      notices: notices.length,
      ...(installed !== undefined && { installed_mw: installed }),
      ...(lost.length > 0 && { unavailable_mw: roundPower(highest(lost)) }),
      ...(lostMwh !== undefined && { unavailable_mwh: roundPower(lostMwh) }),
      expected_end: formatLocal(end, zone),
    },
  };
}

type Loss = Pick<UnitLoss, 'unavailable_mw' | 'unavailable_mwh'>;

/** Most energy first, then most MW, then what has neither. */
function byLoss(a: Loss, b: Loss): number {
  return (
    (b.unavailable_mwh ?? -1) - (a.unavailable_mwh ?? -1) ||
    (b.unavailable_mw ?? -1) - (a.unavailable_mw ?? -1)
  );
}

/** What is left at each moment: the lowest of the segments that cover it. A segment without a value says nothing. */
function leftOver(segments: readonly Segment[]): Step[] {
  const steps = segments.flatMap(([from, to, mw]) => (mw === null ? [] : { from, to, mw }));
  return overlaid(steps, (covering) => Math.min(...covering.map(({ mw }) => mw)));
}

/** Unrounded MWh over non-overlapping, capacity-adjusted steps. */
export function energyOf(lost: readonly Step[]): number {
  return lost.reduce((sum, { from, mw, to }) => sum + (mw * (to - from)) / HOUR, 0);
}

function highest(steps: readonly Step[]): number {
  return steps.reduce((max, { mw }) => Math.max(max, mw), 0);
}

/** Steps that don't overlap: time cut at every bound, with the steps that cover a piece reduced to one value. */
function overlaid(steps: readonly Step[], reduce: (covering: readonly Step[]) => number): Step[] {
  if (steps.length < 2) return [...steps];
  const byStart = [...steps].sort((a, b) => a.from - b.from);
  const bounds = [...new Set(steps.flatMap(({ from, to }) => [from, to]))].sort((a, b) => a - b);
  const pieces: Step[] = [];
  let covering: Step[] = [];
  let next = 0;
  for (const [i, from] of bounds.entries()) {
    covering = covering.filter((step) => step.to > from);
    for (let step = byStart[next]; step?.from === from; step = byStart[++next]) covering.push(step);
    const to = bounds[i + 1];
    if (to !== undefined && covering.length > 0) pieces.push({ from, to, mw: reduce(covering) });
  }
  return pieces;
}
