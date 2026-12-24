/**
 * @fileoverview Laying series out over a window: lengths, blanks, two resolutions at once, and the window's ends (R6 to R8).
 * @module tests/services/series/timeline
 */

import { describe, expect, it } from 'vitest';
import { toTimeline } from '@/services/series/timeline.js';
import type { StoredSeries } from '@/services/types.js';
import { listed, type SeriesSpec, sec, seriesOf } from './series-of.js';

/** Every interval as `[start, minutes, value]`. */
function layOut(series: readonly (SeriesSpec | StoredSeries)[], from: string, to: string) {
  const { minutes, start, value } = toTimeline(
    series.map((each) => ('days' in each ? each : seriesOf(each))),
    { from: sec(from), to: sec(to) },
  );
  return listed(value).map((published, i) => [
    new Date((start[i] as number) * 1000).toISOString().slice(5, 16),
    minutes[i],
    published,
  ]);
}

describe('toTimeline', () => {
  it('keeps each published interval, and leaves blanks blank', () => {
    const hourly = { minutes: 60, start: '2026-07-07T10:00Z', values: [5, null, 0, -3] };
    expect(layOut([hourly], '2026-07-07T10:00Z', '2026-07-07T15:00Z')).toEqual([
      ['07-07T10:00', 60, 5],
      ['07-07T11:00', 60, null],
      ['07-07T12:00', 60, 0],
      ['07-07T13:00', 60, -3],
      ['07-07T14:00', 60, null],
    ]);
  });

  it('lets the finest of two resolutions win and the coarser one fill the rest', () => {
    const hourly = { minutes: 60, start: '2026-07-07T10:00Z', values: [100, 200, 300] };
    const quarters = {
      minutes: 15,
      start: '2026-07-07T10:00Z',
      values: [11, null, 13, null, null, null, 23, 24],
    };
    const expected = [
      ['07-07T10:00', 15, 11],
      ['07-07T10:15', 15, 100],
      ['07-07T10:30', 15, 13],
      ['07-07T10:45', 15, 100],
      ['07-07T11:00', 30, 200],
      ['07-07T11:30', 15, 23],
      ['07-07T11:45', 15, 24],
      ['07-07T12:00', 60, 300],
    ];
    const window = ['2026-07-07T10:00Z', '2026-07-07T13:00Z'] as const;
    expect(layOut([hourly, quarters], ...window)).toEqual(expected);
    expect(layOut([quarters, hourly], ...window)).toEqual(expected);
  });

  it('stops a half-hour at the first value of either finer series', () => {
    const layers = [
      { minutes: 60, start: '2026-07-07T10:00Z', values: [1] },
      { minutes: 30, start: '2026-07-07T10:30Z', values: [2] },
      { minutes: 15, start: '2026-07-07T10:45Z', values: [3] },
    ];
    expect(layOut(layers, '2026-07-07T10:00Z', '2026-07-07T11:00Z')).toEqual([
      ['07-07T10:00', 30, 1],
      ['07-07T10:30', 15, 2],
      ['07-07T10:45', 15, 3],
    ]);
  });

  it('changes from hours to quarter-hours where the series does, at midnight in Brussels', () => {
    const before = { minutes: 60, start: '2025-09-30T20:00Z', values: [40, 41] };
    const after = { minutes: 15, start: '2025-09-30T22:00Z', values: [50, 51, 52, 53, 54] };
    expect(layOut([before, after], '2025-09-30T20:00Z', '2025-09-30T23:15Z')).toEqual([
      ['09-30T20:00', 60, 40],
      ['09-30T21:00', 60, 41],
      ['09-30T22:00', 15, 50],
      ['09-30T22:15', 15, 51],
      ['09-30T22:30', 15, 52],
      ['09-30T22:45', 15, 53],
      ['09-30T23:00', 15, 54],
    ]);
  });

  it('cuts the intervals that cross an end of the window', () => {
    const hourly = { minutes: 60, start: '2026-07-07T10:00Z', values: [5, 6, 7] };
    expect(layOut([hourly], '2026-07-07T10:40Z', '2026-07-07T12:15Z')).toEqual([
      ['07-07T10:40', 20, 5],
      ['07-07T11:00', 60, 6],
      ['07-07T12:00', 15, 7],
    ]);
  });

  it('joins the parts of a series that lie in two files', () => {
    const june = { minutes: 60, start: '2026-06-30T22:00Z', values: [1, 2] };
    const july = { minutes: 60, start: '2026-07-01T00:00Z', values: [3] };
    expect(
      layOut([july, june], '2026-06-30T22:00Z', '2026-07-01T01:00Z').map(([, , value]) => value),
    ).toEqual([1, 2, 3]);
  });

  describe('an empty stretch', () => {
    /** Interval lengths found on each UTC day of the window. */
    const lengths = (series: SeriesSpec[], from: string, to: string) => {
      const found = new Map<string, Set<unknown>>();
      for (const [start, minutes] of layOut(series, from, to)) {
        const day = String(start).slice(0, 5);
        found.set(day, (found.get(day) ?? new Set()).add(minutes));
      }
      return Object.fromEntries([...found].map(([day, own]) => [day, [...own]]));
    };
    const hourly = { minutes: 60, start: '2026-07-05T00:00Z', values: [1] };
    const quarters = { minutes: 15, start: '2026-07-08T00:00Z', values: [1] };

    it('is divided like the nearest earlier day, else like the nearest later one', () => {
      expect(lengths([quarters, hourly], '2026-07-04T00:00Z', '2026-07-10T00:00Z')).toEqual({
        '07-04': [60],
        '07-05': [60],
        '07-06': [60],
        '07-07': [60],
        '07-08': [15],
        '07-09': [15],
      });
    });

    it('is divided like days outside the window when the window itself is empty', () => {
      expect(lengths([quarters], '2026-07-02T00:00Z', '2026-07-03T00:00Z')).toEqual({
        '07-02': [15],
      });
      expect(lengths([hourly, quarters], '2026-07-20T00:00Z', '2026-07-21T00:00Z')).toEqual({
        '07-20': [15],
      });
    });

    it('is divided like the finest series of its own day', () => {
      const coarse = { minutes: 60, start: '2026-07-08T05:00Z', values: [9] };
      expect(layOut([coarse, quarters], '2026-07-08T04:30Z', '2026-07-08T06:15Z')).toEqual([
        ['07-08T04:30', 15, null],
        ['07-08T04:45', 15, null],
        ['07-08T05:00', 60, 9],
        ['07-08T06:00', 15, null],
      ]);
    });

    it('is not divided like a day whose stored values are all blank', () => {
      const blank = seriesOf({ minutes: 15, start: '2026-07-06T00:00Z', values: [1] });
      for (const values of blank.days.values()) values.fill(Number.NaN);
      const days = layOut([blank, hourly], '2026-07-05T00:00Z', '2026-07-07T00:00Z');
      expect(new Set(days.map(([, minutes]) => minutes))).toEqual(new Set([60]));
    });

    it('is counted in hours when nothing is stored', () => {
      expect(lengths([], '2026-07-07T00:00Z', '2026-07-08T00:00Z')).toEqual({ '07-07': [60] });
      expect(layOut([], '2026-07-07T00:00Z', '2026-07-08T00:00Z')).toHaveLength(24);
    });
  });
});
