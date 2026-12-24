/**
 * @fileoverview The filter of an outage search by the name, code or place of what is out.
 * @module tests/services/outages/filters
 */

import { describe, expect, it } from 'vitest';
import { filtersOf, type OutageFilters } from '@/services/outages/filters.js';
import { measure } from '@/services/outages/match.js';
import type { StoredNotice } from '@/services/types.js';
import { createUnitIndex } from '@/services/units/registry.js';
import { noticeOf, unitOf } from './notice-of.js';

const WINDOW = { from: 0, to: 3600 };

/** A plant filed under abbreviations at the place it is known by, and one whose place is another plant's name. */
const temelin = { location: 'Temelín', plantCode: 'P-ETEM', plantName: 'ETEM_______' };
const registry = createUnitIndex([
  unitOf({ ...temelin, unitCode: 'U-ETEM1', unitName: 'ETEM_TG1___' }),
  unitOf({ ...temelin, unitCode: 'U-ETEM2', unitName: 'ETEM_TG2___' }),
  unitOf({ unitCode: 'U-ZAG', unitName: 'Zagreb B', plantCode: 'P-ZAG', plantName: 'Zagreb' }),
  unitOf({ unitCode: 'U-GOJ', unitName: 'Gojak AG3', plantCode: 'P-GOJ', location: 'Zagreb' }),
]);

/** Which of these assets a search for the name keeps. */
function kept(asset: string, codes: readonly string[]): string[] {
  const [filter] = filtersOf({ asset }, undefined, registry);
  return codes.filter((assetCodes) => {
    const notice = noticeOf({
      assetCodes,
      assetNames: null,
      instance: assetCodes,
      segments: [[0, 3600, 0]],
    });
    return filter?.test(measure({ ...notice, alsoFiledAs: [] }, 'UTC', WINDOW, registry));
  });
}

const ALL = ['U-ETEM1', 'U-ETEM2', 'P-ETEM', 'U-ZAG', 'P-ZAG', 'U-GOJ', 'P-GOJ', 'U-OTHER'];

describe('the asset filter', () => {
  it.each(['Temelín', 'temelin', 'Temeli\u0301n', 'TEMELIN'])(
    'finds units and their plant by the place, for "%s"',
    (name) => {
      expect(kept(name, ALL)).toEqual(['U-ETEM1', 'U-ETEM2', 'P-ETEM']);
    },
  );

  it('leaves places out where a plant has the name', () => {
    expect(kept('Zagreb', ALL)).toEqual(['U-ZAG', 'P-ZAG']);
  });

  it("finds a unit by its own code, and a plant's units by the plant's", () => {
    expect(kept('u-etem2', ALL)).toEqual(['U-ETEM2', 'P-ETEM']);
    expect(kept('P-ETEM', ALL)).toEqual(['U-ETEM1', 'U-ETEM2', 'P-ETEM']);
  });

  it('finds nothing for a name nobody has', () => {
    expect(kept('Atlantis', ALL)).toEqual([]);
  });

  it('finds a notice for several assets by the code of any of them', () => {
    expect(kept('U-ZAG', ['U-OTHER/U-ZAG', 'U-ZAG/U-OTHER', 'U-ZAGA/U-OTHER'])).toEqual([
      'U-OTHER/U-ZAG',
      'U-ZAG/U-OTHER',
    ]);
  });

  it('finds a unit filed without a name by the name it had in the registry at the time', () => {
    const units = createUnitIndex([
      // A whole plant's name comes first, so the registry alone answers "Nord" with this one.
      unitOf({ unitCode: 'U-NORD', unitName: 'Nord 1', plantCode: 'P-NORD', plantName: 'Nord' }),
      unitOf({ unitCode: 'U-SOLD', plantCode: 'P-SOLD', plantName: 'Nord Bay', validTo: 3600 }),
      unitOf({ unitCode: 'U-SOLD', plantCode: 'P-SOLD', plantName: 'Gamma', validFrom: 3600 }),
    ]);
    const [filter] = filtersOf({ asset: 'Nord' }, undefined, units);
    const isKept = (from: number) => {
      const segments: [number, number, number][] = [[from, from + 3600, 0]];
      const notice = noticeOf({
        assetCodes: 'U-SOLD',
        assetNames: null,
        instance: 'SOLD',
        segments,
      });
      const window = { from, to: from + 3600 };
      return filter?.test(measure({ ...notice, alsoFiledAs: [] }, 'UTC', window, units));
    };
    expect(isKept(0)).toBe(true);
    expect(isKept(3600)).toBe(false);
  });
});

describe('the other filters', () => {
  const at = (own: Partial<StoredNotice>, installed: number | undefined, lowest: number | null) => {
    const notice = { ...noticeOf({ instance: 'A', segments: [], ...own }), alsoFiledAs: [] };
    return { installed, lowest, notice, steps: [], window: WINDOW, zone: 'UTC' };
  };

  it.each<[string, OutageFilters, string[] | undefined, boolean[]]>([
    ['type', { type: 'planned' }, undefined, [true, false, false]],
    ['fuels', {}, ['nuclear'], [false, true, false]],
    ['min_unavailable_mw', { min_unavailable_mw: 60 }, undefined, [true, false, false]],
    ['text', { text: 'boiler' }, undefined, [false, true, false]],
  ])('%s keeps what has it, and not what publishes none', (name, sent, fuels, keeps) => {
    const matches = [
      at({ type: 'Planned', fuel: 'gas', reason: 'Turbine' }, 100, 40),
      at({ type: 'Forced', fuel: 'nuclear', comment: 'Boiler' }, 100, 41),
      at({ type: null, fuel: null }, undefined, 0),
    ];
    const filters = filtersOf(sent, fuels, undefined);
    expect(filters.map((filter) => filter.name)).toEqual([name]);
    expect(matches.map((match) => filters[0]?.test(match))).toEqual(keeps);
  });
});
