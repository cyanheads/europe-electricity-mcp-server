/**
 * @fileoverview The unit registry by code and date, with the published case T18.
 * @module tests/services/units/registry
 */

import { describe, expect, it } from 'vitest';
import { createUnitIndex, withoutWrongMw } from '@/services/units/registry.js';
import { publishedUnits } from '../../fixtures/published/read-published.js';
import { unitOf } from '../outages/notice-of.js';

const at = (date: string) => Date.parse(date) / 1000;

describe('Flamanville (T18)', () => {
  const units = createUnitIndex(publishedUnits());
  const FLAMANVILLE_3 = '17W100P100P03639';

  it('has the capacity registered at the time, not the later one', () => {
    const mw = (date: string) => units.byCode(FLAMANVILLE_3, at(date))?.unitMw;
    expect(mw('2026-07-01')).toBe(1620);
    expect(mw('2026-12-01')).toBe(1600);
    expect(mw('2024-03-01')).toBe(1675);
  });

  it('is three units, each with its newest record', () => {
    for (const name of ['Flamanville', 'FLAMANVILLE', ' flamanville ']) {
      const found = units.match(name);
      expect(found.kind).toBe('units');
      expect(
        'units' in found && found.units.map(({ unitMw, unitName }) => [unitName, unitMw]),
      ).toEqual([
        ['FLAMANVILLE 1', 1330],
        ['FLAMANVILLE 2', 1330],
        ['FLAMANVILLE 3', 1600],
      ]);
    }
  });

  it('is one unit when its number is given', () => {
    for (const name of [
      'Flamanville 3',
      'flamanville-3',
      FLAMANVILLE_3,
      FLAMANVILLE_3.toLowerCase(),
    ]) {
      expect(units.match(name)).toMatchObject({
        kind: 'units',
        units: [{ unitCode: FLAMANVILLE_3 }],
      });
    }
  });
});

describe('byCode', () => {
  const record = (unitMw: number, from: string, to: string | null, status = 'COMMISSIONED') =>
    unitOf({
      status,
      unitCode: 'U',
      unitMw,
      validFrom: at(from),
      validTo: to === null ? null : at(to),
    });
  const mwOf = (date: string, ...records: ReturnType<typeof record>[]) =>
    createUnitIndex(records).byCode('U', at(date))?.unitMw;

  it('takes the record in force, else the next one, and none once all have ended', () => {
    const records = [record(2, '2022-01-01', '2024-01-01'), record(1, '2020-01-01', '2021-01-01')];
    expect(mwOf('2020-06-01', ...records)).toBe(1);
    expect(mwOf('2021-01-01', ...records)).toBe(2);
    expect(mwOf('2019-01-01', ...records)).toBe(1);
    expect(mwOf('2024-01-01', ...records)).toBeUndefined();
  });

  it('takes the commissioned of two records in force, else the one that began last', () => {
    const old = record(1, '2020-01-01', null);
    const cancelled = record(2, '2023-01-01', null, 'CANCELLED');
    const later = record(3, '2022-01-01', null);
    for (const records of [
      [old, cancelled],
      [cancelled, old],
    ]) {
      expect(mwOf('2026-01-01', ...records)).toBe(1);
    }
    for (const records of [
      [old, later, cancelled],
      [cancelled, later, old],
    ]) {
      expect(mwOf('2026-01-01', ...records)).toBe(3);
    }
  });
});

describe('plantUnits', () => {
  const unit = (unitCode: string, plantCode: string, from: string, to: string | null) =>
    unitOf({ plantCode, unitCode, validFrom: at(from), validTo: to === null ? null : at(to) });
  const index = createUnitIndex([
    unit('NEXT', 'P', '2027-01-01', null),
    unit('NOW', 'P', '2020-01-01', null),
    unit('ENDED', 'P', '2010-01-01', '2020-01-01'),
    unit('MOVED', 'P', '2010-01-01', '2024-01-01'),
    unit('MOVED', 'Q', '2024-01-01', null),
  ]);

  it('lists the units of a plant at the time, those in force first', () => {
    const codes = (plant: string, date: string) =>
      index.plantUnits(plant, at(date)).map(({ unitCode }) => unitCode);
    expect(codes('P', '2026-01-01')).toEqual(['NOW', 'NEXT']);
    expect(codes('P', '2023-01-01')).toEqual(['NOW', 'MOVED', 'NEXT']);
    expect(codes('Q', '2026-01-01')).toEqual(['MOVED']);
    expect(codes('NOW', '2026-01-01')).toEqual([]);
  });
});

describe('inService', () => {
  it('gives the commissioned records that hold at some time of the span, oldest first', () => {
    const own = (unitMw: number, from: string, to: string | null, status = 'COMMISSIONED') =>
      unitOf({
        status,
        unitCode: 'U',
        unitMw,
        validFrom: at(from),
        validTo: to === null ? null : at(to),
      });
    const index = createUnitIndex([
      own(3, '2026-07-15', null),
      own(2, '2026-01-01', '2026-07-15'),
      own(1, '2020-01-01', '2026-01-01'),
      own(9, '2026-01-01', null, 'DECOMMISSIONED'),
    ]);
    const mw = (from: string, to: string) =>
      index.inService('U', { from: at(from), to: at(to) }).map(({ unitMw }) => unitMw);
    expect(mw('2026-07-01', '2026-08-01')).toEqual([2, 3]);
    expect(mw('2026-01-01', '2026-07-15')).toEqual([2]);
    expect(mw('2025-12-31', '2026-01-02')).toEqual([1, 2]);
    expect(mw('2026-07-15', '2026-07-16')).toEqual([3]);
  });
});

describe('a capacity in the wrong unit (R17)', () => {
  it.each([
    ['11WD7BERG1S--A-X', 7000, 7000.1],
    ['26WIMPOSSIBLE--1', 4000, 4000.1],
  ])('is unknown for %s above %d MW', (unitCode, highest, tooHigh) => {
    const own = (mw: number) => withoutWrongMw(unitOf({ plantMw: mw, unitCode, unitMw: highest }));
    expect(own(highest)).toMatchObject({ plantMw: highest, unitMw: highest });
    expect(own(tooHigh)).toMatchObject({ plantMw: null, unitMw: highest });
    expect(withoutWrongMw(unitOf({ plantMw: 200, unitCode, unitMw: tooHigh }))).toMatchObject({
      plantMw: 200,
      unitMw: null,
    });
  });

  it('is left out of lookups and still among the published records', () => {
    const published = [
      unitOf({ unitCode: '26WIMPOSSIBLE--1', unitMw: 288_000, unitName: 'UP_X_1' }),
    ];
    const index = createUnitIndex(published);
    expect(index.byCode('26WIMPOSSIBLE--1', at('2026-01-01'))?.unitMw).toBeNull();
    expect(index.match('up x 1')).toMatchObject({ units: [{ unitMw: null }] });
    expect(index.records).toEqual(published);
  });
});
