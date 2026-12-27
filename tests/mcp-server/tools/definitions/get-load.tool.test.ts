/**
 * @fileoverview Measured load beside its day-ahead forecast, how far the forecast was off, and the ranges published for the
 * weeks, months and year ahead.
 * @module tests/mcp-server/tools/definitions/get-load
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { dataframeQuery } from '@/mcp-server/tools/definitions/dataframe-query.tool.js';
import { getLoad } from '@/mcp-server/tools/definitions/get-load.tool.js';
import type { LoadRange } from '@/services/types.js';
import { eicOf } from '../../../fixtures/published/read-published.js';
import type { SeedSeries } from '../../../helpers/seed-cache.js';
import { missingFromText } from '../../../helpers/surfaces.js';
import { useTools } from '../../../helpers/use-tools.js';
import { sec } from '../../../services/series/series-of.js';

const times = (count: number, value: number | null) => Array<number | null>(count).fill(value);

/** Values of one area, hourly unless said otherwise. */
function load(
  dataset: 'load' | 'load_forecast',
  area: string,
  start: string,
  values: readonly (number | null)[],
  minutes = 60,
): SeedSeries {
  return { area: eicOf(area), column: 'load', dataset, minutes, start, values };
}

const range = (
  area: string,
  horizon: 'month_ahead' | 'week_ahead' | 'year_ahead',
  start: string,
  minMw: number | null,
  maxMw: number | null,
): LoadRange => ({
  area: eicOf(area),
  horizon,
  maxMw,
  minMw,
  resolution: horizon === 'week_ahead' ? 'P1D' : 'P7D',
  start: sec(start),
});

describe('Danish country and control-area load', () => {
  const from = '2026-12-10T00:00Z';
  const tools = useTools(
    {
      series: ['10Y1001A1001A65H', '10Y1001A1001A796'].map((area) => ({
        area,
        column: 'load',
        dataset: 'load',
        minutes: 60,
        start: from,
        values: [0],
      })),
    },
    { canvas: true, now: '2026-12-24T05:00Z' },
  );

  it('keeps both series distinct in zero notes and joins', async () => {
    const answer = await tools.call(getLoad, {
      areas: ['CTY|DK', 'CTA|DK'],
      from,
      to: '2026-12-10T01:00Z',
      resolution: 'native',
      stage: true,
    });
    expect(answer.data.rows).toMatchObject([{ area: 'DK' }, { area: 'DK_CTA' }]);
    expect(answer.data.notes.join(' ')).toContain('DK_CTA');
    expect(missingFromText(answer)).toEqual([]);
    const { table } = answer.data.staged;
    const joined = await tools.call(dataframeQuery, {
      sql: `SELECT count(*) AS pairs FROM ${table} a JOIN ${table} b USING (area, start_utc)`,
    });
    expect(joined.data.rows).toEqual([{ pairs: '2' }]);
  });
});

