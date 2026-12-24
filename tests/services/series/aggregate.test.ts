/**
 * @fileoverview Coarser rows and other grids: means weighted by time, over published values only (R6, R8).
 * @module tests/services/series/aggregate
 */

import { describe, expect, it } from 'vitest';
import { aggregate, onGrid } from '@/services/series/aggregate.js';
import { toTimeline } from '@/services/series/timeline.js';
import type { Resolution } from '@/services/types.js';
import { listed, sec, seriesOf, timelineOf } from './series-of.js';

const BRUSSELS = 'Europe/Brussels';
const iso = (at: number | undefined) => new Date((at ?? 0) * 1000).toISOString().slice(5, 16);

/** An hourly series over a window, each value the number of the hour. */
function hoursOf(from: string, to: string) {
  const hours = (sec(to) - sec(from)) / 3600;
  const values = Array.from({ length: hours }, (_, i) => i);
  return toTimeline([seriesOf({ minutes: 60, start: from, values })], {
    from: sec(from),
    to: sec(to),
  });
}

describe('aggregate', () => {
  it('weights a mean by the length of each interval', () => {
    const t = timelineOf('2026-07-07T10:00Z', [30, 15, 15], [10, 40, 100]);
    expect(listed(aggregate(t, 'hour', BRUSSELS).mean)).toEqual([40]);
  });

  it('leaves blank intervals out of the mean, the lowest and the highest, and counts them', () => {
    const t = timelineOf('2026-07-07T10:00Z', 15, [
      ...[-8, null, 4, null],
      ...[null, null, null, null],
      ...[0, 0, 0, 6],
    ]);
    const { absent, max, mean, min, negative } = aggregate(t, 'hour', BRUSSELS);
    expect(listed(mean)).toEqual([-2, null, 1.5]);
    expect(listed(min)).toEqual([-8, null, 0]);
    expect(listed(max)).toEqual([4, null, 6]);
    expect([...negative]).toEqual([1, 0, 0]);
    expect([...absent]).toEqual([2, 4, 0]);
  });

  it('returns a value that does not change exactly as published', () => {
    for (const value of [167.37, 0.022, 0.029, -1308.175]) {
      const t = timelineOf('2026-07-07T00:00Z', 15, new Array(96).fill(value));
      expect(aggregate(t, 'day', 'UTC').mean[0]).toBe(value);
    }
  });

  it.each<[Resolution, string, string, [string, string][]]>([
    [
      'day',
      '2026-10-24T22:00Z',
      '2026-10-26T23:00Z',
      [
        ['10-24T22:00', '10-25T23:00'],
        ['10-25T23:00', '10-26T23:00'],
      ],
    ],
    [
      'week',
      '2026-07-10T22:00Z',
      '2026-07-14T22:00Z',
      [
        ['07-10T22:00', '07-12T22:00'],
        ['07-12T22:00', '07-14T22:00'],
      ],
    ],
    [
      'month',
      '2026-06-30T00:00Z',
      '2026-07-03T00:00Z',
      [
        ['06-30T00:00', '06-30T22:00'],
        ['06-30T22:00', '07-03T00:00'],
      ],
    ],
  ])(
    'starts a %s at local midnight and cuts the first and last at the window',
    (to, from, until, bounds) => {
      const { end, start } = aggregate(hoursOf(from, until), to, BRUSSELS);
      expect([...start].map((at, i) => [iso(at), iso(end[i])])).toEqual(bounds);
    },
  );

  it('averages 23 and 25 hours on the days of a clock change', () => {
    const meanOf = (from: string, to: string) =>
      aggregate(hoursOf(from, to), 'day', BRUSSELS).mean[0];
    // Hours 0 to 22 have a mean of 11, and hours 0 to 24 one of 12.
    expect(meanOf('2026-03-28T23:00Z', '2026-03-29T22:00Z')).toBeCloseTo(11, 10);
    expect(meanOf('2026-10-24T22:00Z', '2026-10-25T23:00Z')).toBeCloseTo(12, 10);
  });

  it('keeps both rows of the repeated hour', () => {
    const { mean, start } = aggregate(
      hoursOf('2026-10-24T23:00Z', '2026-10-25T03:00Z'),
      'hour',
      BRUSSELS,
    );
    expect([...start].map(iso)).toEqual([
      '10-24T23:00',
      '10-25T00:00',
      '10-25T01:00',
      '10-25T02:00',
    ]);
    expect([...mean]).toEqual([0, 1, 2, 3]);
  });

  it('has a row for every bucket, also when an interval is longer than one', () => {
    const t = timelineOf('2026-07-07T10:00Z', [120, 60], [8, 2]);
    const { mean } = aggregate(t, 'hour', BRUSSELS);
    expect(listed(mean)).toEqual([8, 8, 2]);
  });

  it('gives native rows as the intervals themselves', () => {
    const t = timelineOf('2026-07-07T10:00Z', [60, 15, 15], [5, null, -7]);
    const { absent, end, mean, negative, start } = aggregate(t, 'native', BRUSSELS);
    expect([...start]).toEqual([...t.start]);
    expect([...end].map(iso)).toEqual(['07-07T11:00', '07-07T11:15', '07-07T11:30']);
    expect(listed(mean)).toEqual([5, null, -7]);
    expect([...absent]).toEqual([0, 1, 0]);
    expect([...negative]).toEqual([0, 0, 1]);
  });

  it('gives no rows for an empty timeline', () => {
    expect(aggregate(timelineOf('2026-07-07T10:00Z', 60, []), 'day', BRUSSELS).start).toHaveLength(
      0,
    );
  });
});

describe('onGrid', () => {
  it('averages finer values into each interval of the grid, by time', () => {
    const t = timelineOf('2026-07-07T10:00Z', [15, 45, 60], [80, 0, 6]);
    const grid = timelineOf('2026-07-07T10:00Z', 60, [0, 0]);
    expect(listed(onGrid(t, grid))).toEqual([20, 6]);
  });

  it('repeats a coarser value in each finer interval', () => {
    const t = timelineOf('2026-07-07T10:00Z', 60, [80, 6]);
    const grid = timelineOf('2026-07-07T10:30Z', 15, [0, 0, 0, 0]);
    expect(listed(onGrid(t, grid))).toEqual([80, 80, 6, 6]);
  });

  it('has no value where the grid is covered only in part', () => {
    const t = timelineOf('2026-07-07T10:15Z', 15, [1, 2, 3, 4, null, 6, 7, 8, 9, 10, 11]);
    const grid = timelineOf('2026-07-07T10:00Z', 60, [0, 0, 0, 0]);
    // 10:00 lacks its first quarter, 11:00 its second, 12:00 is whole and 13:00 lies past the end.
    expect(listed(onGrid(t, grid))).toEqual([null, null, 9.5, null]);
  });

  it('takes no value from the hours between the cells of a grid', () => {
    const t = timelineOf('2026-07-07T10:00Z', 60, [1, 100, 3]);
    const grid = {
      minutes: Uint16Array.from([60, 60]),
      start: Float64Array.from([sec('2026-07-07T10:00Z'), sec('2026-07-07T12:00Z')]),
      value: new Float64Array(2),
    };
    expect(listed(onGrid(t, grid))).toEqual([1, 3]);
  });
});
