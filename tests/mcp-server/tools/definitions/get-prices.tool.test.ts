/**
 * @fileoverview Prices by zone: the published figures, how zones are compared, and what is said of a price that isn't there.
 * @module tests/mcp-server/tools/definitions/get-prices
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { dataframeDescribe } from '@/mcp-server/tools/definitions/dataframe-describe.tool.js';
import { dataframeQuery } from '@/mcp-server/tools/definitions/dataframe-query.tool.js';
import { getPrices } from '@/mcp-server/tools/definitions/get-prices.tool.js';
import { eicOf, publishedPrices } from '../../../fixtures/published/read-published.js';
import type { SeedSeries } from '../../../helpers/seed-cache.js';
import { missingFromText } from '../../../helpers/surfaces.js';
import { useTools } from '../../../helpers/use-tools.js';

/** Hourly prices of one zone unless `rest` says otherwise. */
function prices(
  area: string,
  start: string,
  values: readonly (number | null)[],
  rest: { currency?: string; item?: string; minutes?: number } = {},
): SeedSeries {
  return {
    column: 'price',
    currency: 'EUR',
    dataset: 'prices',
    item: 'day_ahead',
    minutes: 60,
    ...rest,
    area: eicOf(area),
    start,
    values,
  };
}

const times = (count: number, value: number | null) => Array<number | null>(count).fill(value);
const day = (date: string) => ({ from: date, to: date });
const firstCells = (rows: { area: string; start: string }[]) =>
  rows.map(({ area, start }) => `${start.slice(5, 16)} ${area}`);

