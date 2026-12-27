/**
 * @fileoverview One market day's prices beside what went with them: the published day of the reference cases, a working day
 * and a Sunday against their like, and days on which something is missing.
 * @module tests/mcp-server/tools/definitions/get-price-drivers
 */

import { describe, expect, it } from 'vitest';
import { getPriceDrivers } from '@/mcp-server/tools/definitions/get-price-drivers.tool.js';
import { getPrices } from '@/mcp-server/tools/definitions/get-prices.tool.js';
import { searchOutages } from '@/mcp-server/tools/definitions/search-outages.tool.js';
import {
  eicOf,
  publishedForecasts,
  publishedPrices,
} from '../../../fixtures/published/read-published.js';
import type { SeedNotice, SeedSeries } from '../../../helpers/seed-cache.js';
import { missingFromText } from '../../../helpers/surfaces.js';
import { useTools } from '../../../helpers/use-tools.js';
import { sec } from '../../../services/series/series-of.js';

type Values = readonly (number | null)[];
const times = (count: number, value: number | null) => Array<number | null>(count).fill(value);
/** What every series of one area has in common. Values are hourly. */
const of = (area: string, start: string, values: Values) => ({
  area: eicOf(area),
  minutes: 60,
  start,
  values,
});
const price = (area: string, start: string, values: Values, rest = {}): SeedSeries => ({
  column: 'price',
  currency: 'EUR',
  dataset: 'prices',
  item: 'day_ahead',
  ...of(area, start, values),
  ...rest,
});
const WIND_SOLAR_NOTE =
  'The wind and solar forecast is the 18:00 value of the day before, some hours after the auction, so it is close to what bidders saw, not the same.';

describe('DE-LU on 7 July 2026, as published', () => {
  const tools = useTools(
    {
      series: [
        ...publishedPrices('prices-2026-07'),
        ...publishedForecasts(),
        // Germany as a country has series of its own under another code.
        {
          column: 'load',
          dataset: 'load_forecast',
          ...of('DE', '2026-07-06T22:00Z', times(24, 1)),
        },
        {
          column: 'day_ahead',
          dataset: 'net_positions',
          ...of('DE', '2026-07-06T22:00Z', times(24, 1)),
        },
      ],
    },
    { now: '2026-12-24T05:00Z' },
  );

  it('had 21 negative quarter-hours in one stretch (T1)', async () => {
    const { data } = await tools.call(getPriceDrivers, { area: 'Germany', date: '2026-07-07' });
    expect(data.market_day).toEqual({
      date: '2026-07-07',
      weekday: 'Tuesday',
      intervals: 96,
      interval_minutes: 15,
    });
    expect(data.price).toEqual({
      currency: 'EUR',
      mean: 72.8,
      min: { value: -3.65, start: '2026-07-07T13:00:00+02:00' },
      max: { value: 129.03, start: '2026-07-07T00:00:00+02:00' },
      negative: {
        intervals: 21,
        hours: 5.25,
        spans: [{ start: '2026-07-07T11:45:00+02:00', end: '2026-07-07T17:00:00+02:00' }],
      },
      last_negative_day: '2026-07-05',
    });
  });

  it('exported while wind and solar exceeded its load, by the series of the zone (T2)', async () => {
    const answer = await tools.call(getPriceDrivers, { area: 'Germany', date: '2026-07-07' });
    const [whole, negative] = answer.data.conditions;
    expect(whole).toMatchObject({
      period: 'whole_day',
      clock_times: ['00:00-24:00'],
      values: { price: 72.8, net_position_mw: 7963.4, residual_load_mw: 8046.9 },
    });
    expect(negative).toMatchObject({
      period: 'negative_intervals',
      clock_times: ['11:45-17:00'],
      values: { residual_load_mw: -10465.4 },
    });
    expect(answer.data.notes).toContain(
      '"Germany" is read as DE_LU (Germany-Luxembourg), a price zone it shares with Luxembourg.',
    );
    expect(answer.data.notes).toContain(WIND_SOLAR_NOTE);
    expect(answer.text).toContain('**values.residual_load_mw:** -10465.4');
    expect(missingFromText(answer)).toEqual([]);
  });

  it.each([
    ['FR', 11, 0],
    ['NL', 10, 1.68],
    ['BE', 8, 9.09],
    ['DK1', 6, 1.24],
    ['AT', 0, 37.74],
    ['CH', 0, 36.16],
    ['PL', 0, 108.25],
  ])(
    'had %s beside it with %i negative intervals and a mean of %d in its own (T3)',
    async (code, intervals, mean) => {
      const { data } = await tools.call(getPriceDrivers, { area: 'DE-LU', date: '2026-07-07' });
      const neighbour = data.neighbours.find((each: { code: string }) => each.code === code);
      expect(neighbour).toMatchObject({
        negative_intervals: intervals,
        mean_price_in_negative_intervals: mean,
      });
      // Only the Swiss prices were hourly.
      expect(neighbour.interval_minutes).toBe(code === 'CH' ? 60 : undefined);
    },
  );

  it('comes in rows by the hour, or by the published interval', async () => {
    const call = { area: 'DE-LU', date: '2026-07-07' };
    const hours = await tools.call(getPriceDrivers, call);
    expect(hours.data.rows).toHaveLength(24);
    expect(hours.text).not.toContain('duration_minutes');
    expect(hours.data.rows[11]).not.toHaveProperty('duration_minutes');
    expect(hours.data.rows[11]).toMatchObject({ start: '2026-07-07T11:00:00+02:00', price: 4.92 });
    const native = await tools.call(getPriceDrivers, { ...call, resolution: 'native' });
    expect(native.data.rows).toHaveLength(96);
    expect(native.text).toContain('duration_minutes');
    expect(native.data.rows[47]).toMatchObject({
      duration_minutes: 15,
      start: '2026-07-07T11:45:00+02:00',
      price: -0.01,
    });
    expect(native.data.conditions).toEqual(hours.data.conditions);
  });
});