describe('load beside its forecast', () => {
  // Load is published up to 04:00Z on 24 December, and the forecast to the end of that day in Central Europe.
  const START = '2026-12-23T04:00Z';
  const tools = useTools(
    {
      series: [
        load('load', 'FR', '2026-12-22T23:00Z', times(5, 48000)),
        load('load', 'FR', START, [...times(12, 50000), ...times(12, 62000)]),
        load('load_forecast', 'FR', '2026-12-22T23:00Z', times(48, 51000)),
        // Four quarter-hours around each hourly forecast.
        load('load', 'BE', START, Array.from({ length: 24 }, () => [90, 110, 80, 120]).flat(), 15),
        load('load_forecast', 'BE', START, times(24, 101)),
        load('load', 'ES', START, times(24, 30000)),
        load('load_forecast', 'ES', START, [...times(3, 30000), 37000, 28000, ...times(19, 30000)]),
        load('load', 'DE', '2018-09-29T22:00Z', times(72, 60000)),
        load('load', 'DE_LU', '2018-09-30T22:00Z', times(48, 61000)),
        load('load_forecast', 'DE_LU', '2018-09-30T22:00Z', times(48, 61500)),
        load('load', 'UK', '2021-06-13T23:00Z', times(24, 28000)),
      ],
    },
    { canvas: true, now: '2026-12-24T05:00Z' },
  );

  it('covers the last 24 published hours, with energy, extremes and the error of the forecast', async () => {
    const answer = await tools.call(getLoad, { areas: ['France'] });
    const { data } = answer;
    expect(data).toMatchObject({
      outcome: 'complete',
      window: { from: '2026-12-23T05:00:00+01:00', to: '2026-12-24T05:00:00+01:00' },
      total_rows: 24,
    });
    // 12 h × 50,000 and 12 h × 62,000 against 51,000: off by -1,000 and then by 11,000.
    expect(data.summary).toEqual([
      {
        area: 'FR',
        energy_mwh: 1344000,
        mean_mw: 56000,
        peak: { value: 62000, start: '2026-12-23T17:00:00+01:00' },
        low: { value: 50000, start: '2026-12-23T05:00:00+01:00' },
        forecast: {
          mean_mw: 51000,
          peak: { value: 51000, start: '2026-12-23T05:00:00+01:00' },
          low: { value: 51000, start: '2026-12-23T05:00:00+01:00' },
          mean_error_mw: 5000,
          mean_absolute_error_mw: 6000,
          largest_error: { value: 11000, start: '2026-12-23T17:00:00+01:00' },
        },
      },
    ]);
    expect(data.rows.slice(11, 13)).toEqual([
      {
        area: 'FR',
        start: '2026-12-23T16:00:00+01:00',
        load_mw: 50000,
        forecast_mw: 51000,
        error_mw: -1000,
      },
      {
        area: 'FR',
        start: '2026-12-23T17:00:00+01:00',
        load_mw: 62000,
        forecast_mw: 51000,
        error_mw: 11000,
      },
    ]);
    expect(answer.text).toContain('| FR | 2026-12-23T16:00:00+01:00 | 50000 | 51000 | -1000 |');
    expect(missingFromText(answer)).toEqual([]);
  });

  it('keeps the sign of the largest error when less was used than forecast', async () => {
    const { data } = await tools.call(getLoad, { areas: ['ES'], limit: 0 });
    // Once 7,000 below and once 2,000 above the forecast.
    expect(data.summary[0].forecast).toMatchObject({
      mean_error_mw: -208.3,
      mean_absolute_error_mw: 375,
      largest_error: { value: -7000, start: '2026-12-23T08:00:00+01:00' },
    });
  });

  it('holds quarter-hours of load against an hourly forecast by the hour', async () => {
    const answer = await tools.call(getLoad, { areas: ['BE'], limit: 1 });
    // The mean of every hour is 100. By the quarter-hour the errors would average 15.
    expect(answer.data.summary[0]).toMatchObject({
      peak: { value: 120, start: '2026-12-23T05:45:00+01:00' },
      low: { value: 80, start: '2026-12-23T05:30:00+01:00' },
      forecast: { mean_error_mw: -1, mean_absolute_error_mw: 1 },
    });
    expect(answer.data.rows).toMatchObject([{ load_mw: 100, forecast_mw: 101, error_mw: -1 }]);
    const native = await tools.call(getLoad, { areas: ['BE'], limit: 1, resolution: 'native' });
    expect(native.data.total_rows).toBe(96);
    expect(native.data.rows).toMatchObject([
      { duration_minutes: 15, load_mw: 90, forecast_mw: 101, error_mw: -11 },
    ]);
    expect(native.text).toContain('duration_minutes');
  });

  it('has the forecast alone for the hours still to come', async () => {
    const answer = await tools.call(getLoad, {
      areas: ['FR'],
      from: 'today',
      to: 'today',
      resolution: 'day',
    });
    const { data } = answer;
    expect(data.window).toEqual({ from: '2026-12-24', to: '2026-12-24' });
    expect(data.outcome).toBe('partial');
    expect(data.coverage).toEqual([
      {
        area: 'FR',
        dataset: 'load',
        outcome: 'partial',
        interval_minutes: 60,
        intervals_expected: 24,
        intervals_present: 5,
        newest: '2026-12-24T04:00:00+01:00',
        gaps: [
          {
            start: '2026-12-24T05:00:00+01:00',
            end: '2026-12-25T00:00:00+01:00',
            state: 'not_yet_published',
          },
        ],
      },
      expect.objectContaining({ dataset: 'load_forecast', outcome: 'complete' }),
    ]);
    // Load and error are over the five hours that have a value, the forecast over the whole day.
    expect(data.rows).toEqual([
      {
        area: 'FR',
        start: '2026-12-24T00:00:00+01:00',
        load_mw: 62000,
        energy_mwh: 310000,
        forecast_mw: 51000,
        error_mw: 11000,
        unreported_intervals: 19,
      },
    ]);
    expect(data.summary[0]).toMatchObject({ energy_mwh: 310000, unreported_intervals: 19 });
    expect(missingFromText(answer)).toEqual([]);

    const evening = await tools.call(getLoad, {
      areas: ['FR'],
      from: '2026-12-24T20:00',
      to: '2026-12-24T21:00',
    });
    expect(evening.data.rows).toEqual([
      { area: 'FR', start: '2026-12-24T20:00:00+01:00', forecast_mw: 51000 },
    ]);
    expect(evening.data.summary[0]).not.toHaveProperty('energy_mwh');
  });

  it('reads Germany as one country across 1 October 2018, when its price zone changed', async () => {
    const window = { from: '2018-09-30', to: '2018-10-01', limit: 0 };
    const { data } = await tools.call(getLoad, { areas: ['Germany'], ...window });
    expect(data.areas).toMatchObject([{ code: 'DE', area_type: 'country' }]);
    expect(data.summary).toMatchObject([{ area: 'DE', energy_mwh: 2880000 }]);
    expect(data.notes.join()).not.toContain('only from');
  });

  it('says for DE-LU by its code which dates it covers and how to get the others', async () => {
    const window = { from: '2018-09-30', to: '2018-10-01', limit: 0 };
    const answer = await tools.call(getLoad, { areas: ['DE-LU'], ...window });
    expect(answer.data.coverage).toMatchObject([
      { dataset: 'load', outcome: 'complete', intervals_expected: 24 },
      { dataset: 'load_forecast', outcome: 'complete', intervals_expected: 24 },
    ]);
    expect(answer.data.summary).toMatchObject([{ area: 'DE_LU', mean_mw: 61000 }]);
    expect(answer.data.notes).toEqual([
      'DE_LU (Germany-Luxembourg) has data for "Actual total load" only from 2018-10-01.',
      'For other dates ask for "Germany".',
    ]);
    expect(missingFromText(answer)).toEqual([]);
  });

  it('says that a country publishes no forecast, and lists no coverage for it', async () => {
    const { data } = await tools.call(getLoad, {
      areas: ['United Kingdom'],
      from: '2021-06-14',
      to: '2021-06-14',
      limit: 0,
    });
    expect(data.outcome).toBe('complete');
    expect(data.coverage).toMatchObject([{ area: 'UK', dataset: 'load', outcome: 'complete' }]);
    expect(data.notes).toContain('No day-ahead load forecast is published for UK.');
    expect(data.summary[0]).not.toHaveProperty('forecast');
  });

  it('covers every country when no area is given, each once', async () => {
    const { data } = await tools.call(getLoad, { limit: 0 });
    const codes = data.areas.map(({ code }: { code: string }) => code);
    expect(codes).toEqual(expect.arrayContaining(['DE', 'FR', 'BE', 'ES', 'NO', 'IT']));
    expect(codes).not.toContain('DE_LU');
    expect(codes).not.toContain('NO1');
    expect(
      data.areas.every(({ area_type }: { area_type: string }) => area_type === 'country'),
    ).toBe(true);
    expect(data.summary.map(({ area }: { area: string }) => area).sort()).toEqual([
      'BE',
      'ES',
      'FR',
    ]);
  });

  it('pages through every row once', async () => {
    const areas = ['ES', 'FR'];
    const whole = await tools.call(getLoad, { areas, limit: 48 });
    expect(whole.data.rows).toHaveLength(48);
    expect(whole.data).not.toHaveProperty('next_offset');
    expect(whole.data.rows.slice(0, 3)).toMatchObject([
      { area: 'ES', start: '2026-12-23T05:00:00+01:00' },
      { area: 'FR', start: '2026-12-23T05:00:00+01:00' },
      { area: 'ES', start: '2026-12-23T06:00:00+01:00' },
    ]);
    const first = await tools.call(getLoad, { areas, limit: 47 });
    expect(first.data.next_offset).toBe(47);
    const second = await tools.call(getLoad, { areas, ...first.data.window, offset: 47 });
    expect([...first.data.rows, ...second.data.rows]).toEqual(whole.data.rows);
    const past = await tools.call(getLoad, { areas, offset: 48 });
    expect(past.data.notice).toBe('offset 48 is past the end: there are 48 rows.');
  });

  it('goes to a table at published resolution', async () => {
    const answer = await tools.call(getLoad, {
      areas: ['BE'],
      resolution: 'day',
      limit: 0,
      stage: true,
    });
    expect(answer.data.staged.row_count).toBe(96);
    expect(missingFromText(answer)).toEqual([]);
    const { data } = await tools.call(dataframeQuery, {
      sql: `select * exclude (start_utc) from ${answer.data.staged.table} order by start_utc limit 1 offset 1`,
    });
    expect(data.rows).toEqual([
      {
        start_local: '2026-12-23T05:15:00+01:00',
        duration_minutes: 15,
        area: 'BE',
        load_mw: 110,
        forecast_mw: 101,
        error_mw: 9,
      },
    ]);
  });

  it('accepts names and dates as other tools write them', async () => {
    const { data } = await tools.call(getLoad, {
      countries: 'FRANCE, belgium',
      date: '2026-12-23',
      horizon: 'Day Ahead',
      limit: '0',
    });
    expect(data.areas.map(({ code }: { code: string }) => code)).toEqual(['FR', 'BE']);
    expect(data.window).toEqual({ from: '2026-12-23', to: '2026-12-23' });
    expect(data.rows).toEqual([]);
  });
});