describe('published prices', () => {
  const tools = useTools(
    {
      series: [
        ...publishedPrices('prices-2026-07'),
        ...publishedPrices('prices-dk1-2026-07-02'),
        ...publishedPrices('prices-clock-changes'),
        ...publishedPrices('prices-2026-12-19'),
      ],
    },
    { now: '2026-12-24T05:00Z' },
  );

  it('give the mean, extremes and negative intervals of DE-LU on 7 July 2026 (T1)', async () => {
    const answer = await tools.call(getPrices, { areas: ['DE-LU'], ...day('2026-07-07') });
    expect(answer.data).toMatchObject({
      outcome: 'complete',
      window: { from: '2026-07-07', to: '2026-07-07' },
      total_rows: 24,
      summary: [
        {
          area: 'DE_LU',
          auction: 'main',
          currency: 'EUR',
          mean: 72.8,
          min: { value: -3.65, start: '2026-07-07T13:00:00+02:00' },
          max: { value: 129.03, start: '2026-07-07T00:00:00+02:00' },
          intervals: 96,
          negative_intervals: 21,
          negative_hours: 5.25,
        },
      ],
      coverage: [{ interval_minutes: 15, intervals_expected: 96, intervals_present: 96, gaps: [] }],
    });
    expect(answer.text).toContain(
      '| DE_LU | main | EUR | 72.8 | -3.65 at 2026-07-07T13:00:00+02:00 | 129.03 at 2026-07-07T00:00:00+02:00 | 96 | 21 | 5.25 |',
    );
    expect(missingFromText(answer)).toEqual([]);
  });

  it('show the negative quarter-hour that the mean of its hour hides (T4)', async () => {
    const hour = { areas: ['DE-LU'], from: '2026-07-07T11:00+02:00', to: '2026-07-07T12:00+02:00' };
    const base = { area: 'DE_LU', auction: 'main', currency: 'EUR' };
    const start = '2026-07-07T11:00:00+02:00';
    const { data, text } = await tools.call(getPrices, hour);
    expect(data.rows).toEqual([
      { ...base, start, price: 4.92, min: -0.01, max: 18.22, negative_intervals: 1 },
    ]);
    expect(text).toContain(`| DE_LU | main | EUR | ${start} | 4.92 | -0.01 | 18.22 | 1 |`);

    const native = await tools.call(getPrices, { ...hour, resolution: 'native' });
    expect(native.data.rows).toEqual([
      { ...base, start, duration_minutes: 15, price: 18.22 },
      { ...base, start: '2026-07-07T11:15:00+02:00', duration_minutes: 15, price: 1.48 },
      { ...base, start: '2026-07-07T11:30:00+02:00', duration_minutes: 15, price: 0 },
      { ...base, start: '2026-07-07T11:45:00+02:00', duration_minutes: 15, price: -0.01 },
    ]);
  });

  it('join the files of two UTC months for the first day of July (T5)', async () => {
    const { data } = await tools.call(getPrices, {
      areas: ['Germany'],
      ...day('2026-07-01'),
      limit: 0,
    });
    expect(tools.loaded).toEqual(['prices 2026-06', 'prices 2026-07']);
    expect(data.summary).toMatchObject([
      {
        mean: 151.43,
        min: { value: 90.39, start: '2026-07-01T17:00:00+02:00' },
        max: { value: 288.28, start: '2026-07-01T20:45:00+02:00' },
        intervals: 96,
      },
    ]);
  });

  it.each([
    ['main', '2024-10-27', 25, 90.33, 60],
    ['second', '2024-10-27', 100, 74.94, 15],
    ['main', '2019-03-31', 23, 28.63, 60],
    ['second', '2019-03-31', 92, 27.8, 15],
  ])(
    'cover every interval of the %s auction on %s, a clock change (T6, T7)',
    async (auction, date, intervals, mean, minutes) => {
      const { data } = await tools.call(getPrices, { areas: ['DE-LU'], ...day(date), auction });
      expect(data.outcome).toBe('complete');
      expect(data.summary).toMatchObject([{ auction, intervals, mean }]);
      expect(data.coverage).toMatchObject([
        { interval_minutes: minutes, intervals_expected: intervals },
      ]);
    },
  );

  it('keep both hours that start at 02:00 when the clock goes back (T6)', async () => {
    const answer = await tools.call(getPrices, {
      areas: ['DE-LU'],
      from: '2024-10-27T02:00+02:00',
      to: '2024-10-27T03:00+01:00',
    });
    expect(
      answer.data.rows.map(({ price, start }: { price: number; start: string }) => [start, price]),
    ).toEqual([
      ['2024-10-27T02:00:00+02:00', 82.23],
      ['2024-10-27T02:00:00+01:00', 80.43],
    ]);
    // A row over one published interval has no spread to report.
    expect(answer.data.rows[0]).not.toHaveProperty('min');
  });

  it('leave a missing main auction missing and name the second one beside it (historical T8 fixture)', async () => {
    const answer = await tools.call(getPrices, { areas: ['DE-LU', 'AT'], ...day('2026-12-19') });
    const { data, text } = answer;
    expect(data.outcome).toBe('partial');
    expect(data.summary).toMatchObject([{ area: 'AT', auction: 'main', intervals: 96 }]);
    expect(data.rows.every(({ area }: { area: string }) => area === 'AT')).toBe(true);
    expect(data.coverage).toMatchObject([
      {
        area: 'DE_LU',
        outcome: 'missing_upstream',
        intervals_expected: 96,
        intervals_present: 0,
        gaps: [
          {
            start: '2026-12-19T00:00:00+01:00',
            end: '2026-12-20T00:00:00+01:00',
            state: 'missing',
          },
        ],
      },
      { area: 'AT', outcome: 'complete', gaps: [] },
    ]);
    const note =
      'DE_LU has a price from the second auction for 96 intervals in which the main one has none. It is another price and isn\'t filled in here: pass auction "second" to read it.';
    expect(data.notes).toEqual([note]);
    expect(text).toContain(`- ${note}`);
    expect(missingFromText(answer)).toEqual([]);

    // The call the note names.
    const second = await tools.call(getPrices, {
      areas: ['DE-LU'],
      ...day('2026-12-19'),
      auction: 'second',
      limit: 0,
    });
    expect(second.data).toMatchObject({
      outcome: 'complete',
      summary: [{ area: 'DE_LU', auction: 'second', intervals: 96 }],
      notes: [],
    });

    const quarter = { from: '2026-12-19T00:00', to: '2026-12-19T00:15' };
    const one = await tools.call(getPrices, { areas: ['DE-LU'], ...quarter });
    expect(one.data.notes).toEqual([note.replace('96 intervals', '1 interval')]);
  });

  it('are the main ones in Denmark, whose second sequence only repeats them (T9)', async () => {
    const hour = { areas: ['DK1'], from: '2026-07-02T00:00', to: '2026-07-02T01:00' };
    const main = await tools.call(getPrices, { ...hour, resolution: 'native' });
    expect(main.data.rows.map(({ price }: { price: number }) => price)).toEqual([
      167.37, 163.91, 162.09, 151.45,
    ]);
    expect(main.text + JSON.stringify(main.data)).not.toContain('167.369995');

    const second = await tools.call(getPrices, { ...hour, auction: 'second' });
    expect(second.data).toMatchObject({ outcome: 'not_reported', summary: [], total_rows: 0 });
    expect(second.data.notes).toEqual([
      'No second day-ahead auction is published for DK1 in these months. Only Germany-Luxembourg and Austria have one. Leave out auction for the main prices.',
    ]);
  });
});