describe('a day beside the days like it', () => {
  // One value or a day of 24 for each day from Sunday 22 November to Thursday 24 December, in Brussels time.
  const START = '2026-11-21T23:00Z';
  const daily = (valueOn: (day: string, isWeekend: boolean) => number | number[]) =>
    Array.from({ length: 33 }, (_, i) => {
      const date = new Date(Date.UTC(2026, 10, 22 + i)).toISOString().slice(0, 10);
      const value = valueOn(date, i % 7 === 0 || i % 7 === 6);
      return typeof value === 'number' ? Array<number>(24).fill(value) : value;
    }).flat();
  /** 24 hours at `value`, apart from the hours named. */
  const except = (value: number, hours: Record<number, number>) =>
    Array.from({ length: 24 }, (_, hour) => hours[hour] ?? value);
  const byDay =
    (tuesday: number, sunday: number, otherwise: number) =>
    (date: string): number =>
      ({ '2026-12-20': sunday, '2026-12-22': tuesday })[date] ?? otherwise;
  const morning = [...times(12, 60), ...times(12, 80)];

  const unit = (n: number, mw: number, fuel: string) => ({
    area: eicOf('DE_LU'),
    areaTypes: 'BZN',
    fuel,
    status: 'COMMISSIONED',
    unitCode: `UNIT-${n}`,
    unitMw: mw,
    unitName: `UNIT ${n}`,
  });
  const notice = (n: number, days: [string, string], availableMw: number): SeedNotice => ({
    area: eicOf('DE_LU'),
    areaTypes: 'BZN',
    assetCodes: `UNIT-${n}`,
    assetNames: `UNIT ${n}`,
    assetType: 'GENERATION',
    dataset: 'generation_outages',
    fuel: n === 0 ? 'nuclear' : 'gas',
    instance: `notice-${n}`,
    month: '2026-12',
    segments: [[sec(`${days[0]}T23:00Z`), sec(`${days[1]}T23:00Z`), availableMw]],
    type: 'Planned',
  });
  const tuesday: [string, string] = ['2026-12-21', '2026-12-22'];

  const tools = useTools(
    {
      units: [
        unit(0, 1000, 'nuclear'),
        ...Array.from({ length: 11 }, (_, i) => unit(i + 1, 500, 'gas')),
      ],
      notices: [
        notice(0, tuesday, 0),
        // Units 1 to 10 lack 210 to 300 MW, and unit 11 was back before the day began.
        ...Array.from({ length: 10 }, (_, i) => notice(i + 1, tuesday, 290 - i * 10)),
        notice(11, ['2026-12-20', '2026-12-21'], 0),
      ],
      series: [
        price(
          'DE_LU',
          START,
          daily((date, isWeekend) => {
            if (date === '2026-12-22')
              return except(80, Object.fromEntries(Array(12).fill(60).entries()));
            if (date === '2026-12-20') return except(30, { 3: -10, 13: -10, 14: -10 });
            if (date === '2026-12-10') return except(100, { 13: -5 });
            return isWeekend ? 40 : 100;
          }),
          { item: 'day_ahead:1' },
        ),
        {
          column: 'load',
          dataset: 'load_forecast',
          ...of(
            'DE_LU',
            START,
            daily((date, isWeekend) => {
              if (date === '2026-12-22') return 48000;
              if (date === '2026-12-20') return 45000;
              return isWeekend ? except(42000, { 3: 40000, 13: 44500, 14: 44500 }) : 50000;
            }),
          ),
        },
        ...(
          [
            ['wind_onshore', byDay(20000, 30000, 10000)],
            ['wind_offshore', byDay(4000, 6000, 2000)],
            ['solar', byDay(3000, 2000, 1000)],
          ] as const
        ).map(
          ([item, valueOn]): SeedSeries => ({
            column: 'day_ahead',
            dataset: 'wind_solar_forecast',
            item,
            ...of('DE_LU', START, daily(valueOn)),
          }),
        ),
        {
          column: 'day_ahead',
          dataset: 'net_positions',
          ...of('DE_LU', START, daily(byDay(-1500, 5000, 500))),
        },
        { column: 'load', dataset: 'load', ...of('DE_LU', '2026-12-21T23:00Z', times(24, 47000)) },
        ...(
          [
            ['wind_onshore', 18000],
            ['wind_offshore', 3500],
            ['solar', 2500],
            ['nuclear', 9999],
          ] as const
        ).map(
          ([item, value]): SeedSeries => ({
            column: 'output',
            dataset: 'generation',
            item,
            ...of('DE_LU', '2026-12-21T23:00Z', times(24, value)),
          }),
        ),
        price('AT', '2026-12-21T23:00Z', [...times(12, 60), ...times(12, 90)]),
        price('AT', '2026-12-19T23:00Z', [
          ...times(3, 40),
          -7,
          ...times(9, 40),
          -7,
          ...times(10, 40),
        ]),
        price('BE', '2026-12-21T23:00Z', times(96, 50), { minutes: 15 }),
        price('CZ', '2026-12-21T23:00Z', times(24, 1500), { currency: 'CZK' }),
        price('FR', '2026-12-21T23:00Z', [...morning.slice(0, 5), null, ...morning.slice(6)]),
      ],
    },
    { now: '2026-12-24T05:00Z' },
  );

  it('answers for a working day without negative prices, against the 20 before it', async () => {
    const answer = await tools.call(getPriceDrivers, { area: 'Germany', date: '2026-12-22' });
    const { data } = answer;
    expect(data.outcome).toBe('complete');
    expect(data.price).toEqual({
      currency: 'EUR',
      mean: 70,
      min: { value: 60, start: '2026-12-22T00:00:00+01:00' },
      max: { value: 80, start: '2026-12-22T12:00:00+01:00' },
      negative: { intervals: 0, hours: 0, spans: [] },
      last_negative_day: '2026-12-20',
    });
    const values = {
      load_forecast_mw: 48000,
      wind_onshore_mw: 20000,
      wind_offshore_mw: 4000,
      solar_mw: 3000,
      residual_load_mw: 21000,
      net_position_mw: -1500,
    };
    const usual = {
      load_forecast_mw: 50000,
      wind_onshore_mw: 10000,
      wind_offshore_mw: 2000,
      solar_mw: 1000,
      residual_load_mw: 37000,
      net_position_mw: 500,
    };
    // One of the 480 hours before it was at -5 instead of 100, and it lies between 12:00 and 16:00.
    expect(data.conditions).toEqual([
      {
        period: 'whole_day',
        clock_times: ['00:00-24:00'],
        values: { price: 70, ...values },
        usual: { price: 99.78, ...usual },
        usual_days: 20,
      },
      {
        period: 'cheapest_4h',
        clock_times: ['00:00-04:00'],
        values: { price: 60, ...values },
        usual: { price: 100, ...usual },
        usual_days: 20,
      },
      {
        period: 'dearest_4h',
        clock_times: ['12:00-16:00'],
        values: { price: 80, ...values },
        usual: { price: 98.69, ...usual },
        usual_days: 20,
      },
    ]);
    expect(data.notes).toContain(
      'usual is the mean of the working days (Monday to Friday) among the 28 days before, at the same clock times. usual_days counts those with data. Public holidays count as working days, this day included.',
    );
    expect(answer.text).toContain('**negative.intervals:** 0');
    expect(missingFromText(answer)).toEqual([]);
  });

  it('holds a Sunday with negative prices against weekends, at the same clock times', async () => {
    const answer = await tools.call(getPriceDrivers, { area: 'DE-LU', date: '2026-12-20' });
    const { conditions, market_day, notes, price: prices } = answer.data;
    expect(market_day.weekday).toBe('Sunday');
    expect(prices).toMatchObject({
      mean: 25,
      negative: {
        intervals: 3,
        hours: 3,
        spans: [
          { start: '2026-12-20T03:00:00+01:00', end: '2026-12-20T04:00:00+01:00' },
          { start: '2026-12-20T13:00:00+01:00', end: '2026-12-20T15:00:00+01:00' },
        ],
      },
      last_negative_day: '2026-12-10',
    });
    expect(conditions[0]).toMatchObject({
      values: { price: 25, residual_load_mw: 7000, net_position_mw: 5000 },
      usual: { price: 40, load_forecast_mw: 42125, residual_load_mw: 29125 },
      usual_days: 8,
    });
    expect(conditions[1]).toMatchObject({
      period: 'negative_intervals',
      clock_times: ['03:00-04:00', '13:00-15:00'],
      values: { price: -10 },
      usual: { price: 40, load_forecast_mw: 43000, residual_load_mw: 30000 },
      usual_days: 8,
    });
    expect(notes).toContain(
      'usual is the mean of the Saturdays and Sundays among the 28 days before, at the same clock times, so it already has the lower load of a weekend. usual_days counts those with data.',
    );
    expect(missingFromText(answer)).toEqual([]);
  });

  it('sets the neighbours beside it, those in another currency last and those without a price in a note', async () => {
    const { data } = await tools.call(getPriceDrivers, { area: 'DE-LU', date: '2026-12-22' });
    expect(data.neighbours).toEqual([
      {
        code: 'FR',
        name: 'France',
        currency: 'EUR',
        mean_price: 70.43,
        negative_intervals: 0,
        intervals_at_same_price: 23,
        unreported_intervals: 1,
      },
      {
        code: 'AT',
        name: 'Austria',
        currency: 'EUR',
        mean_price: 75,
        negative_intervals: 0,
        intervals_at_same_price: 12,
      },
      {
        code: 'BE',
        name: 'Belgium',
        currency: 'EUR',
        mean_price: 50,
        negative_intervals: 0,
        interval_minutes: 15,
        intervals_at_same_price: 0,
      },
      {
        code: 'CZ',
        name: 'Czechia',
        currency: 'CZK',
        mean_price: 1500,
        negative_intervals: 0,
      },
    ]);
    expect(data.notes).toContain(
      'Neighbours without a day-ahead price for this day: CH (Switzerland), DK1 (Western Denmark), DK2 (Eastern Denmark), NL (Netherlands), NO2 (Southern Norway), PL (Poland), SE4 (Southern Sweden).',
    );
    expect(data.notes).toContain(
      "Prices in CZK aren't converted, so don't compare them with those in EUR: CZ.",
    );
    const france = await tools.call(getPriceDrivers, { area: 'FR', date: '2026-12-22' });
    expect(france.data.notes).toContain(
      "Neighbours that publish no prices, so they aren't listed: GB (Great Britain).",
    );

    const sunday = await tools.call(getPriceDrivers, { area: 'DE-LU', date: '2026-12-20' });
    expect(sunday.data.neighbours).toMatchObject([
      { code: 'AT', negative_intervals: 2, mean_price_in_negative_intervals: 8.67 },
    ]);
  });

  it('adds what was measured, on request', async () => {
    const call = { area: 'DE-LU', date: '2026-12-22' };
    const answer = await tools.call(getPriceDrivers, { ...call, include: ['actuals'] });
    const actual = {
      actual_load_mw: 47000,
      actual_wind_onshore_mw: 18000,
      actual_wind_offshore_mw: 3500,
      actual_solar_mw: 2500,
    };
    expect(answer.data.conditions[0].values).toMatchObject(actual);
    expect(answer.data.conditions[0].usual).not.toHaveProperty('actual_load_mw');
    expect(answer.data.rows[23]).toMatchObject({ start: '2026-12-22T23:00:00+01:00', ...actual });
    expect(answer.data.coverage.map(({ dataset }: { dataset: string }) => dataset)).toEqual([
      'prices',
      'load_forecast',
      'wind_solar_forecast',
      'net_positions',
      'load',
      'generation',
    ]);
    expect(missingFromText(answer)).toEqual([]);

    const without = await tools.call(getPriceDrivers, call);
    expect(without.data.rows[23]).not.toHaveProperty('actual_load_mw');
    expect(without.data).not.toHaveProperty('outages');
    expect(tools.loaded).not.toContain('generation 2026-11');
  });

  it('adds the plants out of service that day, on request, with the ten that lost most', async () => {
    const answer = await tools.call(getPriceDrivers, {
      area: 'DE-LU',
      date: '2026-12-22',
      include: 'Outages, ACTUALS',
    });
    const { outages } = answer.data;
    expect(outages.units).toBe(11);
    // 210 + 220 + … + 300 MW over 24 hours.
    expect(outages.by_fuel).toMatchObject([
      { fuel: 'gas', units: 10, units_at_zero: 0, unavailable_mw: 2550, unavailable_mwh: 61200 },
      {
        fuel: 'nuclear',
        units: 1,
        units_at_zero: 1,
        unavailable_mw: 1000,
        unavailable_mwh: 24000,
        installed_mw: 1000,
      },
    ]);
    expect(outages.largest_units.map(({ unit: name }: { unit: string }) => name)).toEqual([
      'UNIT 0',
      ...[10, 9, 8, 7, 6, 5, 4, 3, 2].map((n) => `UNIT ${n}`),
    ]);
    expect(answer.data.notes).toContain(
      'outages.largest_units lists 10 of 11 units. For all of them, call eurogrid_search_outages with areas ["DE_LU"], from "2026-12-22T00:00:00+01:00", to "2026-12-23T00:00:00+01:00", units_limit 11 and limit 0.',
    );
    expect(missingFromText(answer)).toEqual([]);
  });

  it('still emits the largest_units omission note when an unrelated forecast file is loading', async () => {
    tools.setFile({ dataset: 'load_forecast', period: '2026-12' }, 'loading');
    const answer = await tools.call(getPriceDrivers, {
      area: 'DE-LU',
      date: '2026-12-22',
      include: ['outages'],
    });
    expect(answer.data.outcome).toBe('loading');
    expect(answer.data.outages.units).toBe(11);
    expect(answer.data.notes).toContain(
      'outages.largest_units lists 10 of 11 units. For all of them, call eurogrid_search_outages with areas ["DE_LU"], from "2026-12-22T00:00:00+01:00", to "2026-12-23T00:00:00+01:00", units_limit 11 and limit 0.',
    );
    expect(missingFromText(answer)).toEqual([]);
  });

  it('says that no outages are published when their file is not there', async () => {
    const { data } = await tools.call(getPriceDrivers, {
      area: 'DE-LU',
      date: '2026-11-25',
      include: ['outages'],
    });
    expect(data).not.toHaveProperty('outages');
    expect(data.notes).toContain(
      'No file with outages is published for this day, so outages is left out.',
    );
  });

  it('says that outages are from one of two files on a day that spans two months', async () => {
    // The first of December in Brussels begins in November by the files' clock.
    const { data } = await tools.call(getPriceDrivers, {
      area: 'DE-LU',
      date: '2026-12-01',
      include: ['outages'],
    });
    expect(tools.loaded).toContain('generation_outages 2026-11');
    expect(data.outages).toMatchObject({ units: 0, largest_units: [] });
    expect(data.notes).toContain(
      'Outages of power plants and generating units: the platform has no file for 2026-11, so notices are missing here.',
    );
    expect(data.notes.join('\n')).not.toContain('largest_units lists');
  });

  it('adds no largest_units omission note when every unit fits within the 10-unit list', async () => {
    // On 2026-12-21 only unit 11 is out of service (1 <= 10).
    const answer = await tools.call(getPriceDrivers, {
      area: 'DE-LU',
      date: '2026-12-21',
      include: ['outages'],
    });
    expect(answer.data.outages).toMatchObject({ units: 1 });
    expect(answer.data.outages.largest_units).toHaveLength(1);
    expect(answer.data.notes.join('\n')).not.toContain('largest_units lists');
    expect(missingFromText(answer)).toEqual([]);
  });

  it('starts from the newest day with prices when no date is given', async () => {
    const { data } = await tools.call(getPriceDrivers, { area: 'Germany', date: ' ' });
    expect(data.market_day.date).toBe('2026-12-24');
    expect(data.window).toEqual({ from: '2026-12-24', to: '2026-12-24' });
  });

  it('points from a day whose price is not published yet to the newest one that is', async () => {
    const early = await tools.call(getPriceDrivers, { area: 'Germany', date: 'tomorrow' });
    expect(early.data).toMatchObject({
      outcome: 'not_yet_published',
      market_day: { date: '2026-12-25', weekday: 'Friday' },
      price: null,
      rows: [],
      neighbours: [],
    });
    expect(early.data.notice).toBe(
      'The day-ahead price of this day is not published yet. Leave out date to read the newest day that has one.',
    );
    expect(early.text).toContain(`> ${early.data.notice}`);
    expect(early.data.notes).toContain(
      'Not published yet for this day: the day-ahead price, the load forecast, the wind and solar forecast, the net position.',
    );
    expect(missingFromText(early)).toEqual([]);
    const newest = await tools.call(getPriceDrivers, { area: 'Germany' });
    expect(newest.data.price.mean).toBe(100);
  });

  it.each([
    ['"yesterday"', { date: 'yesterday' }, '2026-12-23'],
    ['another name for date', { day: '2026-12-22' }, '2026-12-22'],
    ['blank extras', { date: '2026-12-22', include: '', resolution: '' }, '2026-12-22'],
    ['a list of one area', { area: ['DE-LU'], date: '2026-12-22' }, '2026-12-22'],
  ])('accepts %s', async (_what, args, date) => {
    const { data } = await tools.call(getPriceDrivers, { area: 'germany', ...args });
    expect(data.market_day.date).toBe(date);
    expect(data.areas).toMatchObject([{ code: 'DE_LU' }]);
  });

  it('says which part is still loading, and gives the rest', async () => {
    tools.setFile({ dataset: 'load_forecast', period: '2026-12' }, 'loading');
    const answer = await tools.call(getPriceDrivers, { area: 'DE-LU', date: '2026-12-22' });
    expect(answer.data.outcome).toBe('loading');
    expect(answer.data.pending_files).toEqual(['load_forecast 2026-12']);
    expect(answer.data.notice).toBe(
      'Not loaded yet: load_forecast 2026-12. Until then the answer covers the loaded files only. Repeat the same call to continue; where notes says why a file failed, see to that first.',
    );
    expect(answer.data.price.mean).toBe(70);
    expect(answer.data.coverage).toMatchObject([
      { dataset: 'prices', outcome: 'complete' },
      { dataset: 'load_forecast', outcome: 'loading', gaps: [] },
      { dataset: 'wind_solar_forecast', outcome: 'complete' },
      { dataset: 'net_positions', outcome: 'complete' },
    ]);
    expect(missingFromText(answer)).toEqual([]);
  });
});