describe('the ranges forecast for longer horizons', () => {
  const tools = useTools(
    {
      loadRanges: [
        range('FR', 'week_ahead', '2026-12-22T23:00Z', 44000, 72000),
        range('FR', 'week_ahead', '2026-12-23T23:00Z', 45000, 60000),
        range('FR', 'week_ahead', '2026-12-24T23:00Z', 41000, 55000),
        range('FR', 'week_ahead', '2026-12-25T23:00Z', null, 56000),
        range('FR', 'week_ahead', '2026-12-26T23:00Z', 43000, 61000),
        // Finland is an hour ahead.
        range('FI', 'week_ahead', '2026-12-23T22:00Z', 9000, 12000),
        range('FI', 'week_ahead', '2026-12-24T22:00Z', 9500, 12500),
        // Weeks from Monday 21 December on.
        range('FR', 'month_ahead', '2026-12-20T23:00Z', 40000, 70000),
        range('FR', 'month_ahead', '2026-12-27T23:00Z', 42000, 71000),
        range('FR', 'month_ahead', '2027-01-03T23:00Z', 47000, 80000),
        range('FR', 'year_ahead', '2026-03-29T22:00Z', 35000, 65000),
        range('FR', 'year_ahead', '2026-07-05T22:00Z', 33000, 52000),
        range('BE', 'year_ahead', '2026-12-27T23:00Z', 7000, 13000),
        range('BE', 'year_ahead', '2027-11-28T23:00Z', 7500, 12500),
        range('BE', 'year_ahead', '2027-12-19T23:00Z', 7100, 12100),
      ],
    },
    { canvas: true, now: '2026-12-24T05:00Z' },
  );

  it('are listed by day for the week ahead, from today to the last one published', async () => {
    const answer = await tools.call(getLoad, { areas: ['FR'], horizon: 'week_ahead' });
    const { data } = answer;
    expect(data.window).toEqual({ from: '2026-12-24', to: '2026-12-27' });
    const day = (start: number, min_mw: number, max_mw: number) => ({
      area: 'FR',
      start: `2026-12-${start}T00:00:00+01:00`,
      end: `2026-12-${start + 1}T00:00:00+01:00`,
      min_mw,
      max_mw,
    });
    expect(data.rows).toEqual([
      day(24, 45000, 60000),
      day(25, 41000, 55000),
      day(27, 43000, 61000),
    ]);
    expect(data.summary).toEqual([
      {
        area: 'FR',
        peak: { value: 61000, start: '2026-12-27T00:00:00+01:00' },
        low: { value: 41000, start: '2026-12-25T00:00:00+01:00' },
      },
    ]);
    // The range without a minimum isn't one.
    expect(data.coverage).toMatchObject([
      {
        dataset: 'load_forecast_long',
        outcome: 'partial',
        interval_minutes: 1440,
        intervals_expected: 4,
        intervals_present: 3,
        gaps: [{ start: '2026-12-26T00:00:00+01:00', end: '2026-12-27T00:00:00+01:00' }],
      },
    ]);
    expect(answer.text).toContain(
      '| FR | 2026-12-24T00:00:00+01:00 | 2026-12-25T00:00:00+01:00 | 45000 | 60000 |',
    );
    expect(missingFromText(answer)).toEqual([]);
  });

  it('start at the midnight of each area', async () => {
    const { data } = await tools.call(getLoad, {
      areas: ['FR', 'Finland'],
      horizon: 'week_ahead',
      from: '2026-12-24',
      to: '2026-12-24',
    });
    expect(data.rows.map(({ area, start }: Record<string, string>) => [area, start])).toEqual([
      ['FI', '2026-12-24T00:00:00+02:00'],
      ['FR', '2026-12-24T00:00:00+01:00'],
    ]);
    expect(data.outcome).toBe('complete');
  });

  it('are listed whole by the week for the month ahead, also one that began before the window', async () => {
    const answer = await tools.call(getLoad, {
      areas: ['FR'],
      horizon: 'month_ahead',
      resolution: 'hour',
    });
    expect(answer.data.window).toEqual({ from: '2026-12-24', to: '2027-01-10' });
    expect(answer.data.rows).toMatchObject([
      { start: '2026-12-21T00:00:00+01:00', end: '2026-12-28T00:00:00+01:00', max_mw: 70000 },
      { start: '2026-12-28T00:00:00+01:00', end: '2027-01-04T00:00:00+01:00', max_mw: 71000 },
      { start: '2027-01-04T00:00:00+01:00', end: '2027-01-11T00:00:00+01:00', max_mw: 80000 },
    ]);
    expect(answer.data.coverage).toMatchObject([
      { outcome: 'complete', interval_minutes: 10080, intervals_expected: 3 },
    ]);
    expect(missingFromText(answer)).toEqual([]);
  });

  it('are read for a past week from the year-ahead forecast', async () => {
    const { data } = await tools.call(getLoad, {
      areas: ['FR'],
      horizon: 'year ahead',
      from: '2026-07-07',
      to: '2026-07-07',
    });
    expect(data.rows).toEqual([
      {
        area: 'FR',
        start: '2026-07-06T00:00:00+02:00',
        end: '2026-07-13T00:00:00+02:00',
        min_mw: 33000,
        max_mw: 52000,
      },
    ]);
    // A week that ends in the window can begin in the file of the month before.
    const april = await tools.call(getLoad, {
      areas: ['FR'],
      horizon: 'year_ahead',
      from: '2026-04-02',
      to: '2026-04-02',
    });
    expect(april.data.rows).toMatchObject([{ start: '2026-03-30T00:00:00+02:00', max_mw: 65000 }]);
    expect(tools.loaded).toContain('load_forecast_long 2026-03');
  });

  it('end 366 days after a start without an end, though more is published', async () => {
    const call = { areas: ['BE'], horizon: 'year_ahead' };
    const { data, error } = await tools.call(getLoad, { ...call, from: '2026-12-01' });
    expect(error).toBeUndefined();
    expect(data.window).toEqual({ from: '2026-12-01', to: '2027-12-01' });
    expect(data.rows.map(({ start }: { start: string }) => start.slice(0, 10))).toEqual([
      '2026-12-28',
      '2027-11-29',
    ]);
    // A window without a start has the same length from today on.
    const next = await tools.call(getLoad, call);
    expect(next.data.window).toEqual({ from: '2026-12-24', to: '2027-12-24' });
    // Left open, a window means up to the newest, so one that can't reach today is refused rather than cut.
    const long = await tools.call(getLoad, { ...call, from: '2025-12-01' });
    expect(long.error?.reason).toBe('window_too_long');
  });

  describe('published further ahead than the horizon is called', () => {
    // France files weeks of the month-ahead forecast for half a year, and some areas days of the week-ahead one for 16 days.
    const far = useTools(
      {
        loadRanges: [
          range('FR', 'week_ahead', '2026-12-23T23:00Z', 45000, 60000),
          range('FR', 'week_ahead', '2027-01-08T23:00Z', 47000, 63000),
          range('FR', 'month_ahead', '2026-12-20T23:00Z', 40000, 70000),
          range('FR', 'month_ahead', '2027-02-28T23:00Z', 48000, 68000),
          range('FR', 'month_ahead', '2027-06-27T22:00Z', 34000, 53000),
        ],
      },
      { now: '2026-12-24T05:00Z' },
    );

    it.each([
      ['week_ahead', '2027-01-09', ['2026-12-24', '2027-01-09']],
      ['month_ahead', '2027-07-04', ['2026-12-21', '2027-03-01', '2027-06-28']],
    ])('are all in a default answer for %s', async (horizon, to, starts) => {
      const { data } = await far.call(getLoad, { areas: ['FR'], horizon });
      expect(data.window).toEqual({ from: '2026-12-24', to });
      expect(data.rows.map(({ start }: { start: string }) => start.slice(0, 10))).toEqual(starts);
    });
  });

  it('are absent, not zero, where nothing is published', async () => {
    const { data } = await tools.call(getLoad, {
      areas: ['FI'],
      horizon: 'month_ahead',
      from: '2026-12-01',
      to: '2026-12-14',
    });
    expect(data).toMatchObject({ outcome: 'missing_upstream', summary: [], rows: [] });
  });

  it('go to a table with the end, lowest and highest value of each', async () => {
    const { data } = await tools.call(getLoad, {
      areas: ['FR'],
      horizon: 'week_ahead',
      limit: 0,
      stage: true,
    });
    expect(data.staged.row_count).toBe(3);
    const { data: result } = await tools.call(dataframeQuery, {
      sql: `select * exclude (start_utc) from ${data.staged.table} order by start_utc limit 1`,
    });
    expect(result.rows).toEqual([
      {
        start_local: '2026-12-24T00:00:00+01:00',
        area: 'FR',
        end_local: '2026-12-25T00:00:00+01:00',
        min_mw: 45000,
        max_mw: 60000,
      },
    ]);
  });
});