describe('zones side by side', () => {
  // Market days of 23 December start at 23:00Z on the 22nd, and an hour earlier in Ukraine.
  const tools = useTools(
    {
      series: [
        prices('UA_IPS', '2026-12-22T22:00Z', times(24, 20), { currency: 'UAH' }),
        prices('NO2', '2026-12-22T23:00Z', [...times(48, 30), ...times(48, 95)], { minutes: 15 }),
        prices('FR', '2026-12-22T23:00Z', [...times(12, 50), ...times(12, 70)]),
        prices('DE_LU', '2026-12-22T23:00Z', [...times(23, 40), -20], { item: 'day_ahead:1' }),
        prices('NO1', '2026-12-22T23:00Z', times(24, 99.5)),
        // Bulgaria joined the euro on 1 January 2026.
        prices('BG', '2025-12-30T23:00Z', times(24, 200), { currency: 'BGN' }),
        prices('BG', '2025-12-31T23:00Z', times(24, 110)),
        prices('RO', '2025-12-30T23:00Z', times(48, 130)),
      ],
    },
    { canvas: true, now: '2026-12-24T05:00Z' },
  );
  const yesterday = { from: 'yesterday', to: 'yesterday' };

  it('rank every zone from cheapest to dearest, with no currency ranked against another', async () => {
    const answer = await tools.call(getPrices, { ...yesterday, limit: 0 });
    const { data, text } = answer;
    expect(data.window).toEqual({ from: '2026-12-23', to: '2026-12-23' });
    expect(data.summary).toEqual([
      {
        area: 'DE_LU',
        auction: 'main',
        currency: 'EUR',
        mean: 37.5,
        min: { value: -20, start: '2026-12-23T23:00:00+01:00' },
        max: { value: 40, start: '2026-12-23T00:00:00+01:00' },
        intervals: 24,
        negative_intervals: 1,
        negative_hours: 1,
      },
      expect.objectContaining({
        area: 'FR',
        mean: 60,
        max: { value: 70, start: '2026-12-23T12:00:00+01:00' },
        negative_intervals: 0,
      }),
      expect.objectContaining({ area: 'NO2', mean: 62.5, intervals: 96 }),
      expect.objectContaining({ area: 'NO1', mean: 99.5 }),
      expect.objectContaining({
        area: 'UA_IPS',
        currency: 'UAH',
        mean: 20,
        min: { value: 20, start: '2026-12-23T00:00:00+02:00' },
      }),
    ]);
    expect(data).toMatchObject({ rows: [], total_rows: 120 });
    expect(data).not.toHaveProperty('next_offset');
    expect(data.areas.every(({ input }: { input: unknown }) => input === null)).toBe(true);
    expect(data.notes).toContain(
      'Prices are in EUR, UAH and are not converted. Compare them only within one currency.',
    );
    expect(text).toContain('**rows:** none on this page · **total_rows:** 120');
    expect(missingFromText(answer)).toEqual([]);
  });

  it('include a zone without a price that day as missing, not as an entry of the ranking', async () => {
    const { data } = await tools.call(getPrices, { ...yesterday, limit: 0 });
    const spain = data.coverage.find(({ area }: { area: string }) => area === 'ES');
    expect(spain).toMatchObject({ outcome: 'missing_upstream', newest: null });
    expect(data.outcome).toBe('partial');
  });

  it('give the zones of a country with several', async () => {
    const { data } = await tools.call(getPrices, { areas: ['Norway'], ...yesterday, limit: 0 });
    expect(
      data.areas.map(({ code, input }: { code: string; input: string }) => `${input} ${code}`),
    ).toEqual([
      'Norway NO1',
      'Norway NO2',
      'Norway NO2NSL',
      'Norway NO3',
      'Norway NO4',
      'Norway NO5',
    ]);
    expect(data.summary.map(({ area }: { area: string }) => area)).toEqual(['NO2', 'NO1']);
  });

  it('list rows by time, then in the order the zones were asked for', async () => {
    const { data } = await tools.call(getPrices, {
      areas: ['NO2', 'UA_IPS', 'France'],
      ...yesterday,
      limit: 5,
    });
    // 00:00 in Kyiv is an hour before 00:00 in Brussels.
    expect(firstCells(data.rows)).toEqual([
      '12-23T00:00 UA_IPS',
      '12-23T00:00 NO2',
      '12-23T01:00 UA_IPS',
      '12-23T00:00 FR',
      '12-23T01:00 NO2',
    ]);
  });

  it('page through every row once', async () => {
    const call = { areas: ['NO2', 'FR', 'DE-LU'], ...yesterday };
    const whole = await tools.call(getPrices, { ...call, limit: 1000 });
    expect(whole.data.rows).toHaveLength(72);
    expect(whole.data).not.toHaveProperty('notice');

    const first = await tools.call(getPrices, { ...call, limit: 50 });
    expect(first.data.next_offset).toBe(50);
    expect(first.data.notice).toBe(
      'Rows 1 to 50 of 72. For the next page pass offset 50, from 2026-12-23 and to 2026-12-23, and keep the other arguments.',
    );
    const second = await tools.call(getPrices, {
      ...call,
      ...first.data.window,
      limit: 50,
      offset: first.data.next_offset,
    });
    expect(second.data).not.toHaveProperty('next_offset');
    expect([...first.data.rows, ...second.data.rows]).toEqual(whole.data.rows);
    expect(second.data.summary).toEqual(whole.data.summary);

    const last = await tools.call(getPrices, { ...call, offset: 71 });
    expect(last.data.rows).toEqual([whole.data.rows[71]]);
    const past = await tools.call(getPrices, { ...call, offset: 72 });
    expect(past.data).toMatchObject({ rows: [], total_rows: 72 });
    expect(past.text).toContain('> offset 72 is past the end: there are 72 rows.');
  });

  it('are never averaged over a change of currency', async () => {
    const answer = await tools.call(getPrices, {
      areas: ['BG', 'RO'],
      from: '2025-12-31',
      to: '2026-01-01',
      resolution: 'week',
    });
    const { data } = answer;
    expect(
      data.summary.map(({ area, currency, intervals, mean }: Record<string, unknown>) => [
        area,
        currency,
        mean,
        intervals,
      ]),
    ).toEqual([
      ['BG', 'EUR', 110, 24],
      ['RO', 'EUR', 130, 48],
      ['BG', 'BGN', 200, 24],
    ]);
    // Both days lie in one week, yet Bulgaria has a row for each currency.
    expect(
      data.rows.map(({ area, currency, price, start }: Record<string, unknown>) => [
        area,
        start,
        price,
        currency,
      ]),
    ).toEqual([
      ['BG', '2025-12-31T00:00:00+01:00', 200, 'BGN'],
      ['RO', '2025-12-31T00:00:00+01:00', 130, 'EUR'],
      ['BG', '2026-01-01T00:00:00+01:00', 110, 'EUR'],
    ]);
    expect(data.notes).toEqual([
      'Prices are in BGN, EUR and are not converted. Compare them only within one currency.',
      'BG changed from BGN to EUR at 2026-01-01T00:00:00+01:00, and has figures for each.',
    ]);
    expect(missingFromText(answer)).toEqual([]);
  });

  it('go to a table at published resolution, whatever rows were asked for', async () => {
    const answer = await tools.call(getPrices, {
      areas: ['NO2', 'DE-LU'],
      ...yesterday,
      resolution: 'day',
      limit: 1,
      stage: true,
    });
    const { staged } = answer.data;
    expect(staged.row_count).toBe(120);
    expect(missingFromText(answer)).toEqual([]);

    const described = await tools.call(dataframeDescribe, {});
    expect(described.text).toContain(staged.table);
    const { data } = await tools.call(dataframeQuery, {
      sql: `select * from ${staged.table} where area = 'DE_LU' order by start_utc desc limit 1`,
    });
    expect(data.rows).toEqual([
      {
        start_utc: expect.stringContaining('2026-12-23'),
        start_local: '2026-12-23T23:00:00+01:00',
        duration_minutes: 60,
        area: 'DE_LU',
        auction: 'main',
        currency: 'EUR',
        price: -20,
      },
    ]);
  });

  it.each([
    ['a list in one text', { areas: 'fr, de-lu' }, ['FR', 'DE_LU']],
    ['a name for areas from another source', { zone: 'France' }, ['FR']],
    ['an EIC code', { areas: ['10YFR-RTE------C'] }, ['FR']],
    ['a native name with an accent', { areas: ['Norvège'] }, ['NO2', 'NO1']],
    ['blank texts', { areas: ' ', market: '', auction: '', resolution: '' }, undefined],
  ])('accept %s', async (_what, areas, codes) => {
    const { data, error } = await tools.call(getPrices, { ...yesterday, ...areas, limit: 0 });
    expect(error).toBeUndefined();
    const found = data.summary.map(({ area }: { area: string }) => area);
    expect(found.sort()).toEqual((codes ?? ['DE_LU', 'FR', 'NO2', 'NO1', 'UA_IPS']).sort());
  });

  it.each(['date', 'day', 'to'])('read %s alone as that one day', async (name) => {
    const { data } = await tools.call(getPrices, { areas: ['FR'], [name]: '2026-12-23', limit: 0 });
    expect(data.window).toEqual({ from: '2026-12-23', to: '2026-12-23' });
    expect(data.summary).toMatchObject([{ mean: 60 }]);
  });

  it.each([
    ['coupled', 'main'],
    ['SDAC', 'main'],
    ['EXAA', 'second'],
  ])('know the auction called %s', async (name, auction) => {
    const { data } = await tools.call(getPrices, { ...yesterday, areas: ['FR'], auction: name });
    expect(data.outcome).toBe(auction === 'main' ? 'complete' : 'not_reported');
  });
});

