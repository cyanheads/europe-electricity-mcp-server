/**
 * @fileoverview Prices of neighbouring zones over the same hours, with the published case T3.
 * @module tests/services/drivers/neighbours
 */

import { describe, expect, it } from 'vitest';
import { areaByEic } from '@/services/areas/resolve.js';
import { compareNeighbours, neighboursOn } from '@/services/drivers/neighbours.js';
import { roundPrice } from '@/services/rounding.js';
import { toTimeline } from '@/services/series/timeline.js';
import type { AreaRecord } from '@/services/types.js';
import { eicOf, publishedSeries } from '../../fixtures/published/read-published.js';
import { type SeriesSpec, sec, seriesOf, timelineOf } from '../series/series-of.js';

const zone = (code: string) => areaByEic(eicOf(code)) as AreaRecord;
const day = (from: string, to: string) => ({ from: sec(from), to: sec(to) });

describe('neighboursOn', () => {
  const codes = (code: string, from: string, to: string) => {
    const { priced, unpriced } = neighboursOn(zone(code), day(from, to));
    return [priced, unpriced].map((areas) => areas.map((area) => area.code));
  };

  it('lists the zones that border on DE-LU, all with prices in 2026', () => {
    expect(codes('DE_LU', '2026-07-06T22:00Z', '2026-07-07T22:00Z')).toEqual([
      ['AT', 'BE', 'CH', 'CZ', 'DK1', 'DK2', 'FR', 'NL', 'NO2', 'PL', 'SE4'],
      [],
    ]);
  });

  it('sets apart a neighbour that publishes no prices at the time', () => {
    const [priced, unpriced] = codes('BE', '2026-07-06T22:00Z', '2026-07-07T22:00Z');
    expect(priced).toEqual(['DE_LU', 'FR', 'NL']);
    expect(unpriced).toEqual(['GB']);
    expect(codes('BE', '2020-07-06T22:00Z', '2020-07-07T22:00Z')).toEqual([['FR', 'GB', 'NL'], []]);
  });

  it('leaves out a border that had not opened yet, up to the day before', () => {
    // The first cables from Germany to Belgium and to Norway carried power in November 2020.
    const [before] = codes('BE', '2020-11-01T23:00Z', '2020-11-02T23:00Z');
    const [first] = codes('BE', '2020-11-02T23:00Z', '2020-11-03T23:00Z');
    expect([before?.includes('DE_LU'), first?.includes('DE_LU')]).toEqual([false, true]);
    const [german] = codes('DE_LU', '2020-07-06T22:00Z', '2020-07-07T22:00Z');
    expect(german).toEqual(['AT', 'CH', 'CZ', 'DK1', 'DK2', 'FR', 'NL', 'PL', 'SE4']);
  });

  it('leaves out zones that have ended, and sets apart one that has no prices at all', () => {
    const summer = ['2026-07-06T22:00Z', '2026-07-07T22:00Z'] as const;
    expect(codes('FR', ...summer)).toEqual([['BE', 'CH', 'DE_LU', 'ES', 'IT-NORTH'], ['GB']]);
    expect(codes('HR', ...summer)).toEqual([['HU', 'RS', 'SI'], ['BA']]);
  });

  it('takes the German zone of the day', () => {
    const [before] = codes('FR', '2018-09-29T22:00Z', '2018-09-30T22:00Z');
    const [after] = codes('FR', '2018-09-30T22:00Z', '2018-10-01T22:00Z');
    expect([before?.includes('DE_AT_LU'), before?.includes('DE_LU')]).toEqual([true, false]);
    expect([after?.includes('DE_AT_LU'), after?.includes('DE_LU')]).toEqual([false, true]);
  });
});

describe('the neighbours of DE-LU on 7 July 2026 (T3)', () => {
  const span = day('2026-07-06T22:00Z', '2026-07-07T22:00Z');
  const stored = publishedSeries('prices-2026-07');
  const own = toTimeline(
    stored.filter(({ area }) => area === eicOf('DE_LU')),
    span,
  );
  // 11:45 to 17:00 in Brussels, its 21 quarter-hours below 0.
  const first = own.start.indexOf(sec('2026-07-07T09:45Z'));
  const negative = {
    minutes: own.minutes.slice(first, first + 21),
    start: own.start.slice(first, first + 21),
    value: own.value.slice(first, first + 21),
  };
  const compared = compareNeighbours(
    { currency: 'EUR', negative, price: own },
    neighboursOn(zone('DE_LU'), span).priced,
    stored,
    span,
  );
  const byCode = new Map(compared.map((each) => [each.area.code, each]));

  it.each([
    ['FR', 11, 0, 72.55, 5],
    ['NL', 10, 1.68, 87.2, 0],
    ['BE', 8, 9.09, 93.66, 0],
    ['DK1', 6, 1.24, 64.34, 0],
    ['AT', 0, 37.74, 100.36, 1],
    ['CH', 0, 36.16, 92.07, 0],
    ['PL', 0, 108.25, 114.22, 0],
  ])(
    '%s has %i negative intervals and a mean of %d while DE-LU was negative',
    (code, count, inNegative, mean, same) => {
      const found = byCode.get(code);
      expect(found?.negativeIntervals).toBe(count);
      expect(found?.meanInNegative).toBe(inNegative);
      expect(Object.is(found?.meanInNegative, -0)).toBe(false);
      expect(roundPrice(found?.mean ?? 0)).toBe(mean);
      expect(found?.intervalsAtSamePrice).toBe(same);
    },
  );

  it('come by intervals at the same price, then the cheapest first', () => {
    expect(compared.map(({ area }) => area.code)).toEqual([
      ...['FR', 'AT'],
      ...['DK1', 'DK2', 'NO2', 'SE4', 'NL', 'CH', 'CZ', 'BE', 'PL'],
    ]);
  });
});