describe('limits', () => {
  const tools = useTools(
    { series: [load('load', 'FR', '2025-01-01T00:00Z', times(8100, 5), 15)] },
    { now: '2026-12-24T05:00Z' },
  );
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('are 8,000 rows, to which a larger limit is lowered', async () => {
    vi.stubEnv('EUROGRID_CLAMP_LIMITS', 'true');
    const call = { areas: ['FR'], from: '2025-01-02', to: '2025-04-20', resolution: 'native' };
    const at = await tools.call(getLoad, { ...call, limit: 8000 });
    expect(at.data.rows).toHaveLength(8000);
    expect(at.data).not.toHaveProperty('notice', expect.stringContaining('lowered'));
    const past = await tools.call(getLoad, { ...call, limit: 8001 });
    expect(past.data.rows).toHaveLength(8000);
    expect(past.data.notice).toContain('limit 8001 was lowered to 8000');

    vi.stubEnv('EUROGRID_CLAMP_LIMITS', 'false');
    const refused = await tools.call(getLoad, { ...call, limit: 8001 });
    expect(refused.error?.message).toContain('8000');
  });

  it.each(['day_ahead', 'year_ahead'])('are 366 days with horizon %s', async (horizon) => {
    const year = { areas: ['FR'], horizon, from: '2025-01-01', to: '2026-01-01', limit: 0 };
    const at = await tools.call(getLoad, year);
    expect(at.error).toBeUndefined();
    const past = await tools.call(getLoad, { ...year, to: '2026-01-02' });
    expect(past.error?.reason).toBe('window_too_long');
    expect(past.error?.hint).toContain('from 2025-01-01 to 2026-01-01, then from 2026-01-02');
    const second = await tools.call(getLoad, { ...year, from: '2026-01-02', to: '2026-01-02' });
    expect(second.error).toBeUndefined();
  });
});