describe('the auctions beside the main one', () => {
  // 1 to 24 December in quarter-hours of UTC; the day starts at 23:00Z the day before.
  const dayStart = '2026-12-22T23:00Z';
  const tools = useTools(
    {
      series: [
        prices('DE_LU', dayStart, times(24, 40), { item: 'day_ahead:1' }),
        prices('DE_LU', dayStart, times(24, 41), { item: 'day_ahead:2' }),
        prices('AT', dayStart, times(24, 50), { item: 'day_ahead:1' }),
        prices('AT', dayStart, times(24, 51), { item: 'day_ahead:2' }),
        prices('DK1', dayStart, times(24, 60.01), { item: 'day_ahead:2' }),
        prices('PL', dayStart, times(24, 70), { item: 'intraday:1' }),
        prices('PL', dayStart, [...times(20, 72), ...times(4, null)], {
          item: 'intraday:2',
        }),
        prices('PL', '2026-12-23T11:00Z', times(12, 77), { item: 'intraday:3' }),
        // The zone that ended with September 2018 had the main price, and Austria's code the second.
        prices('DE_AT_LU', '2018-09-28T22:00Z', times(48, 44), { item: 'day_ahead:1' }),
        prices('AT', '2018-09-28T22:00Z', times(48, 45), { item: 'day_ahead:2' }),
        prices('AT', '2018-09-30T22:00Z', times(48, 55), { item: 'day_ahead:1' }),
        prices('AT', '2018-09-30T22:00Z', times(48, 56), { item: 'day_ahead:2' }),
        prices('DE_LU', '2018-09-30T22:00Z', times(48, 53), { item: 'day_ahead:1' }),
      ],
    },
    { now: '2026-12-24T05:00Z' },
  );
  const listOf = (data: { summary: { area: string; auction: string; mean: number }[] }) =>
    data.summary.map(({ area, auction, mean }) => `${area} ${auction} ${mean}`);

  it('name the two zones with a second auction when no area is given', async () => {
    const { data } = await tools.call(getPrices, { ...day('2026-12-23'), auction: 'second' });
    expect(listOf(data)).toEqual(['DE_LU second 41', 'AT second 51']);
    expect(data.outcome).toBe('complete');
    expect(data.areas.map(({ input }: { input: unknown }) => input)).toEqual([null, null]);
  });

  it('list the intraday auctions of the zones that have them', async () => {
    const answer = await tools.call(getPrices, { ...day('2026-12-23'), market: 'intraday' });
    expect(listOf(answer.data)).toEqual([
      'PL intraday_1 70',
      'PL intraday_2 72',
      'PL intraday_3 77',
    ]);
    expect(answer.data.notes).toEqual([
      'intraday_3 covers only the hours from noon to midnight, so its mean, minimum and maximum are not comparable with those of the other auctions.',
      'Coverage counts an interval that any intraday auction priced. These auctions priced fewer of them: PL intraday_2 (20 of 24).',
    ]);
    expect(answer.data.coverage).toMatchObject([{ area: 'PL', intervals_present: 24 }]);
    expect(missingFromText(answer)).toEqual([]);
  });

  it('say which named zones have no intraday prices, and that auction does not apply to them', async () => {
    const { data } = await tools.call(getPrices, {
      ...day('2026-12-23'),
      areas: ['PL', 'AT'],
      market: 'intraday',
      auction: 'second',
      limit: 0,
    });
    expect(data.notes.slice(0, 2)).toEqual([
      'auction applies to day-ahead prices only and was not used.',
      'No intraday auction prices are published for AT in these months. Leave out market for the day-ahead prices, or leave out areas for the zones that have intraday ones.',
    ]);
    expect(data.coverage).toMatchObject([
      { area: 'PL', outcome: 'complete' },
      { area: 'AT', outcome: 'not_reported', intervals_expected: 0 },
    ]);
  });

  it('cover Germany on both sides of 1 October 2018, when its zone was split', async () => {
    const window = { from: '2018-09-30', to: '2018-10-01' };
    const answer = await tools.call(getPrices, { areas: ['Germany'], ...window });
    const { data } = answer;
    expect(listOf(data)).toEqual(['DE_AT_LU main 44', 'DE_LU main 53']);
    expect(data.outcome).toBe('complete');
    expect(data.coverage).toMatchObject([
      { area: 'DE_LU', intervals_expected: 24, intervals_present: 24 },
      { area: 'DE_AT_LU', intervals_expected: 24, intervals_present: 24 },
    ]);
    expect(firstCells(data.rows.slice(23, 25))).toEqual([
      '09-30T23:00 DE_AT_LU',
      '10-01T00:00 DE_LU',
    ]);
    expect(data.notes).toEqual(
      expect.arrayContaining([
        'DE_LU (Germany-Luxembourg) has data for "Day-ahead and intraday prices" only from 2018-10-01.',
        'DE_AT_LU (Germany-Austria-Luxembourg) has data for "Day-ahead and intraday prices" only until 2018-09-30.',
      ]),
    );
    expect(missingFromText(answer)).toEqual([]);
  });

  it('say for a zone asked for by its code which dates it covers and how to get the others', async () => {
    const window = { from: '2018-09-30', to: '2018-10-01' };
    const { data } = await tools.call(getPrices, { areas: ['DE-LU'], ...window, limit: 0 });
    expect(listOf(data)).toEqual(['DE_LU main 53']);
    expect(data.notes).toEqual([
      'DE_LU (Germany-Luxembourg) has data for "Day-ahead and intraday prices" only from 2018-10-01.',
      'For other dates ask for "Germany".',
    ]);
    // A window wholly before the zone existed.
    const before = await tools.call(getPrices, { areas: ['DE-LU'], ...day('2018-09-29') });
    expect(before.data).toMatchObject({ outcome: 'not_reported', summary: [], rows: [] });
    expect(before.data.notes).toContain('For other dates ask for "Germany".');
  });

  it('read the second auction under Austria before October 2018, where it was filed', async () => {
    const { data } = await tools.call(getPrices, {
      areas: ['Austria'],
      from: '2018-09-29',
      to: '2018-10-02',
      auction: 'second',
      resolution: 'day',
    });
    expect(
      data.rows.map(({ area, price, start }: Record<string, string>) => [area, start, price]),
    ).toEqual([
      ['AT', '2018-09-29T00:00:00+02:00', 45],
      ['AT', '2018-09-30T00:00:00+02:00', 45],
      ['AT', '2018-10-01T00:00:00+02:00', 56],
      ['AT', '2018-10-02T00:00:00+02:00', 56],
    ]);
  });
});