describe('a day on which something is missing', () => {
  const START = '2026-12-21T23:00Z';
  const NEXT_DAY = '2026-12-22T23:00Z';
  /** The price and forecasts of one zone for 22 December. Those named come only for the 23rd. */
  const zone = (area: string, late: readonly string[] = [], load: Values = times(24, 500)) =>
    (
      [
        price(area, START, times(24, 77)),
        { column: 'load', dataset: 'load_forecast', ...of(area, START, load) },
        {
          column: 'day_ahead',
          dataset: 'wind_solar_forecast',
          item: 'solar',
          ...of(area, START, times(24, 100)),
        },
        { column: 'day_ahead', dataset: 'net_positions', ...of(area, START, times(24, 30)) },
      ] satisfies SeedSeries[]
    ).map(
      (series): SeedSeries =>
        late.includes(series.dataset) ? { ...series, start: NEXT_DAY } : series,
    );
  const only = (area: string, datasets: readonly string[]) =>
    zone(area).filter(({ dataset }) => datasets.includes(dataset));
  const tools = useTools(
    {
      series: [
        ...zone('ES', ['load_forecast']),
        ...zone('PT', ['wind_solar_forecast']),
        ...zone('FR', ['net_positions']),
        ...zone('NL', [], [...times(5, 500), null, ...times(18, 500)]),
        ...only('IE_SEM', ['prices', 'wind_solar_forecast', 'net_positions']),
        ...only('NO2NSL', ['prices']),
        ...zone('BE'),
        { column: 'load', dataset: 'load', ...of('FR', NEXT_DAY, times(24, 480)) },
        {
          column: 'output',
          dataset: 'generation',
          item: 'solar',
          ...of('FR', NEXT_DAY, times(24, 90)),
        },
        // Wind at sea is forecast for Belgium on other days.
        {
          column: 'day_ahead',
          dataset: 'wind_solar_forecast',
          item: 'wind_offshore',
          ...of('BE', '2026-12-09T23:00Z', times(24, 800)),
        },
        ...publishedPrices('prices-2026-12-19'),
        ...publishedPrices('prices-clock-changes'),
      ],
    },
    { now: '2026-12-24T05:00Z' },
  );
  const tuesday = { date: '2026-12-22' };

  it.each([
    ['the load forecast', 'ES', ['load_forecast_mw', 'residual_load_mw']],
    ['the wind and solar forecast', 'PT', ['solar_mw', 'residual_load_mw']],
    ['the net position', 'FR', ['net_position_mw']],
  ])('leaves out %s and says so', async (name, area, fields) => {
    const answer = await tools.call(getPriceDrivers, { area, ...tuesday });
    expect(answer.data.outcome).toBe('partial');
    expect(answer.data.notes).toContain(`Due for this day, but absent from the platform: ${name}.`);
    const { values } = answer.data.conditions[0];
    expect(values.price).toBe(77);
    const all = ['load_forecast_mw', 'net_position_mw', 'residual_load_mw', 'solar_mw'];
    expect(all.filter((field) => !(field in values))).toEqual(fields.toSorted());
    expect(missingFromText(answer)).toEqual([]);
  });

  it('names measured generation that is missing', async () => {
    const { data } = await tools.call(getPriceDrivers, {
      area: 'FR',
      ...tuesday,
      include: ['actuals'],
    });
    expect(data.notes).toContain(
      'Due for this day, but absent from the platform: the net position, measured load, measured generation.',
    );
  });

  it.each([
    ['Ireland', ['Day-ahead load forecast']],
    [
      'NO2NSL',
      ['Day-ahead load forecast', 'Wind and solar generation forecasts', 'Scheduled net positions'],
    ],
  ])('tells for %s what the zone never publishes from what is late', async (area, titles) => {
    const { data } = await tools.call(getPriceDrivers, { area, ...tuesday });
    expect(data.price.mean).toBe(77);
    const said = data.notes.flatMap(
      (note: string) => /doesn't publish "([^"]+)"\./.exec(note)?.[1] ?? [],
    );
    expect(said).toEqual(titles);
    expect(data.notes.join()).not.toMatch(/absent from the platform|Not published for/);
  });

  it('gives no mean over a gap, and names the field', async () => {
    const { data } = await tools.call(getPriceDrivers, { area: 'NL', ...tuesday });
    const [whole, cheapest] = data.conditions;
    expect(whole.values).toEqual({ price: 77, solar_mw: 100, net_position_mw: 30 });
    // The gap is from 05:00, after the first four hours.
    expect(cheapest.values).toMatchObject({ load_forecast_mw: 500, residual_load_mw: 400 });
    expect(data.rows[5]).toEqual({
      start: '2026-12-22T05:00:00+01:00',
      price: 77,
      solar_mw: 100,
      net_position_mw: 30,
    });
    expect(data.notes).toContain(
      'Published for part of this day only: load_forecast_mw. A mean is left out where its period reaches into a gap; rows holds what there is.',
    );
  });

  it('takes no residual load from a day that lacks one of the usual fuels', async () => {
    const { data } = await tools.call(getPriceDrivers, { area: 'BE', ...tuesday });
    expect(data.conditions[0].values).toEqual({
      price: 77,
      load_forecast_mw: 500,
      solar_mw: 100,
      net_position_mw: 30,
    });
    expect(data.notes).toEqual(
      expect.arrayContaining([
        'Published for this zone on other days, but not on this one: wind_offshore_mw.',
        'Residual load needs the load forecast and every wind and solar forecast the zone publishes, so it is left out.',
      ]),
    );
  });

  it('says that nothing is usual where the days before have no data', async () => {
    const { data } = await tools.call(getPriceDrivers, { area: 'ES', ...tuesday });
    expect(data.conditions[0]).toMatchObject({ usual: {}, usual_days: 0 });
    expect(data.price.last_negative_day).toBeNull();
    expect(data.notes).toContain('The 28 days before have no data here to say what is usual.');
  });

  it('has no price when the main auction is missing, and names the call for the second one (historical T8 fixture)', async () => {
    tools.setIssues([
      {
        id: 'other',
        title: 'Missing intraday prices 12.1.D',
        category: 'Data',
        text: '',
        reported: '2026-12-19',
        updated: '2026-12-19',
        url: 'https://example.org/#other',
      },
    ]);
    const answer = await tools.call(getPriceDrivers, { area: 'DE-LU', date: '2026-12-19' });
    expect(answer.data.price).toBeNull();
    expect(answer.data.coverage[0]).toMatchObject({
      dataset: 'prices',
      outcome: 'missing_upstream',
      intervals_expected: 96,
      intervals_present: 0,
    });
    expect(answer.data.coverage[0]).not.toHaveProperty('may_explain');
    expect(answer.text).not.toContain('#other');
    expect(answer.data.neighbours).toMatchObject([{ code: 'AT', mean_price: 181.42 }]);
    expect(answer.data.notes).toContain(
      'DE_LU has prices from the second day-ahead auction for this day, which are other prices and aren\'t used here. Call eurogrid_get_prices with auction "second" to read them.',
    );
    expect(missingFromText(answer)).toEqual([]);
    const second = await tools.call(getPrices, {
      areas: ['DE-LU'],
      auction: 'second',
      from: '2026-12-19',
      to: '2026-12-19',
    });
    expect(second.data.summary).toMatchObject([{ intervals: 96 }]);
  });

  it.each([
    ['2024-10-27', 25, 90.33, ['02:00:00+02:00', '02:00:00+01:00']],
    ['2019-03-31', 23, 28.63, ['01:00:00+01:00', '03:00:00+02:00']],
  ])('has every hour of %s, a clock change (T6, T7)', async (date, hours, mean, around) => {
    const { data } = await tools.call(getPriceDrivers, { area: 'DE-LU', date });
    expect(data.market_day).toMatchObject({ intervals: hours, interval_minutes: 60 });
    expect(data.price.mean).toBe(mean);
    expect(data.rows).toHaveLength(hours);
    const starts = data.rows.map(({ start }: { start: string }) => start.slice(11));
    const at = date === '2024-10-27' ? 2 : 1;
    expect(starts.slice(at, at + 2)).toEqual(around);
  });

  it('refuses a country with several zones, and one of those it lists works', async () => {
    const { error, text } = await tools.call(getPriceDrivers, { area: 'Norway', ...tuesday });
    expect(error?.reason).toBe('several_zones');
    expect(error?.message).toMatch(
      /^"Norway" has 6 price zones and no price of its own: NO1 \(.+\), NO2 \(.+\), /,
    );
    expect(error?.hint).toBe('Call again with one of the zone codes listed in the message.');
    expect(text).toContain('NO2NSL');
    const { data } = await tools.call(getPriceDrivers, { area: 'NO2NSL', ...tuesday });
    expect(data.price.mean).toBe(77);
  });

  it.each(['2026-07', '2026-02-30', '2026-12-22T10:00', 'last week', '22.12.2026'])(
    'refuses %s, which is not one day',
    async (date) => {
      const { error } = await tools.call(getPriceDrivers, { area: 'ES', date });
      expect(error).toEqual({
        reason: 'invalid_window',
        message: `date is "${date}", which isn't one day of the calendar.`,
        hint: 'Pass one day as 2026-07-07, "today", "yesterday" or "tomorrow".',
      });
    },
  );

  it('asks for a name it knows, and offers the nearest', async () => {
    const { error } = await tools.call(getPriceDrivers, { area: 'Portugual', ...tuesday });
    expect(error?.reason).toBe('area_not_found');
    expect(error?.message).toBe('No area matches "Portugual" (closest: Portugal).');
    const blank = await tools.call(getPriceDrivers, { area: ' ' });
    expect(blank.error?.reason).toBe('invalid_arguments');
  });
});