describe('published zeros (R8)', () => {
  const tools = useTools(
    {
      series: [
        // MK: 2026-11-24 is 800, 2026-11-25 is all 0, 2026-11-26 is 1000. Forecast is 900 throughout.
        load('load', 'MK', '2026-11-23T23:00Z', [
          ...times(24, 800),
          ...times(24, 0),
          ...times(24, 1000),
        ]),
        load('load_forecast', 'MK', '2026-11-23T23:00Z', times(72, 900)),
        // EE: quarter-hour forecast has a single 0 at 15:15 local (+02:00 = 13:15Z).
        load('load', 'EE', '2026-11-07T22:00Z', times(96, 850), 15),
        load(
          'load_forecast',
          'EE',
          '2026-11-07T22:00Z',
          Array.from({ length: 96 }, (_, i) => (i === 61 ? 0 : 850)),
          15,
        ),
        // SI: load has a single 0 on 2026-11-25T03:00+01:00 for multi-area grouping.
        load('load', 'SI', '2026-11-23T23:00Z', [
          ...times(24, 1500),
          ...times(3, 1500),
          0,
          ...times(20, 1500),
          ...times(24, 1500),
        ]),
        load('load_forecast', 'SI', '2026-11-23T23:00Z', times(72, 1500)),
        // FR: normal non-zero control.
        load('load', 'FR', '2026-11-23T23:00Z', times(72, 55000)),
        load('load_forecast', 'FR', '2026-11-23T23:00Z', times(72, 55000)),
      ],
      loadRanges: [
        // GE week_ahead: min=0 on 2026-07-07, normal on 08-09, max=0 on 2026-07-10.
        range('GE', 'week_ahead', '2026-07-06T20:00Z', 0, 2494),
        range('GE', 'week_ahead', '2026-07-07T20:00Z', 1181, 2494),
        range('GE', 'week_ahead', '2026-07-08T20:00Z', 1181, 2494),
        range('GE', 'week_ahead', '2026-07-09T20:00Z', 1181, 0),
        // FR week_ahead: normal non-zero control.
        range('FR', 'week_ahead', '2026-07-06T22:00Z', 40000, 55000),
      ],
    },
    { now: '2026-12-24T05:00Z' },
  );

  it('keeps published zero values, summary arithmetic, and outcome unchanged while staying silent on non-zero controls', async () => {
    const mk = await tools.call(getLoad, {
      areas: ['North Macedonia'],
      from: '2026-11-24',
      to: '2026-11-26',
      resolution: 'day',
    });
    expect(mk.data.outcome).toBe('complete');
    expect(mk.data.summary[0]).toMatchObject({
      area: 'MK',
      mean_mw: 600,
      low: { value: 0, start: '2026-11-25T00:00:00+01:00' },
      forecast: { mean_mw: 900, mean_error_mw: -300 },
    });
    expect(mk.data.rows[1]).toMatchObject({
      start: '2026-11-25T00:00:00+01:00',
      load_mw: 0,
      energy_mwh: 0,
      forecast_mw: 900,
      error_mw: -900,
    });
    expect(missingFromText(mk)).toEqual([]);

    const fr = await tools.call(getLoad, {
      areas: ['France'],
      from: '2026-11-24',
      to: '2026-11-26',
      resolution: 'day',
    });
    expect(fr.data.notes).toEqual([]);

    const frLong = await tools.call(getLoad, {
      areas: ['France'],
      horizon: 'week_ahead',
      from: '2026-07-07',
      to: '2026-07-07',
    });
    expect(frLong.data.notes).toEqual([]);
  });

  it('warns on measured load zeros before aggregation and paging, and groups multi-area calls into one note per dataset', async () => {
    const mk = await tools.call(getLoad, {
      areas: ['North Macedonia'],
      from: '2026-11-24',
      to: '2026-11-26',
      resolution: 'day',
    });
    const mkNote =
      'Actual total load: published 0 for MK (24 intervals, first 2026-11-25T00:00:00+01:00, last 2026-11-25T23:00:00+01:00). A zero here is as published and can stand for a missing value, so means, totals, lows, changes or forecast errors that include it can be wrong.';
    expect(mk.data.notes).toContain(mkNote);
    expect(mk.text).toContain(mkNote);
    expect(missingFromText(mk)).toEqual([]);

    const mkZeroLimit = await tools.call(getLoad, {
      areas: ['North Macedonia'],
      from: '2026-11-24',
      to: '2026-11-26',
      limit: 0,
    });
    expect(mkZeroLimit.data.notes).toContain(mkNote);

    const multi = await tools.call(getLoad, {
      from: '2026-11-24',
      to: '2026-11-26',
      limit: 0,
    });
    const loadNotes = multi.data.notes.filter((note: string) =>
      note.startsWith('Actual total load: published 0 for '),
    );
    expect(loadNotes).toHaveLength(1);
    expect(loadNotes[0]).toContain(
      'MK (24 intervals, first 2026-11-25T00:00:00+01:00, last 2026-11-25T23:00:00+01:00)',
    );
    expect(loadNotes[0]).toContain('SI (1 interval, 2026-11-25T03:00:00+01:00)');
    expect(loadNotes[0]).not.toContain('FR');
    expect(missingFromText(multi)).toEqual([]);
  });

  it('warns separately on day-ahead load forecast zeros with a single timestamp when first equals last', async () => {
    const ee = await tools.call(getLoad, {
      areas: ['Estonia'],
      from: '2026-11-08',
      to: '2026-11-08',
      resolution: 'native',
    });
    const note =
      'Day-ahead load forecast: published 0 for EE (1 interval, 2026-11-08T15:15:00+02:00). A zero here is as published and can stand for a missing value, so means, totals, lows, changes or forecast errors that include it can be wrong.';
    expect(ee.data.notes).toContain(note);
    expect(ee.text).toContain(note);
    expect(ee.data.notes.join('\n')).not.toContain('Actual total load: published 0');
    expect(missingFromText(ee)).toEqual([]);
  });

  it('warns on longer-horizon forecast ranges where min_mw or max_mw is 0', async () => {
    const ge = await tools.call(getLoad, {
      areas: ['Georgia'],
      horizon: 'week_ahead',
      from: '2026-07-07',
      to: '2026-07-10',
      limit: 0,
    });
    const note =
      'Week-ahead, month-ahead and year-ahead load forecasts: published 0 for GE (2 intervals, first 2026-07-07T00:00:00+04:00, last 2026-07-10T00:00:00+04:00). A zero here is as published and can stand for a missing value, so means, totals, lows, changes or forecast errors that include it can be wrong.';
    expect(ge.data.notes).toContain(note);
    expect(ge.text).toContain(note);
    expect(missingFromText(ge)).toEqual([]);
  });
});

