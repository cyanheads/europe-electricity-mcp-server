/**
 * @fileoverview Prices beside the forecasts behind them: residual load, parts of the day, and rows, with the published case T2.
 * @module tests/services/drivers/build-drivers
 */

import { describe, expect, it } from 'vitest';
import {
  type DriverSeries,
  driverSeries,
  figuresByRow,
  meansOver,
  measuredSeries,
  onRows,
  type Period,
  periodsOf,
  stretchesOf,
} from '@/services/drivers/build-drivers.js';
import type { StoredSeries, Timeline } from '@/services/types.js';
import { publishedSeries } from '../../fixtures/published/read-published.js';
import { listed, sec, seriesOf, timelineOf } from '../series/series-of.js';

const BRUSSELS = 'Europe/Brussels';
const TEN = '2026-07-07T10:00Z';
const span = (from: string, to: string) => ({ from: sec(from), to: sec(to) });
const series = (minutes: number, values: (number | null)[], item?: string) =>
  seriesOf({ minutes, start: TEN, values, ...(item && { item }) });
const none = { loadForecast: [], netPosition: [], price: [], windSolar: [] };
const periodOf = (periods: Period[], name: Period['name']) =>
  periods.find((period) => period.name === name)?.cells as Timeline;
const localHours = ({ start }: Timeline) =>
  [...start].map((at) => (new Date(at * 1000).getUTCHours() + 2) % 24);

describe('driverSeries', () => {
  const twoHours = span(TEN, '2026-07-07T12:00Z');

  it('subtracts every wind and solar forecast from the load forecast, on the finest intervals', () => {
    const { residual_load_mw: residual } = driverSeries(
      {
        ...none,
        loadForecast: [series(60, [1000, 2000])],
        windSolar: [
          series(15, [10, 20, 30, 40, 50, 60, 70, 80], 'wind_onshore'),
          series(60, [1, 2], 'wind_offshore'),
          series(30, [100, 200, 300, 2500], 'solar'),
        ],
      },
      twoHours,
    );
    expect(listed(residual?.value ?? [])).toEqual([889, 879, 769, 759, 1648, 1638, -572, -582]);
  });

  it('has no residual load while one of the forecasts is blank', () => {
    const { residual_load_mw: residual, solar_mw: solar } = driverSeries(
      {
        ...none,
        loadForecast: [series(60, [1000, 2000])],
        windSolar: [series(60, [10, 20], 'wind_onshore'), series(60, [null, 300], 'solar')],
      },
      twoHours,
    );
    expect(listed(residual?.value ?? [])).toEqual([null, 1680]);
    expect(listed(solar?.value ?? [])).toEqual([null, 300]);
  });

  it('leaves the residual load out without a load forecast or without any wind and solar', () => {
    const load = { ...none, loadForecast: [series(60, [1000, 2000])] };
    const wind = { ...none, windSolar: [series(60, [10, 20], 'wind_onshore')] };
    expect(Object.keys(driverSeries(load, twoHours))).toEqual(['load_forecast_mw']);
    expect(Object.keys(driverSeries(wind, twoHours))).toEqual(['wind_onshore_mw']);
    expect(driverSeries(none, twoHours)).toEqual({});
  });

  it('names measured series apart from the forecasts', () => {
    const found = measuredSeries(
      {
        generation: [
          series(60, [5, 6], 'solar'),
          series(60, [7, 8], 'wind_offshore'),
          series(60, [900, 900], 'nuclear'),
        ],
        load: [series(60, [1100, 1200])],
      },
      twoHours,
    );
    expect(Object.entries(found).map(([field, t]) => [field, listed(t.value)])).toEqual([
      ['actual_load_mw', [1100, 1200]],
      ['actual_wind_offshore_mw', [7, 8]],
      ['actual_solar_mw', [5, 6]],
    ]);
  });
});