describe('a day after few others', () => {
  // Prices from Monday 21 December on, and a forecast of the load from Tuesday on.
  const tools = useTools(
    {
      series: [
        price('BE', '2026-12-20T23:00Z', times(72, 60)),
        {
          column: 'load',
          dataset: 'load_forecast',
          ...of('BE', '2026-12-21T23:00Z', times(48, 9000)),
        },
      ],
    },
    { now: '2026-12-24T05:00Z' },
  );

  it('says which usual figures rest on fewer days, and for which days it has no whole price', async () => {
    const { data } = await tools.call(getPriceDrivers, { area: 'BE', date: '2026-12-23' });
    expect(data.price.last_negative_day).toBeNull();
    expect(data.conditions[0]).toMatchObject({
      usual: { price: 60, load_forecast_mw: 9000 },
      usual_days: 2,
    });
    expect(data.notes).toContain(
      'Usual figures from fewer days than usual_days, because the rest have gaps: load_forecast_mw (1).',
    );
    expect(data.notes).toContain(
      "last_negative_day can't tell about days without complete prices: 2026-11-25 to 2026-12-20.",
    );
  });

  it('points callers from neighbours to eurogrid_get_flows for offered transfer capacity', () => {
    const description = getPriceDrivers.output.shape.neighbours.description ?? '';
    expect(description).toContain('eurogrid_get_flows');
    expect(description).toContain('scheduled_day_ahead');
  });
});

