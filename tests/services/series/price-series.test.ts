/**
 * @fileoverview Windows that hold two currencies, and columns that share their rows.
 * @module tests/services/series/price-series
 */

import { describe, expect, it } from 'vitest';
import { aggregate } from '@/services/series/aggregate.js';
import {
  AUCTION_ITEMS,
  byCurrency,
  currencyNotes,
  intervalsIn,
  type PricedIn,
  valuesOn,
} from '@/services/series/price-series.js';
import { toTimeline } from '@/services/series/timeline.js';
import type { Span, StoredSeries } from '@/services/types.js';
import { listed, sec, seriesOf, timelineOf } from './series-of.js';

const span = (from: string, to: string): Span => ({ from: sec(from), to: sec(to) });

describe('byCurrency', () => {
  // Bulgaria's market day of 1 January 2026 begins at 23:00Z the day before.
  const lev = seriesOf({
    currency: 'BGN',
    minutes: 60,
    start: '2025-12-31T20:00Z',
    values: [90, 91, 92],
  });
  const euro = seriesOf({
    currency: 'EUR',
    minutes: 15,
    start: '2025-12-31T23:00Z',
    values: [46, 47, 48, 49, 50],
  });
  const parts = (series: StoredSeries[], window: Span) =>
    byCurrency(series, window).map(({ currency, span: own }) => [
      currency,
      new Date(own.from * 1000).toISOString().slice(0, 16),
      new Date(own.to * 1000).toISOString().slice(0, 16),
    ]);

  it('cuts the window at the first value of the new currency, whatever the order of the series', () => {
    const window = span('2025-12-31T18:00Z', '2026-01-01T06:00Z');
    const expected = [
      ['BGN', '2025-12-31T18:00', '2025-12-31T23:00'],
      ['EUR', '2025-12-31T23:00', '2026-01-01T06:00'],
    ];
    expect(parts([euro, lev], window)).toEqual(expected);
    expect(parts([lev, euro], window)).toEqual(expected);
  });

  it('gives each part only its own series', () => {
    const later = seriesOf({
      currency: 'EUR',
      minutes: 60,
      start: '2026-01-01T00:00Z',
      values: [48],
    });
    const found = byCurrency([euro, lev, later], span('2025-12-31T18:00Z', '2026-01-01T06:00Z'));
    expect(found.map(({ series }) => series)).toEqual([[lev], [euro, later]]);
  });

  it('keeps a window whole when one currency covers it', () => {
    expect(parts([lev], span('2025-12-31T20:00Z', '2025-12-31T23:00Z'))).toEqual([
      ['BGN', '2025-12-31T20:00', '2025-12-31T23:00'],
    ]);
  });

  it('leaves out a currency whose stretch lies outside the window', () => {
    expect(parts([lev, euro], span('2025-12-31T23:00Z', '2026-01-01T01:00Z'))).toEqual([
      ['EUR', '2025-12-31T23:00', '2026-01-01T01:00'],
    ]);
    expect(parts([lev, euro], span('2025-12-31T20:00Z', '2025-12-31T23:00Z'))).toEqual([
      ['BGN', '2025-12-31T20:00', '2025-12-31T23:00'],
    ]);
  });

  it('makes no part of a series without values', () => {
    const blank = seriesOf({
      currency: 'BGN',
      minutes: 60,
      start: '2026-01-01T00:00Z',
      values: [null],
    });
    const window = span('2025-12-31T23:00Z', '2026-01-01T01:00Z');
    expect(parts([blank, euro], window)).toEqual([['EUR', '2025-12-31T23:00', '2026-01-01T01:00']]);
    expect(parts([blank], window)).toEqual([]);
    expect(parts([], window)).toEqual([]);
  });
});

describe('AUCTION_ITEMS', () => {
  it('takes the numbered main auction before the blank one, and never the second (R9)', () => {
    expect(AUCTION_ITEMS.main).toEqual(['day_ahead:1', 'day_ahead']);
    expect(AUCTION_ITEMS.second).toEqual(['day_ahead:2']);
  });
});

describe('valuesOn', () => {
  it('reads a column on the intervals of another, the finest series first', () => {
    const grid = timelineOf('2026-07-07T23:30Z', [15, 15, 60, 60], [1, 1, 1, 1]);
    const hourly = seriesOf({ minutes: 60, start: '2026-07-07T23:00Z', values: [100, 200, 300] });
    const quarters = seriesOf({ minutes: 15, start: '2026-07-07T23:00Z', values: [1, 2, 3, null] });
    expect(listed(valuesOn([hourly, quarters], grid))).toEqual([3, 100, 200, 300]);
  });

  it('has no value where no series has one', () => {
    const grid = timelineOf('2026-07-07T23:00Z', 60, [1, 1]);
    const hourly = seriesOf({ minutes: 60, start: '2026-07-07T22:00Z', values: [7] });
    expect(listed(valuesOn([hourly], grid))).toEqual([null, null]);
    expect(listed(valuesOn([], grid))).toEqual([null, null]);
  });
});

describe('intervalsIn', () => {
  it('counts the published intervals of each row, blank ones too', () => {
    const t = toTimeline(
      [
        seriesOf({ minutes: 60, start: '2026-07-07T10:00Z', values: [1] }),
        seriesOf({ minutes: 15, start: '2026-07-07T11:00Z', values: [1, null, 3, 4, 5, 6] }),
      ],
      span('2026-07-07T10:00Z', '2026-07-07T12:30Z'),
    );
    expect([...intervalsIn(t, aggregate(t, 'hour', 'UTC'))]).toEqual([1, 4, 2]);
    const hourly = timelineOf('2026-07-07T10:00Z', 60, [1, null, 3]);
    expect([...intervalsIn(hourly, aggregate(hourly, 'hour', 'UTC'))]).toEqual([1, 1, 1]);
  });
});

describe('currencyNotes', () => {
  const priced = (area: string, currency: string, from: string, auction?: string): PricedIn => ({
    area,
    currency,
    from: sec(from),
    zone: 'Europe/Brussels',
    ...(auction && { auction }),
  });

  it('says nothing about one currency', () => {
    const start = '2026-07-06T22:00Z';
    expect(currencyNotes([priced('FR', 'EUR', start), priced('NL', 'EUR', start)])).toEqual([]);
  });

  it('names the currencies, and the moment an area changed', () => {
    expect(
      currencyNotes([
        priced('BG', 'BGN', '2025-12-30T23:00Z'),
        priced('BG', 'EUR', '2025-12-31T23:00Z'),
        priced('PL', 'PLN', '2025-12-30T23:00Z'),
      ]),
    ).toEqual([
      'Prices are in BGN, EUR, PLN and are not converted. Compare them only within one currency.',
      'BG changed from BGN to EUR at 2026-01-01T00:00:00+01:00, and has figures for each.',
    ]);
  });

  it('does not take two auctions or two areas for a change', () => {
    const start = '2025-12-30T23:00Z';
    const notes = currencyNotes([
      priced('BG', 'BGN', start, 'main'),
      priced('BG', 'EUR', start, 'second'),
      priced('FR', 'EUR', start, 'second'),
    ]);
    expect(notes).toHaveLength(1);
  });
});
