/**
 * @fileoverview Reference cases T1 and T4 to T10 of the design, on excerpts of the published files.
 * @module tests/services/series/published-prices
 */

import { describe, expect, it } from 'vitest';
import { areaByEic } from '@/services/areas/resolve.js';
import { roundPrice } from '@/services/rounding.js';
import { aggregate } from '@/services/series/aggregate.js';
import { coverageOf } from '@/services/series/coverage.js';
import { AUCTION_ITEMS, type Auction } from '@/services/series/price-series.js';
import { negativeSpans, statsOf } from '@/services/series/stats.js';
import { toTimeline } from '@/services/series/timeline.js';
import { monthsOf, parseWindow } from '@/services/time/window.js';
import { formatLocal } from '@/services/time/zones.js';
import type { AreaRecord, Span } from '@/services/types.js';
import { eicOf, publishedSeries } from '../../fixtures/published/read-published.js';
import { listed, sec } from './series-of.js';

const BRUSSELS = 'Europe/Brussels';
const marketDay = (date: string): Span =>
  parseWindow(
    { from: date, to: date },
    { maxDays: 1, newestEnd: null, now: 0, zone: BRUSSELS },
  ) as Span;
const local = (at: number | undefined) => formatLocal(at ?? 0, BRUSSELS).slice(5, 22);

function prices(
  file: Parameters<typeof publishedSeries>[0],
  code: string,
  span: Span,
  auction: Auction = 'main',
) {
  const items: readonly string[] = AUCTION_ITEMS[auction];
  const own = publishedSeries(file).filter(
    ({ area, item }) => area === eicOf(code) && items.includes(item ?? ''),
  );
  return toTimeline(own, span);
}

describe('DE-LU on 7 July 2026', () => {
  const day = prices('prices-2026-07', 'DE_LU', marketDay('2026-07-07'));

  it('has the published mean, extremes and negative stretch (T1)', () => {
    const stats = statsOf(day);
    expect(day.start).toHaveLength(96);
    expect(roundPrice(stats?.mean ?? 0)).toBe(72.8);
    expect([stats?.min.value, local(stats?.min.start)]).toEqual([-3.65, '07-07T13:00:00+02']);
    expect([stats?.max.value, local(stats?.max.start)]).toEqual([129.03, '07-07T00:00:00+02']);
    expect([stats?.negativeIntervals, stats?.negativeHours]).toEqual([21, 5.25]);
    expect(negativeSpans(day).map(({ from, to }) => [local(from), local(to)])).toEqual([
      ['07-07T11:45:00+02', '07-07T17:00:00+02'],
    ]);
  });

  it('shows the negative quarter-hour that the hour from 11:00 hides (T4)', () => {
    const hours = aggregate(day, 'hour', BRUSSELS);
    expect(hours.start).toHaveLength(24);
    expect(local(hours.start[11])).toBe('07-07T11:00:00+02');
    expect(roundPrice(hours.mean[11] ?? 0)).toBe(4.92);
    expect([hours.min[11], hours.negative[11]]).toEqual([-0.01, 1]);
  });
});

it('reads the first market day of July from the files of June and July (T5)', () => {
  const span = marketDay('2026-07-01');
  expect(monthsOf(span)).toEqual(['2026-06', '2026-07']);
  const day = prices('prices-2026-07', 'DE_LU', span);
  const stats = statsOf(day);
  expect(stats?.intervals).toBe(96);
  expect(day.start.filter((at) => at < sec('2026-07-01T00:00Z'))).toHaveLength(8);
  expect(roundPrice(stats?.mean ?? 0)).toBe(151.43);
  expect([stats?.min.value, local(stats?.min.start)]).toEqual([90.39, '07-01T17:00:00+02']);
  expect([stats?.max.value, local(stats?.max.start)]).toEqual([288.28, '07-01T20:45:00+02']);
});

describe('days of a clock change, DE-LU', () => {
  it.each([
    ['2024-10-27', 'main', 25, 60, 90.33],
    ['2024-10-27', 'second', 100, 15, 74.94],
    ['2019-03-31', 'main', 23, 60, 28.63],
    ['2019-03-31', 'second', 92, 15, 27.8],
  ] as const)(
    '%s, %s auction: %i intervals of %i minutes (T6, T7)',
    (date, auction, count, minutes, mean) => {
      const day = prices('prices-clock-changes', 'DE_LU', marketDay(date), auction);
      const stats = statsOf(day);
      expect([day.start.length, stats?.intervals]).toEqual([count, count]);
      expect(new Set(day.minutes)).toEqual(new Set([minutes]));
      expect(roundPrice(stats?.mean ?? 0)).toBe(mean);
    },
  );

  it('has a row for each of the two hours from 02:00 (T6)', () => {
    const day = prices('prices-clock-changes', 'DE_LU', marketDay('2024-10-27'));
    const rows = [...day.start].map((at, i) => [local(at), day.value[i]]);
    expect(rows.filter(([at]) => String(at).includes('T02:00'))).toEqual([
      ['10-27T02:00:00+02', 82.23],
      ['10-27T02:00:00+01', 80.43],
    ]);
  });
});

describe('the main auction that is missing on 19 December 2026 (historical T8 fixture)', () => {
  const span = marketDay('2026-12-19');
  const cover = (code: string, auction: Auction, newest: string) => {
    const t = prices('prices-2026-12-19', code, span, auction);
    return coverageOf(t, {
      area: areaByEic(eicOf(code)) as AreaRecord,
      column: 'price',
      dataset: 'prices',
      newest: sec(newest),
      now: sec('2026-12-24T05:00Z'),
      pending: false,
    });
  };

  it('is missing for DE-LU, and its second auction does not fill the gap', () => {
    expect(cover('DE_LU', 'main', '2026-12-24T22:45Z')).toMatchObject({
      expected: 96,
      gaps: [{ span, state: 'missing' }],
      outcome: 'missing_upstream',
      present: 0,
    });
    expect(cover('DE_LU', 'second', '2026-12-28T22:45Z')).toMatchObject({
      outcome: 'complete',
      present: 96,
    });
  });

  it('is complete for Austria', () => {
    expect(cover('AT', 'main', '2026-12-24T22:45Z')).toMatchObject({
      gaps: [],
      outcome: 'complete',
      present: 96,
    });
  });
});

it('returns a Danish price as published, not the same price with more decimals (T9)', () => {
  const { from } = marketDay('2026-07-02');
  const hour = { from, to: from + 3600 };
  expect(prices('prices-dk1-2026-07-02', 'DK1', hour).value[0]).toBe(167.37);
  expect(prices('prices-dk1-2026-07-02', 'DK1', hour, 'second').value[0]).toBe(167.369995);
});

it('keeps the day-ahead and the total net position of NO1, each in its own resolution (T10)', () => {
  const span = { from: sec('2026-07-07T10:00Z'), to: sec('2026-07-07T11:00Z') };
  const of = (column: string) =>
    toTimeline(
      publishedSeries('net-positions-no1').filter((each) => each.column === column),
      span,
    );
  expect([[...of('day_ahead').minutes], listed(of('day_ahead').value)]).toEqual([
    [15, 15, 15, 15],
    [-1308.175, -1308.175, -1308.175, -1308.175],
  ]);
  expect([[...of('total').minutes], listed(of('total').value)]).toEqual([[60], [-1306.5]]);
});
