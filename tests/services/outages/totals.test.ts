/**
 * @fileoverview Unavailable capacity and energy, each unit counted once (R17), with the published case T17.
 * @module tests/services/outages/totals
 */

import { describe, expect, it } from 'vitest';
import { textFilter } from '@/services/outages/text-filter.js';
import {
  energyOf,
  generationLoss,
  outageTotals,
  registeredMw,
  segmentsIn,
} from '@/services/outages/totals.js';
import type { Segment, StoredNotice, UnitRecord } from '@/services/types.js';
import { createUnitIndex } from '@/services/units/registry.js';
import { publishedNotices, publishedUnits } from '../../fixtures/published/read-published.js';
import { sec } from '../series/series-of.js';
import { noticeOf, unitOf } from './notice-of.js';

const MIDNIGHT = sec('2026-07-07T00:00Z');
const h = (hour: number) => MIDNIGHT + hour * 3600;
const DAY = { from: h(0), to: h(24) };
/** Segments given as `[from hour, to hour, MW left]`. */
const left = (...parts: [number, number, number | null][]): Segment[] =>
  parts.map(([from, to, mw]) => [h(from), h(to), mw]);
const notice = (
  instance: string,
  parts: [number, number, number | null][],
  own: Partial<StoredNotice> = {},
) => noticeOf({ instance, segments: left(...parts), ...own });

const UNIT_A = unitOf({ unitCode: 'UNIT-A', unitMw: 500, unitName: 'Unit A' });
const UNIT_B = unitOf({ unitCode: 'UNIT-B', unitMw: 300, unitName: 'Unit B' });
const totals = (
  notices: StoredNotice[],
  window: Parameters<typeof outageTotals>[2] = DAY,
  units: UnitRecord[] = [UNIT_A, UNIT_B],
) => outageTotals(notices, createUnitIndex(units), window);

describe('segmentsIn', () => {
  const own = notice('a', [
    [2, 6, 100],
    [6, 10, null],
    [10, 12, 0],
  ]);

  it('cuts segments at the window and leaves out those outside', () => {
    expect(segmentsIn(own, { from: h(4), to: h(8) })).toEqual(left([4, 6, 100], [6, 8, null]));
    expect(segmentsIn(own, { from: h(12), to: h(20) })).toEqual([]);
    expect(segmentsIn(own, { from: h(0), to: h(2) })).toEqual([]);
  });

  it('takes a window without length for the moment itself (R14)', () => {
    const at = (hour: number) =>
      segmentsIn(own, { from: h(hour), to: h(hour) }).map(([, , mw]) => mw);
    expect([at(2), at(6), at(10), at(12), at(1)]).toEqual([[100], [null], [0], [], []]);
  });
});

describe('notice energy', () => {
  const registry = createUnitIndex([UNIT_A]);
  it('adds MW times hours over the segments inside the window', () => {
    const own = notice('a', [
      [0, 4, 200],
      [4, 10, 450],
    ]);
    // 300 MW for 3 hours and 50 MW for 2.
    const steps = segmentsIn(own, { from: h(1), to: h(6) });
    expect(energyOf(generationLoss(registry, 'UNIT-A', steps).lost)).toBe(1000);
  });

  it('is never below 0, and counts nothing where no capacity is given', () => {
    const own = notice('a', [
      [0, 4, 600],
      [4, 6, null],
      [6, 7, 499.5],
    ]);
    expect(energyOf(generationLoss(registry, 'UNIT-A', segmentsIn(own, DAY)).lost)).toBe(0.5);
  });
});