describe('non-CET market day outages omission note', () => {
  // Greece's local clock is Europe/Athens (+02:00), while its market day is Europe/Brussels (+01:00).
  // 2026-12-03 market day is 2026-12-02T23:00Z .. 2026-12-03T23:00Z.
  // Unit 15 is out only 2026-12-02T22:00Z .. 2026-12-02T23:00Z (00:00..01:00 Athens time, before CET midnight).
  const grUnit = (n: number) => ({
    area: eicOf('GR'),
    areaTypes: 'BZN',
    fuel: 'gas',
    status: 'COMMISSIONED',
    unitCode: `GR-U-${n}`,
    unitMw: 400 - n * 5,
    unitName: `GR UNIT ${n}`,
  });
  const grNotice = (n: number, start: string, end: string): SeedNotice => ({
    area: eicOf('GR'),
    areaTypes: 'BZN',
    assetCodes: `GR-U-${n}`,
    assetNames: `GR UNIT ${n}`,
    assetType: 'GENERATION',
    dataset: 'generation_outages',
    fuel: 'gas',
    instance: `gr-notice-${n}`,
    month: '2026-12',
    segments: [[sec(start), sec(end), 0]],
    type: 'Planned',
  });
  const tools = useTools(
    {
      units: Array.from({ length: 15 }, (_, i) => grUnit(i + 1)),
      notices: [
        ...Array.from({ length: 14 }, (_, i) =>
          grNotice(i + 1, '2026-12-02T23:00Z', '2026-12-03T23:00Z'),
        ),
        grNotice(15, '2026-12-02T22:00Z', '2026-12-02T23:00Z'),
      ],
      series: [price('GR', '2026-12-02T23:00Z', times(24, 110))],
    },
    { now: '2026-12-24T05:00Z' },
  );

  it('uses market-day offset timestamps in the follow-up search_outages call so non-CET zones match exactly', async () => {
    const answer = await tools.call(getPriceDrivers, {
      area: 'GR',
      date: '2026-12-03',
      include: ['outages'],
    });
    expect(answer.data.outages.units).toBe(14);
    expect(answer.data.outages.largest_units).toHaveLength(10);
    const expectedNote =
      'outages.largest_units lists 10 of 14 units. For all of them, call eurogrid_search_outages with areas ["GR"], from "2026-12-03T00:00:00+01:00", to "2026-12-04T00:00:00+01:00", units_limit 14 and limit 0.';
    expect(answer.data.notes).toContain(expectedNote);
    expect(missingFromText(answer)).toEqual([]);

    // Plain local date for GR includes the 15th unit (00:00-01:00 Athens time).
    const plain = await tools.call(searchOutages, {
      areas: ['GR'],
      from: '2026-12-03',
      to: '2026-12-03',
      limit: 0,
      units_limit: 20,
    });
    expect(plain.data.totals.largest_units).toHaveLength(15);

    // Exact follow-up call from the note matches the 14 market-day units identically.
    const followUp = await tools.call(searchOutages, {
      areas: ['GR'],
      from: '2026-12-03T00:00:00+01:00',
      to: '2026-12-04T00:00:00+01:00',
      units_limit: 14,
      limit: 0,
    });
    expect(followUp.data.totals.largest_units).toHaveLength(14);
    expect(followUp.data.totals.largest_units.slice(0, 10)).toEqual(
      answer.data.outages.largest_units,
    );
    expect(followUp.data.notice).toBeUndefined();
  });
});