describe('compareNeighbours', () => {
  const HOUR = '2026-07-07T10:00Z';
  const window = day(HOUR, '2026-07-07T12:00Z');
  const price = timelineOf(HOUR, 15, [10, 10, 10.004, 10.01, 20, 20, 20, -5]);
  const compare = (specs: (Omit<SeriesSpec, 'start'> & { area: string })[], over = {}) =>
    compareNeighbours(
      { currency: 'EUR', negative: undefined, price, ...over },
      [...new Set(specs.map(({ area }) => area))].map(zone),
      specs.map((spec) =>
        seriesOf({ currency: 'EUR', ...spec, area: eicOf(spec.area), start: HOUR }),
      ),
      window,
    );

  it('compares to the cent on its own intervals, also with a coarser neighbour', () => {
    const [hourly] = compare([{ area: 'CH', minutes: 60, values: [10, 20] }]);
    // Three quarters at 10.00 and three at 20.00. 10.01 and -5 differ.
    expect(hourly).toMatchObject({ intervalsAtSamePrice: 6, minutes: 60, unreported: 0 });
  });

  it('weights the mean by time where a neighbour changes its interval length', () => {
    const [found] = compare([
      { area: 'CH', minutes: 60, values: [100] },
      { area: 'CH', minutes: 15, values: [null, null, null, null, 0, 0, 0, 40] },
    ]);
    expect(found?.mean).toBe(55);
  });

  it('counts blank intervals as unreported, not as equal or cheap', () => {
    const [found] = compare([{ area: 'CH', minutes: 60, values: [null, 20] }]);
    expect(found).toMatchObject({ intervalsAtSamePrice: 3, mean: 20, unreported: 1 });
  });

  it('has no mean for negative intervals when the neighbour lacks a price in one', () => {
    const negative = timelineOf('2026-07-07T10:45Z', 15, [-1, -1]);
    const means = (values: (number | null)[]) =>
      compare([{ area: 'CH', minutes: 60, values }], { negative })[0]?.meanInNegative;
    expect(means([30, 50])).toBe(40);
    expect(means([null, 50])).toBeUndefined();
  });

  it('puts neighbours in another currency last, without comparing prices', () => {
    const found = compare([
      { area: 'PL', currency: 'PLN', minutes: 60, values: [10, 20] },
      { area: 'CZ', minutes: 60, values: [90, 90] },
      { area: 'AT', minutes: 60, values: [80, 80] },
    ]);
    expect(
      found.map(({ area, intervalsAtSamePrice }) => [area.code, intervalsAtSamePrice]),
    ).toEqual([
      ['AT', 0],
      ['CZ', 0],
      ['PL', undefined],
    ]);
  });

  it('uses the newest currency of a neighbour that changed it that day', () => {
    const [found] = compare([
      { area: 'HR', currency: 'HRK', minutes: 60, values: [700] },
      { area: 'HR', currency: 'EUR', minutes: 60, values: [null, 93] },
    ]);
    expect(found).toMatchObject({ currency: 'EUR', mean: 93, unreported: 1 });
  });

  it('leaves out a neighbour without a price, and compares nothing without a price of its own', () => {
    expect(compare([{ area: 'CH', minutes: 60, values: [null, null] }])).toEqual([]);
    const found = compare(
      [
        { area: 'PL', currency: 'PLN', minutes: 60, values: [1, 1] },
        { area: 'CH', minutes: 60, values: [10, 20] },
      ],
      { price: undefined },
    );
    expect(found.map(({ area, mean }) => [area.code, mean])).toEqual([
      ['CH', 15],
      ['PL', 1],
    ]);
    expect(found[0]?.intervalsAtSamePrice).toBeUndefined();
  });
});