describe('outageTotals', () => {
  it('cuts overlaps at registry boundaries and uses the earliest peak loss', () => {
    const registry = [
      { ...UNIT_A, validTo: h(4) },
      { ...UNIT_A, validFrom: h(4), validTo: h(8), unitMw: 700 },
      { ...UNIT_A, validFrom: h(8), unitMw: 650 },
    ];
    const outages = [
      notice('a', [[2, 10, 300]]),
      notice('b', [
        [6, 8, 200],
        [8, 10, 150],
      ]),
    ];
    // Two hours each at losses of 200, 400, 500 and 500 MW.
    for (const from of [h(0), h(2)]) {
      const { byDay, byFuel, units } = totals(outages, { from, to: h(10) }, registry);
      const expected = { installed_mw: 700, unavailable_mw: 500, unavailable_mwh: 3200 };
      expect(units).toMatchObject([expected]);
      expect(byFuel).toMatchObject([{ ...expected, units_at_zero: 0 }]);
      expect(byDay).toEqual([{ date: '2026-07-07', unavailable_mwh: 3200 }]);
    }
  });

  it('does not carry an expired registration into a later notice', () => {
    const result = totals([notice('a', [[4, 6, 0]])], DAY, [{ ...UNIT_A, validTo: h(4) }]);
    expect(result.units[0]).not.toHaveProperty('unavailable_mw');
    expect(result.byFuel[0]?.units_without_installed).toBe(1);
  });

  it('counts overlapping notices on one unit once, at the lowest capacity of each moment', () => {
    const { byFuel, units } = totals([
      notice('first', [[0, 4, 200]], { published: 1 }),
      notice('second', [[2, 6, 100]], { published: 2 }),
    ]);
    // 300 MW until 02:00, then 400 MW until 06:00. One by one they would add up to 2,800.
    expect(units).toEqual([
      {
        area: 'FR',
        code: 'UNIT-A',
        expected_end: '2026-07-07T08:00:00+02:00',
        fuel: 'gas',
        installed_mw: 500,
        notices: 2,
        unavailable_mw: 400,
        unavailable_mwh: 2200,
        unit: 'Unit A',
      },
    ]);
    expect(byFuel).toEqual([
      {
        fuel: 'gas',
        installed_mw: 500,
        unavailable_mw: 400,
        unavailable_mwh: 2200,
        units: 1,
        units_at_zero: 0,
        units_without_installed: 0,
      },
    ]);
  });

  it('adds up units by fuel, with the greatest loss first', () => {
    const { byFuel, units } = totals(
      [
        notice('a', [[0, 2, 0]]),
        notice('b', [[0, 24, 100]], { assetCodes: 'UNIT-B', assetNames: 'Unit B' }),
        notice('c', [[0, 24, 0]], { assetCodes: 'UNIT-C', assetNames: 'Unit C', fuel: 'nuclear' }),
      ],
      DAY,
      [UNIT_A, UNIT_B, unitOf({ unitCode: 'UNIT-C', unitMw: 1000 })],
    );
    expect(
      byFuel.map((each) => [
        each.fuel,
        each.units,
        each.units_at_zero,
        each.unavailable_mw,
        each.unavailable_mwh,
      ]),
    ).toEqual([
      ['nuclear', 1, 1, 1000, 24_000],
      ['gas', 2, 1, 700, 5800],
    ]);
    expect(units.map(({ code }) => code)).toEqual(['UNIT-C', 'UNIT-B', 'UNIT-A']);
  });

  it('gives a moment MW but no energy, and sorts by MW', () => {
    const { byFuel, units } = totals(
      [
        notice('b', [[0, 24, 0]], { assetCodes: 'UNIT-B' }),
        notice('a', [[0, 3, 100]]),
        notice('ended', [[0, 2, 0]]),
      ],
      { from: h(2), to: h(2) },
    );
    expect(units.map(({ code, unavailable_mw }) => [code, unavailable_mw])).toEqual([
      ['UNIT-A', 400],
      ['UNIT-B', 300],
    ]);
    expect(units[0]).not.toHaveProperty('unavailable_mwh');
    expect(byFuel[0]).toMatchObject({ unavailable_mw: 700, units: 2, units_at_zero: 1 });
    expect(byFuel[0]).not.toHaveProperty('unavailable_mwh');
  });

  it('sorts units with equal losses by code', () => {
    const equal = [
      unitOf({ unitCode: 'UNIT-2', unitMw: 9 }),
      unitOf({ unitCode: 'UNIT-1', unitMw: 9 }),
    ];
    const own = equal.map(({ unitCode }) =>
      notice(unitCode, [[0, 1, 0]], { assetCodes: unitCode }),
    );
    expect(totals(own, DAY, equal).units.map(({ code }) => code)).toEqual(['UNIT-1', 'UNIT-2']);
  });

  it('counts only current and active notices that name an asset', () => {
    const { byFuel, units } = totals([
      notice('replaced', [[0, 4, 0]], { current: false }),
      notice('cancelled', [[0, 4, 0]], { status: 'Cancelled' }),
      notice('withdrawn', [[0, 4, 0]], { status: 'Withdrawn' }),
      notice('nameless', [[0, 4, 0]], { assetCodes: null }),
      notice('elsewhen', [[30, 34, 0]]),
    ]);
    expect([byFuel, units]).toEqual([[], []]);
  });

  it('counts a unit the registry does not know, without MW', () => {
    const { byFuel, units } = totals([
      notice('x', [[0, 4, 0]], { assetCodes: 'UNIT-X', assetNames: null, fuel: null }),
      notice('a', [[0, 1, 0]]),
    ]);
    expect(units[1]).toEqual({
      area: 'FR',
      code: 'UNIT-X',
      expected_end: '2026-07-07T06:00:00+02:00',
      fuel: 'unknown',
      notices: 1,
      unit: 'UNIT-X',
    });
    expect(byFuel[1]).toEqual({
      fuel: 'unknown',
      installed_mw: 0,
      unavailable_mw: 0,
      units: 1,
      units_at_zero: 1,
      units_without_installed: 1,
    });
  });

  it('gives no loss for a unit whose notices leave the capacity blank', () => {
    const { byFuel, units } = totals([
      notice('a', [[0, 24, null]], { assetCodes: 'UNIT-A' }),
      notice(
        'b',
        [
          [0, 12, null],
          [12, 24, 100],
        ],
        { assetCodes: 'UNIT-B' },
      ),
    ]);
    expect(units).toMatchObject([
      { code: 'UNIT-B', unavailable_mw: 200, unavailable_mwh: 2400 },
      { code: 'UNIT-A', installed_mw: 500 },
    ]);
    expect(units[1]).not.toHaveProperty('unavailable_mw');
    expect(units[1]).not.toHaveProperty('unavailable_mwh');
    // Counted, but with neither its loss nor its size in the sums.
    expect(byFuel).toMatchObject([
      { units: 2, installed_mw: 300, unavailable_mw: 200, units_without_installed: 1 },
    ]);
  });

  it('names a unit by its newest notice and ends it with the last one', () => {
    const [unit] = totals([
      notice('old', [[0, 9, 100]], { assetNames: 'Former name', published: 1 }),
      notice('new', [[0, 4, 100]], { assetNames: 'Name today', published: 2 }),
    ]).units;
    expect(unit).toMatchObject({ expected_end: '2026-07-07T11:00:00+02:00', unit: 'Name today' });
  });

  it('writes the expected end in the clock of the area', () => {
    const [unit] = totals([notice('a', [[0, 9, 0]], { area: '10YFI-1--------U' })]).units;
    expect(unit?.expected_end).toBe('2026-07-07T12:00:00+03:00');
  });

  it('uses the window of each notice when areas have windows of their own', () => {
    const { units } = totals(
      [
        notice('a', [[0, 24, 0]]),
        notice('b', [[0, 24, 0]], { area: '10YFI-1--------U', assetCodes: 'UNIT-B' }),
      ],
      ({ area }) =>
        area === '10YFI-1--------U' ? { from: h(0), to: h(2) } : { from: h(0), to: h(1) },
    );
    expect(units.map(({ code, unavailable_mwh }) => [code, unavailable_mwh])).toEqual([
      ['UNIT-B', 600],
      ['UNIT-A', 500],
    ]);
  });

  it('gives the code of the area of the newest notice', () => {
    const { units } = totals([
      notice('old', [[0, 9, 0]], { published: 1 }),
      notice('new', [[0, 9, 0]], { area: '10YDE-ENBW-----N', published: 2 }),
      notice('b', [[0, 1, 0]], { area: '10Y-NOT-LISTED-X', assetCodes: 'UNIT-B' }),
    ]);
    expect(units.map(({ area }) => area)).toEqual(['DE_TransnetBW', '10Y-NOT-LISTED-X']);
  });

  describe('day by day', () => {
    const at = (time: string) => sec(`${time}Z`);
    const out = (from: string, to: string, mw: number, own: Partial<StoredNotice> = {}) =>
      noticeOf({ instance: from, segments: [[at(from), at(to), mw]], ...own });
    const daysOf = (...args: Parameters<typeof totals>) =>
      totals(...args).byDay.map(({ date, unavailable_mwh }) => [date, unavailable_mwh]);

    it('counts notices that overlap across midnight once, on a day of 25 hours too', () => {
      const own = [
        // From noon on the 24th to 06:00 on the 25th in Paris, 300 MW.
        out('2026-10-24T10:00', '2026-10-25T05:00', 200, { published: 1 }),
        // From 22:00 on the 24th to midnight at the end of the 26th, 400 MW.
        out('2026-10-24T20:00', '2026-10-26T23:00', 100, { published: 2 }),
      ];
      const window = { from: at('2026-10-23T22:00'), to: at('2026-10-26T23:00') };
      expect(daysOf(own, window)).toEqual([
        // 10 hours of 300 MW and 2 of 400. One by one the notices would come to 4,400.
        ['2026-10-24', 3800],
        ['2026-10-25', 10_000],
        ['2026-10-26', 9600],
      ]);
      expect(totals(own, window).byFuel).toMatchObject([{ unavailable_mwh: 23_400 }]);
    });

    it('gives a day of 23 hours no more than those', () => {
      const own = [out('2026-03-01T00:00', '2026-04-10T00:00', 0)];
      const window = { from: at('2026-03-27T23:00'), to: at('2026-03-30T22:00') };
      expect(daysOf(own, window)).toEqual([
        ['2026-03-28', 12_000],
        ['2026-03-29', 11_500],
        ['2026-03-30', 12_000],
      ]);
    });

    it('has every day of the window in order, with 0 where nothing was lost', () => {
      const own = [
        out('2026-07-09T06:00', '2026-07-09T08:00', 0),
        // Until midnight in Paris, so nothing of it is on the 7th.
        out('2026-07-06T20:00', '2026-07-06T22:00', 200, { assetCodes: 'UNIT-B' }),
        // As much is left as the unit has.
        out('2026-07-07T10:00', '2026-07-07T12:00', 300, { assetCodes: 'UNIT-B' }),
      ];
      const window = { from: at('2026-07-05T22:00'), to: at('2026-07-10T22:00') };
      expect(daysOf(own, window)).toEqual([
        ['2026-07-06', 200],
        ['2026-07-07', 0],
        ['2026-07-08', 0],
        ['2026-07-09', 1000],
        ['2026-07-10', 0],
      ]);
    });

    it('has the part of a day that a window begins or ends in', () => {
      const own = [out('2026-07-01T00:00', '2026-07-31T00:00', 0)];
      const window = { from: at('2026-07-06T20:00'), to: at('2026-07-07T23:30') };
      expect(daysOf(own, window)).toEqual([
        ['2026-07-06', 1000],
        ['2026-07-07', 12_000],
        ['2026-07-08', 750],
      ]);
    });

    it('puts a loss on the date it has in the clock of its own area', () => {
      const FI = '10YFI-1--------U';
      const during = ['2026-07-07T21:30', '2026-07-07T22:30', 0] as const;
      const own = [out(...during), out(...during, { area: FI, assetCodes: 'UNIT-B' })];
      // The 7th and 8th, which begin an hour earlier in Finland.
      const windowOf = ({ area }: StoredNotice) =>
        area === FI
          ? { from: at('2026-07-06T21:00'), to: at('2026-07-08T21:00') }
          : { from: at('2026-07-06T22:00'), to: at('2026-07-08T22:00') };
      // Half an hour before and half an hour after midnight in Paris. In Helsinki it is past midnight already.
      const days = [
        ['2026-07-07', 250],
        ['2026-07-08', 550],
      ];
      expect(daysOf(own, windowOf)).toEqual(days);
      // One window for both, which begins on the 8th in Finland, the first to be read, and on the 7th in France.
      const shared = { from: at('2026-07-07T21:30'), to: at('2026-07-08T10:00') };
      expect(daysOf(own.toReversed(), shared)).toEqual(days);
    });

    it('is empty for a moment, and where no loss is known', () => {
      const own = [notice('a', [[0, 24, 0]])];
      expect(daysOf(own)).toHaveLength(2);
      expect(daysOf(own, { from: h(2), to: h(2) })).toEqual([]);
      expect(daysOf([notice('a', [[0, 24, null]])])).toEqual([]);
      expect(daysOf([notice('x', [[0, 24, 0]], { assetCodes: 'UNIT-X' })])).toEqual([]);
    });
  });

  describe('with a notice on the whole plant', () => {
    const PLANT = { plantCode: 'PLANT', plantMw: 800, plantName: 'Plant' };
    const registry = [
      { ...UNIT_A, ...PLANT },
      { ...UNIT_B, ...PLANT },
    ];
    const onPlant = (parts: [number, number, number][]) =>
      notice('plant', parts, { assetCodes: 'PLANT', assetNames: 'Plant' });
    const onB = (parts: [number, number, number][]) =>
      notice('b', parts, { assetCodes: 'UNIT-B', assetNames: 'Unit B' });

    it('counts the larger of the plant and the sum of its units at each moment', () => {
      const { byDay, byFuel, units } = totals(
        [onPlant([[0, 4, 500]]), notice('a', [[2, 6, 0]]), onB([[5, 8, 200]])],
        DAY,
        registry,
      );
      // 300 MW until 02:00, 500 until 05:00, 600 until 06:00, 100 until 08:00.
      expect(units).toEqual([
        expect.objectContaining({
          code: 'PLANT',
          expected_end: '2026-07-07T10:00:00+02:00',
          installed_mw: 800,
          notices: 3,
          unavailable_mw: 600,
          unavailable_mwh: 2900,
        }),
      ]);
      expect(byFuel[0]).toMatchObject({ installed_mw: 800, units: 1, units_at_zero: 0 });
      // The window is a day in UTC and ends two hours into the 8th in Paris.
      expect(byDay).toEqual([
        { date: '2026-07-07', unavailable_mwh: 2900 },
        { date: '2026-07-08', unavailable_mwh: 0 },
      ]);
    });

    it('is at zero when its units together lose all of it', () => {
      const { byFuel } = totals(
        [onPlant([[0, 4, 500]]), notice('a', [[2, 6, 0]]), onB([[5, 8, 0]])],
        DAY,
        registry,
      );
      expect(byFuel[0]).toMatchObject({ unavailable_mw: 800, units: 1, units_at_zero: 1 });
    });

    it('checks zero against the plant capacity in each step, even away from peak loss', () => {
      const changing = registry.flatMap((unit) => [
        { ...unit, validTo: h(4) },
        { ...unit, validFrom: h(4), plantMw: 500 },
      ]);
      const { byFuel } = totals([onPlant([[0, 4, 200]]), notice('a', [[4, 6, 0]])], DAY, changing);
      expect(byFuel[0]).toMatchObject({
        installed_mw: 800,
        unavailable_mw: 600,
        unavailable_mwh: 3400,
        units_at_zero: 1,
      });
    });

    it('leaves units on their own where the plant has no notice or no known capacity', () => {
      expect(
        totals([notice('a', [[0, 1, 0]]), onB([[0, 1, 0]])], DAY, registry).units,
      ).toHaveLength(2);
      const unknown = registry.map((unit) => ({ ...unit, plantMw: null }));
      const { byFuel } = totals([onPlant([[0, 1, 0]]), notice('a', [[0, 1, 0]])], DAY, unknown);
      expect(byFuel[0]).toMatchObject({ installed_mw: 500, units: 2, units_without_installed: 1 });
    });
  });
});