describe('periodsOf', () => {
  /** A day of 24 hourly prices from midnight in Brussels. */
  const dayOf = (values: (number | null)[]) => timelineOf('2026-07-06T22:00Z', 60, values);

  it('finds the four cheapest and dearest hours, the earlier one of two that tie', () => {
    const values = new Array<number>(24).fill(50);
    // Cheapest: 03:00, 13:00, then 05:00 and 09:00 of the three at 20. Dearest: 19:00, 08:00, 20:00, 07:00.
    Object.assign(values, {
      3: 5,
      13: 10,
      5: 20,
      9: 20,
      22: 20,
      19: 99,
      8: 90,
      20: 80,
      7: 70,
      21: 70,
    });
    const periods = periodsOf(dayOf(values), BRUSSELS);
    expect(periods.map(({ name }) => name)).toEqual(['whole_day', 'cheapest_4h', 'dearest_4h']);
    expect(localHours(periodOf(periods, 'cheapest_4h'))).toEqual([3, 5, 9, 13]);
    expect(localHours(periodOf(periods, 'dearest_4h'))).toEqual([7, 8, 19, 20]);
  });

  it('takes the first four hours when every price is the same', () => {
    const periods = periodsOf(dayOf(new Array(24).fill(30)), BRUSSELS);
    expect(localHours(periodOf(periods, 'cheapest_4h'))).toEqual([0, 1, 2, 3]);
    expect(localHours(periodOf(periods, 'dearest_4h'))).toEqual([0, 1, 2, 3]);
  });

  it('ranks clock hours by their mean, and keeps negative intervals as published', () => {
    const quarters = new Array<number>(96).fill(50);
    // 02:00 has one quarter-hour at -90 and a mean of 15. 04:00 to 06:00 are flat at 10.
    quarters[8] = -90;
    for (let i = 16; i < 28; i++) quarters[i] = 10;
    const periods = periodsOf(timelineOf('2026-07-06T22:00Z', 15, quarters), BRUSSELS);
    expect(localHours(periodOf(periods, 'cheapest_4h'))).toEqual([2, 4, 5, 6]);
    const negative = periodOf(periods, 'negative_intervals');
    expect([...negative.start]).toEqual([sec('2026-07-07T00:00Z')]);
    expect([...negative.minutes]).toEqual([15]);
  });

  it('does not rank an hour that is not priced throughout', () => {
    const values: (number | null)[] = new Array(24).fill(50);
    values[2] = null;
    values[4] = 1;
    const periods = periodsOf(dayOf(values), BRUSSELS);
    expect(localHours(periodOf(periods, 'cheapest_4h'))).toEqual([0, 1, 3, 4]);
    expect(periodOf(periods, 'whole_day').start).toHaveLength(24);
  });

  it('names no cheapest hours among fewer than eight that are priced', () => {
    const priced = (count: number) =>
      dayOf(Array.from({ length: 24 }, (_, i) => (i < count ? i : null)));
    expect(periodsOf(priced(7), BRUSSELS).map(({ name }) => name)).toEqual(['whole_day']);
    expect(periodsOf(priced(8), BRUSSELS)).toHaveLength(3);
  });

  it('has a day of 25 hours in October', () => {
    const periods = periodsOf(
      timelineOf(
        '2026-10-24T22:00Z',
        60,
        Array.from({ length: 25 }, (_, i) => i),
      ),
      BRUSSELS,
    );
    expect(periodOf(periods, 'whole_day').start).toHaveLength(25);
  });
});

describe('meansOver', () => {
  it('weights by time, and leaves out a field that lacks a value in one of the cells', () => {
    const cells = timelineOf(TEN, [60, 15], [0, 0]);
    const found = meansOver(
      {
        load_forecast_mw: timelineOf(TEN, 15, [100, 200, 300, 400, 1000]),
        price: timelineOf(TEN, [60, 15], [10.111, -40]),
        solar_mw: timelineOf(TEN, 15, [1, 2, null, 4, 5]),
      },
      cells,
    );
    // Load: 250 for 60 minutes and 1,000 for 15. Price: 10.111 for 60 and -40 for 15.
    expect(found).toEqual({ load_forecast_mw: 400, price: 0.09 });
  });
});