describe('published zeros (R8)', () => {
  // Moldova market clock is Europe/Chisinau (+02:00 in December).
  // Seed 29 days from 2026-11-11 (22:00Z on Nov 10) through 2026-12-09 (22:00Z on Dec 9).
  const START = '2026-11-10T22:00Z';
  const daily = (valueOn: (day: string, hour: number) => number | null) =>
    Array.from({ length: 30 }, (_, d) => {
      const date = new Date(Date.UTC(2026, 10, 11 + d)).toISOString().slice(0, 10);
      return Array.from({ length: 24 }, (_, hour) => valueOn(date, hour));
    }).flat();

  const tools = useTools(
    {
      series: [
        // MD: prices all positive; 2026-12-08 (Tue) has load_forecast 0 at 00:00 and 01:00;
        // 2026-11-29 (Sun, weekend!) has load_forecast 0 at 05:00;
        // 2026-12-04 (Fri, weekday) has load_forecast 0 at 06:00 AND null at 12:00 (NaN-skipped from whole_day);
        // 2026-12-09 (Wed) has normal load_forecast 800 everywhere, actual load has 0 at 03:00.
        price(
          'MD',
          START,
          daily((_, hour) => 200 + hour * 5),
        ),
        {
          column: 'load',
          dataset: 'load_forecast',
          ...of(
            'MD',
            START,
            daily((date, hour) => {
              if (date === '2026-12-08' && (hour === 0 || hour === 1)) return 0;
              if (date === '2026-11-29' && hour === 5) return 0;
              if (date === '2026-12-04' && hour === 6) return 0;
              if (date === '2026-12-04' && hour === 12) return null;
              return 800;
            }),
          ),
        },
        {
          column: 'day_ahead',
          dataset: 'net_positions',
          ...of(
            'MD',
            START,
            daily(() => 0),
          ),
        },
        {
          column: 'load',
          dataset: 'load',
          ...of(
            'MD',
            '2026-12-08T22:00Z',
            Array.from({ length: 24 }, (_, hour) => (hour === 3 ? 0 : 750)),
          ),
        },
        // DE-LU: normal non-zero load_forecast, but 0 in price, solar, wind, and net_position (negative control).
        price(
          'DE_LU',
          '2026-11-10T23:00Z',
          daily((_, hour) => (hour === 12 ? 0 : 50)),
        ),
        {
          column: 'load',
          dataset: 'load_forecast',
          ...of(
            'DE_LU',
            '2026-11-10T23:00Z',
            daily(() => 50000),
          ),
        },
        {
          column: 'day_ahead',
          dataset: 'wind_solar_forecast',
          item: 'solar',
          ...of(
            'DE_LU',
            '2026-11-10T23:00Z',
            daily((_, hour) => (hour < 6 ? 0 : 5000)),
          ),
        },
        {
          column: 'day_ahead',
          dataset: 'wind_solar_forecast',
          item: 'wind_onshore',
          ...of(
            'DE_LU',
            '2026-11-10T23:00Z',
            daily(() => 0),
          ),
        },
        {
          column: 'day_ahead',
          dataset: 'net_positions',
          ...of(
            'DE_LU',
            '2026-11-10T23:00Z',
            daily(() => 0),
          ),
        },
      ],
    },
    { now: '2026-12-24T05:00Z' },
  );

  it('keeps published zero values and arithmetic unchanged and emits no zero-value note on wind, solar, price, or net-position zeros', async () => {
    const md = await tools.call(getPriceDrivers, { area: 'Moldova', date: '2026-12-08' });
    expect(md.data.rows.slice(0, 2)).toMatchObject([
      { start: '2026-12-08T00:00:00+02:00', load_forecast_mw: 0 },
      { start: '2026-12-08T01:00:00+02:00', load_forecast_mw: 0 },
    ]);
    expect(missingFromText(md)).toEqual([]);

    const de = await tools.call(getPriceDrivers, { area: 'DE-LU', date: '2026-12-08' });
    expect(de.data.notes.join('\n')).not.toContain('published 0');
    expect(missingFromText(de)).toEqual([]);
  });

  it('warns on market-day load_forecast zeros while ignoring excluded weekend and NaN-skipped days', async () => {
    const md = await tools.call(getPriceDrivers, { area: 'Moldova', date: '2026-12-08' });
    const note =
      'Day-ahead load forecast: published 0 for MD (2 intervals, first 2026-12-08T00:00:00+02:00, last 2026-12-08T01:00:00+02:00). A zero here is as published and can stand for a missing value, so means, totals, lows, changes or forecast errors that include it can be wrong.';
    expect(md.data.notes).toContain(note);
    expect(md.text).toContain(note);
    // Neither 2026-11-29 (Sunday) nor 2026-12-04 (NaN-skipped at 12:00) entered usual.
    expect(md.data.notes.join('\n')).not.toContain('2026-11-29');
    expect(md.data.notes.join('\n')).not.toContain('2026-12-04');
    expect(missingFromText(md)).toEqual([]);
  });

  it('warns when a like day included in usual has load_forecast zeros, and on measured load zeros only with actuals', async () => {
    const forecastOnly = await tools.call(getPriceDrivers, {
      area: 'Moldova',
      date: '2026-12-09',
    });
    const forecastNote =
      'Day-ahead load forecast: published 0 for MD (2 intervals, first 2026-12-08T00:00:00+02:00, last 2026-12-08T01:00:00+02:00). A zero here is as published and can stand for a missing value, so means, totals, lows, changes or forecast errors that include it can be wrong.';
    expect(forecastOnly.data.notes).toContain(forecastNote);
    expect(forecastOnly.data.notes.join('\n')).not.toContain('Actual total load: published 0');
    expect(forecastOnly.data.notes.join('\n')).not.toContain('2026-11-29');
    expect(forecastOnly.data.notes.join('\n')).not.toContain('2026-12-04');
    expect(missingFromText(forecastOnly)).toEqual([]);

    const withActuals = await tools.call(getPriceDrivers, {
      area: 'Moldova',
      date: '2026-12-09',
      include: ['actuals'],
    });
    const loadNote =
      'Actual total load: published 0 for MD (1 interval, 2026-12-09T03:00:00+02:00). A zero here is as published and can stand for a missing value, so means, totals, lows, changes or forecast errors that include it can be wrong.';
    expect(withActuals.data.notes).toContain(forecastNote);
    expect(withActuals.data.notes).toContain(loadNote);
    expect(withActuals.text).toContain(loadNote);
    expect(missingFromText(withActuals)).toEqual([]);
  });
});