describe('days on both sides of the change to quarter-hours', () => {
  // Three hours below 0 on 30 September, and eight quarter-hours, two hours, on 1 October.
  const tools = useTools(
    {
      series: [
        prices('DE_LU', '2025-09-29T22:00Z', [...times(21, 50), ...times(3, -5)]),
        prices('DE_LU', '2025-09-30T22:00Z', [...times(88, 50), ...times(8, -5)], { minutes: 15 }),
      ],
    },
    { now: '2026-12-24T05:00Z' },
  );
  const window = { areas: ['DE-LU'], from: '2025-09-30', to: '2025-10-01' };

  it('give the hours below 0 beside the intervals, whose length changed', async () => {
    const answer = await tools.call(getPrices, { ...window, resolution: 'day' });
    expect(answer.data.rows).toMatchObject([
      { start: '2025-09-30T00:00:00+02:00', negative_intervals: 3, negative_hours: 3 },
      { start: '2025-10-01T00:00:00+02:00', negative_intervals: 8, negative_hours: 2 },
    ]);
    expect(missingFromText(answer)).toEqual([]);
  });

  it('leave them out of rows by the hour', async () => {
    const { data } = await tools.call(getPrices, { ...window, resolution: 'hour' });
    expect(data.rows.at(-1)).toMatchObject({ negative_intervals: 4 });
    expect(data.rows.at(-1)).not.toHaveProperty('negative_hours');
  });
});

