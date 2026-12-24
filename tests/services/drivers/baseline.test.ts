/**
 * @fileoverview What is usual on like days, also around a clock change, and the last day with a negative price.
 * @module tests/services/drivers/baseline
 */

import { describe, expect, it } from 'vitest';
import { baselineOf, lastNegativeDay, usualOver } from '@/services/drivers/baseline.js';
import { toTimeline } from '@/services/series/timeline.js';
import { startOfDay } from '@/services/time/zones.js';
import type { Timeline } from '@/services/types.js';
import { publishedSeries } from '../../fixtures/published/read-published.js';
import { sec, seriesOf } from '../series/series-of.js';

const BRUSSELS = 'Europe/Brussels';
const DAY = 86_400;
const nextDate = (date: string, days = 1) =>
  new Date(Date.parse(date) + days * DAY * 1000).toISOString().slice(0, 10);
const dayOf = (date: string) => ({
  from: startOfDay(date, BRUSSELS),
  to: startOfDay(nextDate(date), BRUSSELS),
});
const dates = (midnights: readonly number[]) =>
  midnights.map((at) => new Date(at * 1000).toISOString().slice(0, 10));

/** An hourly series from the start of the 28 days before `date`, with a value for each local date and clock hour. */
function hourly(date: string, valueAt: (day: string, hour: number) => number | null): Timeline {
  const { span } = baselineOf(dayOf(date), BRUSSELS);
  const clock = new Intl.DateTimeFormat('sv-SE', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: BRUSSELS,
  });
  const values = Array.from({ length: (span.to - span.from) / 3600 }, (_, i) => {
    const [day = '', time = ''] = clock.format((span.from + i * 3600) * 1000).split(' ');
    return valueAt(day, Number(time.slice(0, 2)));
  });
  const start = new Date(span.from * 1000).toISOString();
  return toTimeline([seriesOf({ minutes: 60, start, values })], span);
}
/** Hours of a day as cells, by the hours that have passed since its midnight. */
const cellsOf = (date: string, hours: readonly number[]): Timeline => ({
  minutes: Uint16Array.from(hours, () => 60),
  start: Float64Array.from(hours, (hour) => dayOf(date).from + hour * 3600),
  value: new Float64Array(hours.length),
});

describe('baselineOf', () => {
  it('holds a working day against the 20 working days of the four weeks before', () => {
    // 2026-07-07 is a Tuesday.
    const { isWeekend, likeDays, span } = baselineOf(dayOf('2026-07-07'), BRUSSELS);
    expect(isWeekend).toBe(false);
    expect(likeDays).toHaveLength(20);
    expect(dates(likeDays).slice(0, 5)).toEqual([
      '2026-06-09',
      '2026-06-10',
      '2026-06-11',
      '2026-06-12',
      '2026-06-15',
    ]);
    expect(dates(likeDays).at(-1)).toBe('2026-07-06');
    expect(span).toEqual({ from: sec('2026-06-08T22:00Z'), to: sec('2026-07-06T22:00Z') });
  });

  it.each(['2026-07-11', '2026-07-12'])('holds %s against the 8 weekend days before', (date) => {
    const { isWeekend, likeDays } = baselineOf(dayOf(date), BRUSSELS);
    expect(isWeekend).toBe(true);
    expect(likeDays).toHaveLength(8);
    for (const day of dates(likeDays)) expect([0, 6]).toContain(new Date(day).getUTCDay());
  });

  it('counts 28 calendar days over a clock change', () => {
    const { likeDays, span } = baselineOf(dayOf('2026-03-31'), BRUSSELS);
    expect(span).toEqual({ from: sec('2026-03-02T23:00Z'), to: sec('2026-03-30T22:00Z') });
    expect(dates(likeDays)[0]).toBe('2026-03-03');
    expect(likeDays).toHaveLength(20);
  });
});

