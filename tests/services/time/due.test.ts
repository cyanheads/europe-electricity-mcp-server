/**
 * @fileoverview When the values of each dataset are due.
 * @module tests/services/time/due
 */

import { describe, expect, it } from 'vitest';
import { dueAt } from '@/services/time/due.js';
import type { DatasetId } from '@/services/types.js';
import { sec } from '../series/series-of.js';

const BRUSSELS = 'Europe/Brussels';
const due = (dataset: DatasetId, column: string, start: string, minutes = 15, zone = BRUSSELS) => {
  const at = dueAt(dataset, column, sec(start), minutes, zone);
  return at === null ? null : new Date(at * 1000).toISOString().replace(':00.000Z', 'Z');
};

describe('dueAt', () => {
  // 10:00Z on 2026-07-07 is 12:00 in Brussels, and 10:00Z on 2026-12-22 is 11:00.
  it.each<[DatasetId, string, string, string]>([
    ['prices', 'price', '2026-07-06T13:00Z', '2026-12-21T14:00Z'],
    ['prices', 'intraday', '2026-07-07T11:00Z', '2026-12-22T12:00Z'],
    ['load_forecast', 'load_forecast', '2026-07-06T10:00Z', '2026-12-21T11:00Z'],
    ['wind_solar_forecast', 'day_ahead', '2026-07-06T18:00Z', '2026-12-21T19:00Z'],
    ['schedules', 'day_ahead', '2026-07-06T18:00Z', '2026-12-21T19:00Z'],
    ['net_positions', 'day_ahead', '2026-07-06T18:00Z', '2026-12-21T19:00Z'],
  ])('expects %s (%s) at a set hour in Brussels', (dataset, column, summer, winter) => {
    expect(due(dataset, column, '2026-07-07T10:00Z')).toBe(summer);
    expect(due(dataset, column, '2026-12-22T10:00Z')).toBe(winter);
  });

  it.each<[DatasetId, string, number, string]>([
    ['load', 'load', 15, '2026-07-07T13:15Z'],
    ['load', 'load', 60, '2026-07-07T14:00Z'],
    ['generation', 'output', 30, '2026-07-07T13:30Z'],
    ['flows', 'flow', 60, '2026-07-07T14:00Z'],
    ['schedules', 'total', 60, '2026-07-07T14:00Z'],
    ['net_positions', 'total', 15, '2026-07-07T13:15Z'],
    ['unit_generation', 'output', 60, '2026-07-12T13:00Z'],
    ['imbalance_prices', 'surplus', 15, '2027-01-03T10:15Z'],
    ['imbalance_volumes', 'volume', 30, '2027-01-03T10:30Z'],
  ])('expects %s (%s) of %i minutes some time after the interval ends', (...args) => {
    const [dataset, column, minutes, at] = args;
    expect(due(dataset, column, '2026-07-07T10:00Z', minutes)).toBe(at);
  });

  it('takes the delivery day from the clock of the market', () => {
    const lateEvening = '2026-12-22T22:30Z';
    expect(due('prices', 'price', lateEvening, 60, BRUSSELS)).toBe('2026-12-21T14:00Z');
    expect(due('prices', 'price', lateEvening, 60, 'Europe/Kyiv')).toBe('2026-12-22T14:00Z');
    expect(due('prices', 'price', lateEvening, 60, 'Europe/Chisinau')).toBe('2026-12-22T14:00Z');
    expect(due('prices', 'price', lateEvening, 60, 'Asia/Nicosia')).toBe('2026-12-22T14:00Z');
    expect(due('prices', 'price', '2026-12-22T23:30Z', 60, BRUSSELS)).toBe('2026-12-22T14:00Z');
    expect(due('prices', 'price', '2026-12-22T23:30Z', 60, 'Europe/London')).toBe(
      '2026-12-21T14:00Z',
    );
  });

  it('counts the day before by the calendar when the clock changes in between', () => {
    expect(due('prices', 'price', '2026-03-29T10:00Z')).toBe('2026-03-28T14:00Z');
    expect(due('prices', 'price', '2026-10-25T10:00Z')).toBe('2026-10-24T13:00Z');
  });

  it.each([
    ['Oslo', '2026-12-13T23:00Z', BRUSSELS],
    ['Athens, whose Monday starts on a Sunday in Brussels', '2026-12-13T22:00Z', BRUSSELS],
    ['Lisbon', '2026-12-14T00:00Z', BRUSSELS],
  ])('expects a reservoir week by Friday of the next one, in %s', (_, monday, zone) => {
    expect(due('hydro_storage', 'level', monday, 10_080, zone)).toBe('2026-12-24T23:00Z');
  });

  it.each<[DatasetId, string]>([
    ['wind_solar_forecast', 'intraday'],
    ['wind_solar_forecast', 'current'],
    ['load_forecast_long', 'week_ahead'],
    ['generation_outages', 'notices'],
    ['transmission_outages', 'notices'],
    ['installed_capacity', 'mw'],
    ['units', 'mw'],
  ])('sets no time for %s (%s)', (dataset, column) => {
    expect(due(dataset, column, '2026-07-07T10:00Z')).toBeNull();
  });
});