describe('gaps_limit wiring', () => {
  const patchy = [5000, null, 5000, null, 5000, null, 5000, null, ...times(16, 5000)];
  const rangeDays = [0, 2, 4, 6, 8].map(
    (day): LoadRange => ({
      area: eicOf('FR'),
      horizon: 'week_ahead',
      maxMw: 60000,
      minMw: 40000,
      resolution: 'P1D',
      start: sec('2026-07-06T22:00Z') + day * 86_400,
    }),
  );
  const gapTools = useTools(
    {
      series: [
        load('load', 'FR', '2026-12-22T23:00Z', patchy),
        load('load_forecast', 'FR', '2026-12-22T23:00Z', times(24, 5100)),
      ],
      loadRanges: rangeDays,
    },
    { now: '2026-12-24T05:00Z' },
  );

  it('cuts gaps and emits gapsNotice on both day_ahead and longer horizons', async () => {
    const measured = await gapTools.call(getLoad, {
      areas: ['France'],
      from: '2026-12-23',
      to: '2026-12-23',
      limit: 5,
      gaps_limit: 2,
    });
    expect(measured.data.coverage[0].gaps).toHaveLength(2);
    expect(measured.data.coverage[0].gaps_total).toBe(4);
    expect(measured.data.coverage[1]).not.toHaveProperty('gaps_total');
    expect(measured.data.notice).toContain('For the next page pass offset 5');
    expect(measured.data.notice).toContain(
      'Coverage lists 2 of 4 gaps. For all of them, pass gaps_limit 4.',
    );
    expect(missingFromText(measured)).toEqual([]);

    const ranges = await gapTools.call(getLoad, {
      areas: ['France'],
      horizon: 'week_ahead',
      from: '2026-07-07',
      to: '2026-07-15',
      limit: 0,
      gaps_limit: 1,
    });
    expect(ranges.data.coverage[0].gaps).toHaveLength(1);
    expect(ranges.data.coverage[0].gaps_total).toBe(4);
    expect(ranges.data.notice).toBe(
      'Coverage lists 1 of 4 gaps. For all of them, pass gaps_limit 4.',
    );
    expect(missingFromText(ranges)).toEqual([]);
  });
});