describe('the newest market day', () => {
  const seed = {
    series: [
      // Published for the 25th already.
      prices('DE_LU', '2026-12-23T23:00Z', [...times(24, 80), ...times(24, 90)]),
      prices('FR', '2026-12-23T23:00Z', times(24, 60)),
      prices('NL', '2026-12-23T23:00Z', times(24, 70)),
      prices('MD', '2026-12-14T22:00Z', times(48, 100)),
    ],
  };

  describe('before the prices for tomorrow are due', () => {
    // 14:59 in Brussels; they are due at 15:00.
    const tools = useTools(seed, { now: '2026-12-24T13:59Z' });

    it('is the one that at least half of the zones have reached', async () => {
      const three = await tools.call(getPrices, { areas: ['DE-LU', 'FR', 'NL'], limit: 0 });
      expect(three.data.window).toEqual({ from: '2026-12-24', to: '2026-12-24' });
      expect(three.data.outcome).toBe('complete');
      expect(three.data.summary.map(({ mean }: { mean: number }) => mean)).toEqual([60, 70, 80]);

      const two = await tools.call(getPrices, { areas: ['DE-LU', 'FR'], limit: 0 });
      expect(two.data.window).toEqual({ from: '2026-12-25', to: '2026-12-25' });
      expect(two.data.outcome).toBe('partial');
      expect(two.data.coverage).toMatchObject([
        { area: 'DE_LU', outcome: 'complete' },
        { area: 'FR', outcome: 'not_yet_published', gaps: [{ state: 'not_yet_published' }] },
      ]);
    });

    it('is tomorrow for a zone that has published it', async () => {
      const { data } = await tools.call(getPrices, { areas: ['DE-LU'], ...day('tomorrow') });
      expect(data).toMatchObject({
        outcome: 'complete',
        window: { from: '2026-12-25', to: '2026-12-25' },
        summary: [{ mean: 90 }],
      });
    });

    it('answers that tomorrow is not published yet, and when it will be', async () => {
      const answer = await tools.call(getPrices, { areas: ['FR'], ...day('tomorrow') });
      expect(answer.data).toMatchObject({ outcome: 'not_yet_published', summary: [], rows: [] });
      expect(answer.data.notes).toEqual([
        'Some prices are not published yet. When to expect them: Day-ahead prices by 15:00 Brussels time on the day before delivery; intraday prices by 13:00 on the day itself.',
      ]);
      expect(missingFromText(answer)).toEqual([]);
    });
  });

  describe('once the prices for tomorrow are due', () => {
    const tools = useTools(seed, { now: '2026-12-24T14:01Z' });

    it('answers that tomorrow is missing', async () => {
      const { data } = await tools.call(getPrices, { areas: ['FR'], ...day('tomorrow') });
      expect(data.outcome).toBe('missing_upstream');
      expect(data.notes).toEqual([]);
    });

    it('comes with the age of a zone that has fallen behind', async () => {
      const { data } = await tools.call(getPrices, { areas: ['FR', 'NL', 'MD'], limit: 0 });
      expect(data.window).toEqual({ from: '2026-12-24', to: '2026-12-24' });
      expect(data.notes).toContain(
        'Newer values are overdue. The newest published interval starts at: France 2026-12-24T23:00:00+01:00, Netherlands 2026-12-24T23:00:00+01:00, Moldova 2026-12-16T23:00:00+02:00.',
      );
      expect(data.coverage[2]).toMatchObject({
        area: 'MD',
        outcome: 'missing_upstream',
        newest: '2026-12-16T23:00:00+02:00',
      });
    });

    it('is asked for with a start of its own when nothing recent is published', async () => {
      const { data } = await tools.call(getPrices, { areas: ['ES'] });
      expect(data.outcome).toBe('missing_upstream');
      expect(data.notes).toContain('Nothing recent is published for ES. Ask for an earlier time.');
    });
  });
});