describe('coverage gaps on a patchy single day (characterization)', () => {
  // 30 alternating 15-minute gaps on one market day across all 4 forecast datasets = 120 gaps (> 100).
  const patchy = Array.from({ length: 96 }, (_, i) => (i < 60 && i % 2 === 1 ? null : 50));
  const base = {
    area: eicOf('FR'),
    minutes: 15,
    start: '2026-07-06T22:00Z',
    values: patchy,
  };
  const patchyTools = useTools(
    {
      series: [
        { ...base, dataset: 'prices', column: 'price', currency: 'EUR', item: 'day_ahead' },
        { ...base, dataset: 'load_forecast', column: 'load' },
        { ...base, dataset: 'wind_solar_forecast', column: 'day_ahead', item: 'solar' },
        { ...base, dataset: 'net_positions', column: 'day_ahead' },
      ],
    },
    { now: '2026-12-24T05:00Z' },
  );

  it('refuses gaps_limit and leaves every gap uncut even above 100 gaps total', async () => {
    const refused = await patchyTools.call(getPriceDrivers, {
      area: 'France',
      date: '2026-07-07',
      gaps_limit: 5,
    });
    expect(refused.error?.reason).toBe('invalid_arguments');
    expect(refused.error?.message).toContain('gaps_limit');

    const answer = await patchyTools.call(getPriceDrivers, { area: 'France', date: '2026-07-07' });
    expect(answer.error).toBeUndefined();
    expect(answer.data.coverage).toHaveLength(4);
    for (const entry of answer.data.coverage) {
      expect(entry.gaps).toHaveLength(30);
      expect(entry).not.toHaveProperty('gaps_total');
    }
    expect(answer.data.notice).toBeUndefined();
    expect(missingFromText(answer)).toEqual([]);
  });
});