describe('usualOver', () => {
  const usual = (date: string, hours: number[], valueAt: Parameters<typeof hourly>[1]) =>
    usualOver(
      { price: hourly(date, valueAt) },
      cellsOf(date, hours),
      baselineOf(dayOf(date), BRUSSELS),
      BRUSSELS,
    );

  it('averages the same clock times over like days only', () => {
    // Weekends at 1,000 and other hours at 500 must not count.
    const found = usual('2026-07-07', [10, 11], (day, hour) => {
      if ([0, 6].includes(new Date(day).getUTCDay())) return 1000;
      return hour === 10 ? 20 : hour === 11 ? 40 : 500;
    });
    expect(found).toEqual({ days: { price: 20 }, figures: { price: 30 } });
  });

  it('means a mean over fewer days, not a lower one, when a day lacks a value', () => {
    const found = usual('2026-07-07', [10, 11], (day, hour) => {
      if (day === '2026-07-06') return hour === 11 ? null : 900;
      return day === '2026-07-03' ? 48 : 10;
    });
    // 19 days are left: 18 at 10 and one at 48.
    expect(found).toEqual({ days: { price: 19 }, figures: { price: 12 } });
  });

  it('leaves out a field without a single whole day', () => {
    expect(usual('2026-07-07', [10, 11], (_, hour) => (hour === 11 ? null : 5))).toEqual({
      days: {},
      figures: {},
    });
  });

  it('compares clock times, not hours since midnight, on a day after a clock change', () => {
    // Monday 30 March, when 28 days before had winter time and the change was the day before.
    const found = usual('2026-03-30', [10], (_, hour) => (hour === 10 ? 7 : 99));
    expect(found).toEqual({ days: { price: 20 }, figures: { price: 7 } });
  });

  it('skips a clock time on the one day that does not have it', () => {
    // The Saturday after the change of 29 March 2026: 02:00 is missing on that Sunday, 03:00 is not.
    const found = usual('2026-04-04', [2, 3], (day, hour) => {
      if (day === '2026-03-29') return 80;
      return hour === 2 ? 10 : 20;
    });
    // Seven days with two hours, 10 and 20, and one with a single hour of 80: 290 over 15 hours.
    expect(found).toEqual({ days: { price: 8 }, figures: { price: 19.33 } });
  });

  it('does not count a day that has none of the clock times', () => {
    const found = usual('2026-04-04', [2], () => 10);
    expect(found).toEqual({ days: { price: 7 }, figures: { price: 10 } });
  });

  it('counts a clock time that comes twice on the day once', () => {
    // Hours 0 to 24 of Sunday 25 October 2026: 02:00 comes twice.
    const all = Array.from({ length: 25 }, (_, i) => i);
    const found = usual('2026-10-25', all, (_, hour) => (hour === 2 ? 240 : 0));
    expect(found).toEqual({ days: { price: 8 }, figures: { price: 10 } });
  });
});

describe('lastNegativeDay', () => {
  const last = (valueAt: Parameters<typeof hourly>[1]) =>
    lastNegativeDay(hourly('2026-07-07', valueAt), BRUSSELS);

  it('is the newest day with a price below 0, by local date', () => {
    expect(
      last((day, hour) => (['2026-06-20', '2026-07-03'].includes(day) && hour === 0 ? -0.01 : 0)),
    ).toEqual({ date: '2026-07-03', unknown: [] });
  });

  it('names later days with missing prices, which could have been negative too', () => {
    const found = last((day, hour) => {
      if (day === '2026-07-03' && hour === 5) return -1;
      const isMissing = ['2026-06-30', '2026-07-05'].includes(day) && hour === 9;
      return isMissing ? null : 5;
    });
    expect(found).toEqual({ date: '2026-07-03', unknown: ['2026-07-05'] });
  });

  it('is empty when no price was negative', () => {
    expect(last(() => 0)).toEqual({ date: null, unknown: [] });
  });

  it('is 5 July 2026 for DE-LU before 7 July (T2)', () => {
    const price = toTimeline(
      publishedSeries('prices-2026-07').filter(
        ({ area, item }) => area === '10Y1001A1001A82H' && item,
      ),
      { from: sec('2026-06-30T22:00Z'), to: sec('2026-07-06T22:00Z') },
    );
    expect(lastNegativeDay(price, BRUSSELS)).toEqual({ date: '2026-07-05', unknown: [] });
  });
});