describe('figuresByRow', () => {
  const quarters = timelineOf(TEN, 15, [10.005, 10.004, 10.004, 10.004]);
  const drivers: DriverSeries = {
    load_forecast_mw: timelineOf(TEN, 60, [1234.567]),
    price: quarters,
    residual_load_mw: timelineOf(TEN, 60, [99.96]),
    solar_mw: timelineOf(TEN, 15, [1.11, null, 1.13, 1.14]),
  };

  it('returns published values as published, and rounds means and computed figures', () => {
    expect(figuresByRow(drivers, quarters)).toEqual([
      { load_forecast_mw: 1234.567, price: 10.005, residual_load_mw: 100, solar_mw: 1.11 },
      { load_forecast_mw: 1234.567, price: 10.004, residual_load_mw: 100 },
      { load_forecast_mw: 1234.567, price: 10.004, residual_load_mw: 100, solar_mw: 1.13 },
      { load_forecast_mw: 1234.567, price: 10.004, residual_load_mw: 100, solar_mw: 1.14 },
    ]);
    expect(figuresByRow(drivers, timelineOf(TEN, 60, [0]))).toEqual([
      { load_forecast_mw: 1234.567, price: 10, residual_load_mw: 100 },
    ]);
  });
});

describe('rows and stretches', () => {
  it('has no hourly value where a quarter-hour is blank', () => {
    const t = timelineOf(TEN, 15, [1, 2, 3, 6, 1, null, 3, 4]);
    expect(listed(onRows(t, 'hour', BRUSSELS).value)).toEqual([3, null]);
    expect(onRows(t, 'native', BRUSSELS)).toBe(t);
  });

  it('joins cells that follow each other', () => {
    const cells = {
      minutes: Uint16Array.from([60, 15, 60]),
      start: Float64Array.from([sec(TEN), sec('2026-07-07T11:00Z'), sec('2026-07-07T13:00Z')]),
      value: new Float64Array(3),
    };
    expect(stretchesOf(cells)).toEqual([
      span(TEN, '2026-07-07T11:15Z'),
      span('2026-07-07T13:00Z', '2026-07-07T14:00Z'),
    ]);
  });
});

it('has the published conditions of DE-LU on 7 July 2026, over the day and while prices were negative (T2)', () => {
  const day = span('2026-07-06T22:00Z', '2026-07-07T22:00Z');
  const forecasts = publishedSeries('forecasts-2026-07-07');
  const isPrice = ({ area, column, item }: StoredSeries) =>
    area === '10Y1001A1001A82H' && column === 'price' && item === 'day_ahead:1';
  const drivers = driverSeries(
    {
      loadForecast: forecasts.filter(({ column }) => column === 'load_forecast'),
      netPosition: forecasts.filter(({ column, item }) => column === 'day_ahead' && item === null),
      price: publishedSeries('prices-2026-07').filter(isPrice),
      windSolar: forecasts.filter(({ item }) => item !== null),
    },
    day,
  );
  const periods = periodsOf(drivers.price as Timeline, BRUSSELS);
  expect(meansOver(drivers, periodOf(periods, 'whole_day'))).toMatchObject({
    net_position_mw: 7963.4,
    price: 72.8,
    residual_load_mw: 8046.9,
    solar_mw: 13_292.9,
    wind_offshore_mw: 5107.9,
    wind_onshore_mw: 28_618.3,
  });
  expect(meansOver(drivers, periodOf(periods, 'negative_intervals')).residual_load_mw).toBe(
    -10_465.4,
  );
  expect(localHours(periodOf(periods, 'cheapest_4h'))).toEqual([12, 13, 14, 15]);
  expect(localHours(periodOf(periods, 'dearest_4h'))).toEqual([0, 7, 21, 22]);
});
