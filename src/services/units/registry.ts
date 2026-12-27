/**
 * @fileoverview The unit registry in memory: capacity by code and date, and units by name (R11, R17, R19).
 * @module services/units/registry
 */

import type { Span, UnitRecord } from '@/services/types.js';
import { type UnitMatcher, unitMatcher } from '@/services/units/match.js';

/**
 * More than any plant has. Some Italian units are entered in kW, 288,000 for 288 MW. Elsewhere the largest capacity in the
 * registry is 6,002 MW, and among Italian codes, which start with 26W, the largest real one is 3,446 MW.
 */
const maxMw = (unitCode: string): number => (unitCode.startsWith('26W') ? 4000 : 7000);

/** Looks units up. `at` is epoch seconds: the record in force then, or else the first one after it. */
export interface UnitIndex {
  /** Instants when the registry's choice for this unit or plant can change, in order. */
  boundaries(code: string): readonly number[];
  /** By unit code. */
  byCode(code: string, at: number): UnitRecord | undefined;
  /** Up to three plant names near one that matches nothing, nearest first. */
  closest(input: string): string[];
  /** The commissioned records of a unit that hold at some time in the span, oldest first. */
  inService(code: string, span: Span): UnitRecord[];
  /** Every unit the input names, or the candidates when it fits several plants (R19). Each with its newest record. */
  match(input: string): { kind: 'ambiguous' | 'units'; units: UnitRecord[] } | { kind: 'none' };
  /** By plant code, units in force first; the plant's own capacity is `plantMw` on each record. */
  plantUnits(code: string, at: number): UnitRecord[];
  /** The whole registry as published, with capacities that can't be true. */
  readonly records: readonly UnitRecord[];
}

/** The record with null for a capacity that can't be true, as lookups give it. The record itself when there is none. */
export function withoutWrongMw(record: UnitRecord): UnitRecord {
  const { plantMw, unitCode, unitMw } = record;
  const max = maxMw(unitCode);
  if ((unitMw ?? 0) <= max && (plantMw ?? 0) <= max) return record;
  const plausible = (mw: number | null) => (mw !== null && mw <= max ? mw : null);
  return { ...record, plantMw: plausible(plantMw), unitMw: plausible(unitMw) };
}

/** Indexes the registry. Tools use the index `getServices().units()` keeps. */
export function createUnitIndex(published: readonly UnitRecord[]): UnitIndex {
  const records = published.map(withoutWrongMw);
  const byUnit = Map.groupBy(records, (record) => record.unitCode);
  const byPlant = new Map<string, Set<string>>();
  for (const { plantCode, unitCode } of records) {
    if (plantCode === null) continue;
    const units = byPlant.get(plantCode);
    if (units) units.add(unitCode);
    else byPlant.set(plantCode, new Set([unitCode]));
  }

  const byCode = (code: string, at: number) => recordAt(byUnit.get(code) ?? [], at);
  const boundaries = new Map<string, number[]>();
  let matcher: UnitMatcher | undefined;
  // Reading every name takes a moment, and most calls don't look one up.
  const names = () =>
    (matcher ??= unitMatcher(records, (code) => newestOf(byUnit.get(code) ?? [])));
  return {
    byCode,
    boundaries(code) {
      const known = boundaries.get(code);
      if (known) return known;
      const changes = new Set<number>();
      for (const key of [code, ...(byPlant.get(code) ?? [])]) {
        for (const { validFrom, validTo } of byUnit.get(key) ?? []) {
          changes.add(validFrom);
          if (validTo !== null) changes.add(validTo);
        }
      }
      const ordered = [...changes].sort((a, b) => a - b);
      if (ordered.length) boundaries.set(code, ordered);
      return ordered;
    },
    closest: (input) => names().closest(input),
    match: (input) => names().match(input),
    records: published,
    inService: (code, { from, to }) =>
      (byUnit.get(code) ?? [])
        .filter((record) => isCommissioned(record) && record.validFrom < to)
        .filter(({ validTo }) => validTo === null || validTo > from)
        .sort((a, b) => a.validFrom - b.validFrom),
    plantUnits(code, at) {
      return [...(byPlant.get(code) ?? [])]
        .flatMap((unit) => byCode(unit, at) ?? [])
        .filter((record) => record.plantCode === code)
        .sort((a, b) => Math.max(a.validFrom, at) - Math.max(b.validFrom, at));
    },
  };
}

/** A unit that changed plants is listed under both for a time, so among records in force a commissioned one decides. */
function recordAt(records: readonly UnitRecord[], at: number): UnitRecord | undefined {
  let best: UnitRecord | undefined;
  for (const record of records) {
    if (record.validTo !== null && record.validTo <= at) continue;
    if (!best || isBetter(record, best, at)) best = record;
  }
  return best;
}

function isBetter(record: UnitRecord, best: UnitRecord, at: number): boolean {
  const wait = Math.max(record.validFrom, at) - Math.max(best.validFrom, at);
  if (wait !== 0) return wait < 0;
  const isInUse = Number(isCommissioned(record)) - Number(isCommissioned(best));
  return isInUse === 0 ? record.validFrom > best.validFrom : isInUse > 0;
}

/** The record that holds longest, a commissioned one among equals. */
function newestOf(records: readonly UnitRecord[]): UnitRecord | undefined {
  const end = Math.max(...records.map(({ validTo }) => validTo ?? Infinity));
  return recordAt(records, end === Infinity ? Number.MAX_SAFE_INTEGER : end - 1);
}

function isCommissioned({ status }: UnitRecord): boolean {
  return status === 'COMMISSIONED';
}