describe('a change of price interval', () => {
  const tools = useTools(
    {
      series: [
        prices('DE_LU', '2025-09-30T21:00Z', [100]),
        prices('DE_LU', '2025-09-30T22:00Z', [0, null, 40, 80], { minutes: 15 }),
      ],
    },
    { canvas: true, now: '2026-12-24T05:00Z' },
  );
  const window = { areas: ['DE-LU'], from: '2025-09-30T21:30Z', to: '2025-09-30T22:50Z' };

  it('clips each hour and excludes a missing quarter from the mean', async () => {
    const { data } = await tools.call(getPrices, { ...window, resolution: 'hour' });
    const base = { area: 'DE_LU', auction: 'main', currency: 'EUR' };
    expect(data.rows).toEqual([
      { ...base, start: '2025-09-30T23:30:00+02:00', price: 100 },
      {
        ...base,
        start: '2025-10-01T00:00:00+02:00',
        price: 28.57,
        min: 0,
        max: 80,
        negative_intervals: 0,
        unreported_intervals: 1,
      },
    ]);
    expect(data.summary).toMatchObject([{ mean: 61.54, intervals: 4 }]);
    expect(data.coverage).toMatchObject([{ intervals_present: 4, intervals_expected: 5 }]);
  });

  it('keeps the clipped minutes across a gap and stages all native rows without a preview', async () => {
    const native = await tools.call(getPrices, { ...window, resolution: 'native' });
    expect(native.data.rows).toMatchObject([
      { duration_minutes: 30, price: 100 },
      { duration_minutes: 15, price: 0 },
      { duration_minutes: 15, price: 40 },
      { duration_minutes: 5, price: 80 },
    ]);
    expect(native.text).toContain('duration_minutes');
    expect(missingFromText(native)).toEqual([]);
    const { data } = await tools.call(getPrices, {
      ...window,
      resolution: 'day',
      stage: true,
      limit: 0,
    });
    expect(data.rows).toEqual([]);
    expect(data.staged.row_count).toBe(4);
    const result = await tools.call(dataframeQuery, {
      sql: `select round(weighted_avg(price, duration_minutes), 2) as weighted_price from ${data.staged.table}`,
    });
    expect(result.data.rows).toEqual([{ weighted_price: 61.54 }]);
    expect(result.text).toContain('61.54');
  });
});

