/**
 * @fileoverview Summary figures over published intervals (R6, R8).
 * @module tests/services/series/stats
 */

import { describe, expect, it } from 'vitest';
import { negativeSpans, statsOf } from '@/services/series/stats.js';
import { sec, timelineOf } from './series-of.js';

describe('statsOf', () => {
  it('weights the mean by time and leaves blanks out of every figure', () => {
    const t = timelineOf('2026-07-07T10:00Z', [60, 60, 15, 15, 30], [10, null, -2, -6, 34]);
    // 10 for 60 minutes, -2 and -6 for 15 each, 34 for 30: 1,500 over 120 minutes.
    expect(statsOf(t)).toEqual({
      hours: 2,
      intervals: 4,
      max: { start: sec('2026-07-07T12:30Z'), value: 34 },
      mean: 12.5,
      min: { start: sec('2026-07-07T12:15Z'), value: -6 },
      negativeHours: 0.5,
      negativeIntervals: 2,
    });
  });

  it('dates the lowest and highest value by their first interval', () => {
    const stats = statsOf(timelineOf('2026-07-07T10:00Z', 60, [3, 1, 9, 1, 9]));
    expect(stats?.min.start).toBe(sec('2026-07-07T11:00Z'));
    expect(stats?.max.start).toBe(sec('2026-07-07T12:00Z'));
  });

  it('counts -0.01 as negative and 0 as not', () => {
    const stats = statsOf(timelineOf('2026-07-07T10:00Z', 15, [0, -0.01, 0, 0.01]));
    expect(stats?.negativeIntervals).toBe(1);
    expect(stats?.negativeHours).toBe(0.25);
  });

  it('has figures for a series that is zero throughout, and none for one without values', () => {
    expect(statsOf(timelineOf('2026-07-07T10:00Z', 60, [0, 0]))).toMatchObject({
      intervals: 2,
      max: { value: 0 },
      mean: 0,
    });
    expect(statsOf(timelineOf('2026-07-07T10:00Z', 60, [null, null]))).toBeNull();
    expect(statsOf(timelineOf('2026-07-07T10:00Z', 60, []))).toBeNull();
  });
});

describe('negativeSpans', () => {
  it('joins consecutive intervals of any length, and ends a span at a zero or a blank', () => {
    const t = timelineOf(
      '2026-07-07T10:00Z',
      [60, 15, 15, 30, 60, 60, 60, 60],
      [-1, -2, -3, 0, -4, null, -5, 7],
    );
    expect(negativeSpans(t)).toEqual([
      { from: sec('2026-07-07T10:00Z'), to: sec('2026-07-07T11:30Z') },
      { from: sec('2026-07-07T12:00Z'), to: sec('2026-07-07T13:00Z') },
      { from: sec('2026-07-07T14:00Z'), to: sec('2026-07-07T15:00Z') },
    ]);
  });

  it('runs to the end of the last interval, and is empty without a negative one', () => {
    expect(negativeSpans(timelineOf('2026-07-07T10:00Z', 30, [5, -1]))).toEqual([
      { from: sec('2026-07-07T10:30Z'), to: sec('2026-07-07T11:00Z') },
    ]);
    expect(negativeSpans(timelineOf('2026-07-07T10:00Z', 30, [5, 0, null]))).toEqual([]);
  });
});