describe('registeredMw', () => {
  const at = (date: string) => ({ from: sec(date), to: sec(date) + 86_400 });
  const record = (
    unitMw: number | null,
    from: string,
    to: string | null,
    own: Partial<UnitRecord> = {},
  ) =>
    unitOf({
      unitCode: 'U',
      unitMw,
      validFrom: sec(from),
      validTo: to === null ? null : sec(to),
      ...own,
    });

  it('is the capacity in force at the start of the window, or the first one after it', () => {
    const units = createUnitIndex([
      record(1620, '2024-05-21T00:00Z', '2026-09-22T00:00Z'),
      record(1600, '2026-09-22T00:00Z', null),
      record(1675, '2024-01-10T00:00Z', '2024-05-21T00:00Z'),
    ]);
    const mw = (date: string) => registeredMw(units, 'U', at(date));
    expect(mw('2020-01-01T00:00Z')).toBe(1675);
    expect(mw('2024-05-20T23:59Z')).toBe(1675);
    expect(mw('2024-05-21T00:00Z')).toBe(1620);
    expect(mw('2026-09-21T00:00Z')).toBe(1620);
    expect(mw('2026-09-22T00:00Z')).toBe(1600);
    expect(registeredMw(units, 'V', at('2026-01-01T00:00Z'))).toBeUndefined();
  });

  it('skips a capacity registered in kW for the next record of the unit', () => {
    const wrong = { unitCode: '26WIMPOSSIBLE--1' };
    const units = createUnitIndex([
      record(288_000, '2020-01-01T00:00Z', '2026-09-01T00:00Z', wrong),
      record(288, '2026-09-01T00:00Z', null, wrong),
    ]);
    expect(registeredMw(units, wrong.unitCode, at('2026-07-01T00:00Z'))).toBe(288);
    const alone = createUnitIndex([record(288_000, '2020-01-01T00:00Z', null, wrong)]);
    expect(registeredMw(alone, wrong.unitCode, at('2026-07-01T00:00Z'))).toBeUndefined();
  });

  it('is the capacity of a plant for the code of a plant', () => {
    const units = createUnitIndex([
      record(500, '2020-01-01T00:00Z', null, { plantCode: 'P', plantMw: 800 }),
    ]);
    expect(registeredMw(units, 'P', at('2026-07-01T00:00Z'))).toBe(800);
    expect(registeredMw(units, 'U', at('2026-07-01T00:00Z'))).toBe(500);
  });

  it('is what the units of a plant say until the plant is registered without units', () => {
    const units = createUnitIndex([
      record(500, '2020-01-01T00:00Z', '2026-09-01T00:00Z', { plantCode: 'P', plantMw: 800 }),
      record(700, '2026-09-01T00:00Z', null, { plantCode: 'P', plantMw: 700, unitCode: 'P' }),
    ]);
    expect(registeredMw(units, 'P', at('2026-07-01T00:00Z'))).toBe(800);
    expect(registeredMw(units, 'P', at('2026-10-01T00:00Z'))).toBe(700);
  });
});

