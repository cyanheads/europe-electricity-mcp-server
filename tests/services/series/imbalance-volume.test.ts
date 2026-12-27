/**
 * @fileoverview Where an area's imbalance volume is filed, and how it adds up (R13, R18).
 * @module tests/services/series/imbalance-volume
 */

import { describe, expect, it } from 'vitest';
import { resolveAreas } from '@/services/areas/resolve.js';
import {
  addUp,
  energyIn,
  filesVolumes,
  rankedVolumes,
  volumeSourceOf,
} from '@/services/series/imbalance-volume.js';
import type { AreaRecord } from '@/services/types.js';
import { listed, sec, seriesOf, timelineOf } from './series-of.js';

const area = (code: string): AreaRecord =>
  resolveAreas([code], { use: 'national' }).areas[0]?.record as AreaRecord;

describe('volumeSourceOf', () => {
  it.each([
    ['DE', 'DE', ['DE_50HzT', 'DE_Amprion', 'DE_TenneT_GER', 'DE_TransnetBW']],
    ['DE_LU', 'DE_LU', ['DE_50HzT', 'DE_Amprion', 'DE_TenneT_GER', 'DE_TransnetBW']],
    ['DE_Amprion', 'DE_Amprion', ['DE_Amprion']],
    ['IT-NORTH', 'IT', ['IT']],
    ['BE', 'BE', ['BE']],
    ['SE3', 'SE3', ['SE3']],
    ['DK1', 'DK1', ['DK1']],
    ['NO2NSL', 'NO2NSL', ['NO2NSL']],
  ])('finds the volume of %s for %s in %j', (code, holder, sources) => {
    const found = volumeSourceOf(area(code));
    expect(found.holder.code).toBe(holder);
    expect(found.sources.map((source) => source.code).toSorted()).toEqual(sources);
  });

  it('knows which areas file volumes', () => {
    expect(filesVolumes(area('IT'))).toBe(true);
    expect(filesVolumes(area('IT-NORTH'))).toBe(false);
  });
});

describe('addUp', () => {
  const quarters = (values: (number | null)[], start = '2026-07-07T10:00Z') =>
    seriesOf({ column: 'volume', minutes: 15, start, values });
  const valuesAt = (series: ReturnType<typeof addUp>, start: string, count: number) => {
    const day = Math.floor(sec(start) / 86_400);
    const slot = ((sec(start) % 86_400) / 900) | 0;
    return listed(series[0]?.days.get(day)?.slice(slot, slot + count) ?? []);
  };

  it('adds surpluses and deficits of several areas with their signs', () => {
    const sum = addUp([quarters([10, -5, 3]), quarters([-4, -6, 0.5]), quarters([1, 1, 1])], 3);
    expect(sum).toHaveLength(1);
    expect(valuesAt(sum, '2026-07-07T10:00Z', 3)).toEqual([7, -10, 4.5]);
  });

  it('has no sum where one of the areas has no value', () => {
    const sum = addUp([quarters([10, null, 3]), quarters([1, 2, 3])], 2);
    expect(valuesAt(sum, '2026-07-07T10:00Z', 3)).toEqual([11, null, 6]);
  });

  it('has no sum on a day that one of the areas lacks', () => {
    const both = quarters([1, 2], '2026-07-07T23:45Z');
    const sum = addUp([both, quarters([10], '2026-07-07T23:45Z')], 2);
    expect([...(sum[0]?.days.keys() ?? [])]).toEqual([sec('2026-07-07T00:00Z') / 86_400]);
    expect(valuesAt(sum, '2026-07-07T23:45Z', 1)).toEqual([11]);
  });

  it('adds up only series of the same interval length, and returns a single area as it is', () => {
    const hourly = seriesOf({ minutes: 60, start: '2026-07-07T10:00Z', values: [100] });
    expect(addUp([quarters([1]), hourly], 2).flatMap(({ days }) => [...days])).toEqual([]);
    const one = [quarters([1])];
    expect(addUp(one, 1)).toEqual(one);
  });
});

describe('rankedVolumes', () => {
  it('ignores finer status rows when the energy came from the coarser series', () => {
    const start = '2026-07-07T10:00Z';
    const t = timelineOf(start, [15, 15, 30], [4, 1, 4]);
    const ranked = rankedVolumes(
      t,
      [
        seriesOf({ start, minutes: 60, values: [4] }),
        seriesOf({ start, minutes: 15, values: [null, 1] }),
      ],
      [
        seriesOf({ start, minutes: 60, values: [1] }),
        seriesOf({ start, minutes: 15, values: [2, 0, 2] }),
      ],
      1,
    );
    expect(listed(ranked.ranks)).toEqual([0, 1, 0]);
  });
});

describe('energyIn', () => {
  const rows = (...times: [string, string][]) => ({
    end: Float64Array.from(times, ([, to]) => sec(to)),
    start: Float64Array.from(times, ([from]) => sec(from)),
  });

  it('adds up the energy of whole intervals and counts blank ones', () => {
    const t = {
      ...timelineOf('2026-07-07T10:00Z', 15, [1, 2, null, 4, null, null, null, null]),
      ranks: Float64Array.of(0, 1, 2, 0, 2, 2, 2, 2),
    };
    const energy = energyIn(
      t,
      rows(['2026-07-07T10:00Z', '2026-07-07T11:00Z'], ['2026-07-07T11:00Z', '2026-07-07T12:00Z']),
    );
    expect(listed(energy.mwh)).toEqual([7, null]);
    expect(listed(energy.ranks)).toEqual([1, null]);
    expect(energy.counts).toEqual({ final: 2, not_stated: 1, provisional: 0 });
    expect([...energy.absent]).toEqual([1, 4]);
    expect([...energy.isWhole]).toEqual([0, 0]);
  });

  it('takes the part of an interval that a row covers', () => {
    const t = {
      ...timelineOf('2026-07-07T10:00Z', 60, [60, -30]),
      ranks: Float64Array.of(0, 2),
    };
    const energy = energyIn(
      t,
      rows(['2026-07-07T10:15Z', '2026-07-07T10:30Z'], ['2026-07-07T10:30Z', '2026-07-07T11:20Z']),
    );
    expect(listed(energy.mwh)).toEqual([15, 20]);
    expect(listed(energy.ranks)).toEqual([0, 2]);
    expect(energy.counts).toEqual({ final: 1, not_stated: 0, provisional: 1 });
  });

  it('marks a row that is exactly one published interval', () => {
    const t = {
      ...timelineOf('2026-07-07T10:00Z', [15, 15, 60], [0.1, 0.2, 0.3]),
      ranks: Float64Array.of(0, 0, 0),
    };
    const energy = energyIn(
      t,
      rows(
        ['2026-07-07T10:00Z', '2026-07-07T10:15Z'],
        ['2026-07-07T10:15Z', '2026-07-07T11:30Z'],
        ['2026-07-07T10:30Z', '2026-07-07T11:30Z'],
      ),
    );
    expect([...energy.isWhole]).toEqual([1, 0, 1]);
    expect(energy.mwh[0]).toBe(0.1);
  });
});