describe('limits', () => {
  // 7,104 quarter-hours: 74 days from 1 September 2025.
  const tools = useTools(
    {
      series: [
        prices(
          'FR',
          '2025-08-31T22:00Z',
          Array.from({ length: 7104 }, (_, i) => i),
          { minutes: 15 },
        ),
      ],
    },
    { now: '2026-12-24T05:00Z' },
  );
  const call = {
    areas: ['FR'],
    from: '2025-08-31T22:00Z',
    to: '2025-11-13T22:00Z',
    resolution: 'native',
  };
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('are 7,000 rows, to which a larger limit is lowered', async () => {
    vi.stubEnv('EUROGRID_CLAMP_LIMITS', 'true');
    const at = await tools.call(getPrices, { ...call, limit: 7000 });
    expect(at.data.rows).toHaveLength(7000);
    expect(at.data.notice).not.toContain('lowered');

    const past = await tools.call(getPrices, { ...call, limit: 7001 });
    expect(past.data.rows).toHaveLength(7000);
    expect(past.data.next_offset).toBe(7000);
    expect(past.data.notice).toContain(
      'limit 7001 was lowered to 7000, the most rows this call returns.',
    );
  });

  it('refuse a larger limit where the operator turned lowering off', async () => {
    vi.stubEnv('EUROGRID_CLAMP_LIMITS', 'false');
    const past = await tools.call(getPrices, { ...call, limit: 7001 });
    expect(past.error?.reason).toBe('invalid_arguments');
    expect(past.error?.message).toContain('7000');
    const at = await tools.call(getPrices, { ...call, limit: 7000 });
    expect(at.data.rows).toHaveLength(7000);
  });

  it('are 100 rows when none is given', async () => {
    const { data } = await tools.call(getPrices, call);
    expect(data.rows).toHaveLength(100);
  });

  it('are 366 days, past which the hint names two windows that work', async () => {
    const longest = { areas: ['FR'], from: '2024-11-13', to: '2025-11-13', limit: 0 };
    const at = await tools.call(getPrices, longest);
    expect(at.error).toBeUndefined();

    const past = await tools.call(getPrices, { ...longest, from: '2024-11-12' });
    expect(past.error).toEqual({
      reason: 'window_too_long',
      message:
        'The window from 2024-11-12 to 2025-11-13 is 367 days long. One call reads at most 366.',
      hint: 'Split the window into consecutive calls of at most 366 days. The first two are from 2024-11-12 to 2025-11-12, then from 2025-11-13 to 2025-11-13.',
    });
    expect(past.text).toContain('The first two are from 2024-11-12 to 2025-11-12');
    const halves = [
      await tools.call(getPrices, { ...longest, from: '2024-11-12', to: '2025-11-12' }),
      await tools.call(getPrices, { ...longest, from: '2025-11-13', to: '2025-11-13' }),
    ];
    // The published quarter-hours end at 23:00 on the 13th.
    expect(halves.map(({ data }) => data.summary[0].intervals)).toEqual([7104 - 92, 92]);
  });
});

describe('gaps_limit wiring', () => {
  // 5 alternating missing gaps plus a second-auction price in one gap, and a not-yet-published trailing gap.
  const values = [10, null, 12, null, 14, null, 16, null, 18, null, 20, ...times(13, 22)];
  const gapTools = useTools(
    {
      series: [
        prices('DE_LU', '2026-12-23T23:00Z', values),
        prices('DE_LU', '2026-12-23T23:00Z', [10, 99, ...times(22, null)], { item: 'day_ahead:2' }),
        // 2026-12-26 is not yet published at now = 2026-12-24T05:00Z.
      ],
    },
    { now: '2026-12-24T05:00Z' },
  );

  it('cuts gaps with gaps_limit, composes gapsNotice with paging, and preserves second-auction and future notes', async () => {
    const answer = await gapTools.call(getPrices, {
      areas: ['DE-LU'],
      from: '2026-12-24',
      to: '2026-12-26',
      limit: 5,
      gaps_limit: 2,
    });
    expect(answer.data.coverage[0].gaps).toHaveLength(2);
    expect(answer.data.coverage[0].gaps_total).toBe(6);
    expect(answer.data.notice).toContain('For the next page pass offset 5');
    expect(answer.data.notice).toContain(
      'Coverage lists 2 of 6 gaps. For all of them, pass gaps_limit 6.',
    );
    // Domain notes still inspect all uncut gaps.
    expect(answer.data.notes.join('\n')).toContain('price from the second auction for 1 interval');
    expect(answer.data.notes.join('\n')).toContain('Some prices are not published yet.');
    expect(missingFromText(answer)).toEqual([]);

    const zero = await gapTools.call(getPrices, {
      areas: ['DE-LU'],
      from: '2026-12-24',
      to: '2026-12-26',
      limit: 0,
      gaps_limit: 0,
    });
    expect(zero.data.coverage[0].gaps).toEqual([]);
    expect(zero.data.coverage[0].gaps_total).toBe(6);
    expect(zero.data.notes.join('\n')).toContain('price from the second auction for 1 interval');
    expect(zero.data.notes.join('\n')).toContain('Some prices are not published yet.');
    expect(missingFromText(zero)).toEqual([]);
  });
});