describe('French nuclear outages in July 2026 (T17)', () => {
  const notices = publishedNotices('outages-french-nuclear-2026-07');
  const units = createUnitIndex(publishedUnits());

  it('has 21 units out on 7 July at 10:00Z, 12 of them at zero', () => {
    const now = sec('2026-07-07T10:00Z');
    const { byFuel, units: losses } = outageTotals(notices, units, { from: now, to: now });
    expect(losses).toHaveLength(21);
    expect(byFuel).toEqual([
      expect.objectContaining({
        fuel: 'nuclear',
        unavailable_mw: 15_550,
        units: 21,
        units_at_zero: 12,
        units_without_installed: 0,
      }),
    ]);
  });

  it('counts overlapping environmental notices once over the month', () => {
    const july = { from: sec('2026-07-01T00:00Z'), to: sec('2026-08-01T00:00Z') };
    const own = notices.filter(textFilter('environ'));
    const { byDay, byFuel, units: losses } = outageTotals(own, units, july);
    expect(byFuel[0]?.unavailable_mwh).toBe(2_790_112.6);
    // July in UTC reaches two hours into the first of August in Paris.
    expect(byDay).toHaveLength(32);
    const inAll = byDay.reduce((sum, { unavailable_mwh }) => sum + unavailable_mwh, 0);
    expect(inAll).toBeCloseTo(2_790_112.6, 0);
    expect(losses).toHaveLength(13);
    expect(losses[0]).toMatchObject({ unavailable_mwh: 759_375, unit: 'CHOOZ 2' });
    const oneByOne = own.reduce(
      (sum, each) =>
        sum + energyOf(generationLoss(units, each.assetCodes ?? '', segmentsIn(each, july)).lost),
      0,
    );
    expect(oneByOne).toBeCloseTo(2_817_307.2, 1);
  });
});
