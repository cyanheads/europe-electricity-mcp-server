/**
 * @fileoverview Generation by fuel: shares of what is reported, storage charging kept apart, fuels that aren't there, and the
 * wind and solar forecasts.
 * @module tests/mcp-server/tools/definitions/get-generation
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { AREAS } from '@/data/areas.generated.js';
import { dataframeQuery } from '@/mcp-server/tools/definitions/dataframe-query.tool.js';
import { getGeneration } from '@/mcp-server/tools/definitions/get-generation.tool.js';
import { eicOf, publishedGeneration } from '../../../fixtures/published/read-published.js';
import type { SeedSeries } from '../../../helpers/seed-cache.js';
import { missingFromText } from '../../../helpers/surfaces.js';
import { useTools } from '../../../helpers/use-tools.js';

const times = (count: number, value: number | null) => Array<number | null>(count).fill(value);

/** Hourly values of one fuel. */
function generation(
  area: string,
  item: string,
  start: string,
  values: readonly (number | null)[],
  column: 'consumption' | 'output' = 'output',
): SeedSeries {
  return { area: eicOf(area), column, dataset: 'generation', item, minutes: 60, start, values };
}

describe('Spain in July 2026, as published', () => {
  const tools = useTools({ series: publishedGeneration() }, { now: '2026-12-24T05:00Z' });
  const july = { areas: ['Spain'], fuels: ['solar'], from: '2026-07', to: '2026-07' };

  it('made 32.04 % of its 25,784.6 GWh from solar (T12)', async () => {
    const answer = await tools.call(getGeneration, { ...july, limit: 744 });
    const { data } = answer;
    expect(data.outcome).toBe('complete');
    expect(data.coverage).toMatchObject([
      { area: 'ES', intervals_expected: 2976, intervals_present: 2976, interval_minutes: 15 },
    ]);
    expect(data.summary).toMatchObject([
      {
        area: 'ES',
        total_output_mwh: 25784551,
        renewable: { share: 0.3204, fuels: ['solar'] },
        fuels: [
          {
            fuel: 'solar',
            share: 0.3204,
            output_mwh: 8262063,
            peak: { value: 28020, start: '2026-07-09T12:30:00+02:00' },
            unreported_intervals: 0,
          },
        ],
      },
    ]);
    // The highest share of an hour.
    expect(data.rows).toHaveLength(744);
    const [highest] = data.rows.toSorted(
      (a: { share: number }, b: { share: number }) => b.share - a.share,
    );
    expect(highest).toMatchObject({ start: '2026-07-19T13:00:00+02:00', share: 0.6651 });
    expect(answer.text).toContain('| 2026-07-19T13:00:00+02:00 | solar |');
    expect(missingFromText(answer)).toEqual([]);
  });
});

describe('output by fuel', () => {
  // The newest interval starts at 03:00Z on 24 December, so the last 24 hours begin at 04:00Z on the 23rd.
  const START = '2026-12-23T04:00Z';
  const tools = useTools(
    {
      series: [
        generation('FR', 'nuclear', '2026-12-22T23:00Z', times(29, 600)),
        generation('FR', 'gas', START, [...times(12, 100), ...times(12, 300)]),
        generation('FR', 'solar', START, [...times(6, null), ...times(6, 120), ...times(12, null)]),
        generation('FR', 'pumped_storage', START, [...times(12, null), ...times(12, 50)]),
        generation('FR', 'pumped_storage', START, times(12, 200), 'consumption'),
        generation('FR', 'wind_offshore', '2026-12-01T00:00Z', times(5, 40)),
        generation('ES', 'nuclear', START, times(24, 700)),
        generation('ES', 'nuclear', START, times(24, 15), 'consumption'),
        generation('ES', 'wind_onshore', START, times(24, 300)),
        // Portugal is ten hours behind.
        generation('PT', 'wind_onshore', START, times(14, 210)),
        generation('PT', 'hard_coal', START, times(14, 90)),
        generation('DE', 'solar', START, times(24, 11)),
        generation('DE_LU', 'solar', START, times(24, 12)),
      ],
    },
    { canvas: true, now: '2026-12-24T05:00Z' },
  );

  it('covers the last 24 published hours, with shares of what was reported', async () => {
    const answer = await tools.call(getGeneration, { areas: ['France'] });
    const { data, text } = answer;
    expect(data.window).toEqual({
      from: '2026-12-23T05:00:00+01:00',
      to: '2026-12-24T05:00:00+01:00',
    });
    const at = (value: number, hour: string) => ({ value, start: `2026-12-${hour}:00:00+01:00` });
    // 14,400 nuclear + 4,800 gas + 720 solar + 600 from pumped storage.
    expect(data.summary).toEqual([
      {
        area: 'FR',
        newest: '2026-12-24T04:00:00+01:00',
        total_output_mwh: 20520,
        // 120 of 820 MW in the last hour with solar, while pumped storage was charging.
        renewable: { share: 0.0351, fuels: ['solar'], latest: at(0.1463, '23T16') },
        fuels: [
          {
            fuel: 'nuclear',
            output_mwh: 14400,
            share: 0.7018,
            mean_mw: 600,
            peak: at(600, '23T05'),
            low: at(600, '23T05'),
            newest_mw: 600,
            unreported_intervals: 0,
          },
          {
            fuel: 'gas',
            output_mwh: 4800,
            share: 0.2339,
            mean_mw: 200,
            peak: at(300, '23T17'),
            low: at(100, '23T05'),
            newest_mw: 300,
            unreported_intervals: 0,
          },
          {
            fuel: 'solar',
            output_mwh: 720,
            share: 0.0351,
            mean_mw: 120,
            peak: at(120, '23T11'),
            low: at(120, '23T11'),
            unreported_intervals: 18,
          },
          {
            fuel: 'pumped_storage',
            output_mwh: 600,
            share: 0.0292,
            mean_mw: 50,
            peak: at(50, '23T17'),
            low: at(50, '23T17'),
            newest_mw: 50,
            consumption_mwh: 2400,
            unreported_intervals: 12,
          },
          { fuel: 'wind_offshore', unreported_intervals: 24 },
        ],
      },
    ]);
    expect(data.notes).toEqual([
      'Shares are of the summed output of the fuels an area reports, which can differ from its true net generation.',
      // Pumped storage was charging while it reported no output.
      'Some fuels have no value for part of the window, and shares of that time leave them out: FR solar (18 of 24 intervals); FR wind_offshore (24 of 24 intervals).',
    ]);
    expect(text).toContain('| FR | nuclear | 14400 | 0.7018 | 600 |');
    expect(missingFromText(answer)).toEqual([]);
  });

  it('ranks every country by its renewable share when none is named, without their fuels', async () => {
    const answer = await tools.call(getGeneration, { limit: 0 });
    const { data } = answer;
    // Germany's zone isn't a country, and has the same power again.
    expect(
      data.summary.map(({ area, fuels, renewable, total_output_mwh }: Record<string, any>) => [
        area,
        total_output_mwh,
        renewable.share,
        fuels,
      ]),
    ).toEqual([
      ['DE', 264, 1, []],
      ['PT', 4200, 0.7, []],
      ['ES', 24000, 0.3, []],
      ['FR', 20520, 0.0351, []],
    ]);
    expect(data.notice).toContain('Name areas or fuels');
    expect(missingFromText(answer)).toEqual([]);
  });

  it('ranks every country by the fuels that are named', async () => {
    const { data } = await tools.call(getGeneration, { fuels: ['nuclear', 'coal'], limit: 0 });
    expect(
      data.summary.map(({ area, fuels }: Record<string, any>) => [
        area,
        fuels.map(({ fuel, share }: Record<string, unknown>) => [fuel, share]),
      ]),
    ).toEqual([
      ['FR', [['nuclear', 0.7018]]],
      ['ES', [['nuclear', 0.7]]],
      ['PT', [['hard_coal', 0.3]]],
      ['DE', []],
    ]);
    expect(data).not.toHaveProperty('notice', expect.stringContaining('Name areas or fuels'));
  });

  describe('of which only some fuels have come in', () => {
    // As Slovakia and Switzerland on 24 December 2026: hydro and solar are there an hour or more before the rest.
    const late = useTools(
      {
        series: [
          generation('SK', 'nuclear', START, times(23, 800)),
          generation('SK', 'run_of_river', START, times(24, 200)),
          // Idle at the end, which it files as nothing.
          generation('SK', 'pumped_storage', START, times(5, 50)),
        ],
      },
      { now: '2026-12-24T05:00Z' },
    );

    it('has the share now from the newest interval with all of them', async () => {
      const { data } = await late.call(getGeneration, { areas: ['Slovakia'], limit: 0 });
      expect(data.summary[0].newest).toBe('2026-12-24T04:00:00+01:00');
      expect(data.summary[0].renewable.latest).toEqual({
        value: 0.2,
        start: '2026-12-24T03:00:00+01:00',
      });
    });
  });

  it('comes in rows that leave out what was not reported, and never subtract charging', async () => {
    const { data } = await tools.call(getGeneration, { areas: ['France'], limit: 3 });
    const base = { area: 'FR', start: '2026-12-23T05:00:00+01:00' };
    expect(data.rows).toEqual([
      { ...base, fuel: 'gas', output_mw: 100, share: 0.1429 },
      { ...base, fuel: 'pumped_storage', consumption_mw: 200 },
      { ...base, fuel: 'nuclear', output_mw: 600, share: 0.8571 },
    ]);
  });

  it('says in a coarser row how many intervals its mean leaves out', async () => {
    const answer = await tools.call(getGeneration, {
      areas: ['France'],
      fuels: ['solar', 'nuclear'],
      from: '2026-12-23',
      to: '2026-12-23',
      resolution: 'day',
    });
    // 24 h × 600 nuclear, 6 × 120 solar, 12 × 100 and 7 × 300 gas, 7 × 50 pumped storage: 18,770 MWh.
    expect(answer.data.rows).toEqual([
      {
        area: 'FR',
        start: '2026-12-23T00:00:00+01:00',
        fuel: 'nuclear',
        output_mw: 600,
        output_mwh: 14400,
        share: 0.7672,
      },
      {
        area: 'FR',
        start: '2026-12-23T00:00:00+01:00',
        fuel: 'solar',
        output_mw: 120,
        output_mwh: 720,
        share: 0.0384,
        unreported_intervals: 18,
      },
    ]);
    expect(missingFromText(answer)).toEqual([]);
  });

  it('counts every fuel in the shares when only some are shown', async () => {
    const { data } = await tools.call(getGeneration, { areas: ['ES'], fuels: ['wind'], limit: 1 });
    expect(data.summary).toMatchObject([
      {
        total_output_mwh: 24000,
        renewable: { share: 0.3, fuels: ['wind_onshore'] },
        fuels: [{ fuel: 'wind_onshore', share: 0.3 }],
      },
    ]);
    expect(data.rows).toMatchObject([{ fuel: 'wind_onshore', output_mw: 300, share: 0.3 }]);
    expect(data.total_rows).toBe(24);
  });

  it('tells what plants used themselves from storage charging', async () => {
    const spain = await tools.call(getGeneration, { areas: ['ES'] });
    const note =
      'The consumption of nuclear is what those plants used themselves, not storage charging.';
    expect(spain.data.notes).toContain(note);
    const wind = await tools.call(getGeneration, { areas: ['ES'], fuels: ['wind'] });
    expect(wind.data.notes).not.toContain(note);
  });

  it('says that an area does not publish a fuel, which is not a zero', async () => {
    const answer = await tools.call(getGeneration, { areas: ['FR', 'PT'], fuels: ['Coal', 'PV'] });
    expect(answer.data.summary.map(({ fuels }: { fuels: unknown[] }) => fuels)).toMatchObject([
      [{ fuel: 'solar' }],
      [{ fuel: 'hard_coal' }],
    ]);
    expect(answer.data.notes).toEqual(
      expect.arrayContaining([
        'No "Coal" is published for FR around this window. That is a blank, not a published zero.',
        'No "PV" is published for PT around this window. That is a blank, not a published zero.',
      ]),
    );
    expect(missingFromText(answer)).toEqual([]);
  });

  it.each([
    [['Nuclear power'], ['nuclear']],
    [['Fossil Gas'], ['gas']],
    ['solar, wind offshore', ['solar', 'wind_offshore']],
    [['hydro'], ['pumped_storage']],
    [['Pumped-Storage'], ['pumped_storage']],
    [[' '], ['nuclear', 'gas', 'solar', 'pumped_storage', 'wind_offshore']],
  ])('finds the fuels of %j', async (fuels, expected) => {
    const { data } = await tools.call(getGeneration, { areas: ['FR'], fuels, limit: 0 });
    expect(data.summary[0].fuels.map(({ fuel }: { fuel: string }) => fuel)).toEqual(expected);
  });

  it('refuses a fuel it does not know with the names that work', async () => {
    const { error, text } = await tools.call(getGeneration, {
      areas: ['FR'],
      fuels: ['nuclear', 'fusion'],
    });
    expect(error?.reason).toBe('fuel_not_found');
    expect(error?.message).toMatch(/^No fuel or group is called "fusion"\. Fuels: biomass, /);
    expect(error?.hint).toBe('Pass fuels or groups from the list in the message.');
    expect(text).toContain('Groups: renewable, coal, fossil, hydro, wind.');
    const { data } = await tools.call(getGeneration, { areas: ['FR'], fuels: ['fossil'] });
    expect(data.summary[0].fuels).toMatchObject([{ fuel: 'gas' }]);
  });

  it('gives the age of an area that is behind the others', async () => {
    const { data } = await tools.call(getGeneration, { areas: ['PT', 'FR', 'ES'], limit: 0 });
    expect(data.window.to).toBe('2026-12-24T04:00:00+00:00');
    expect(data.outcome).toBe('partial');
    expect(data.coverage).toMatchObject([
      {
        area: 'PT',
        outcome: 'partial',
        intervals_expected: 24,
        intervals_present: 14,
        newest: '2026-12-23T17:00:00+00:00',
        gaps: [
          // Due three hours after each interval ends, and it was 05:00Z.
          {
            start: '2026-12-23T18:00:00+00:00',
            end: '2026-12-24T02:00:00+00:00',
            state: 'missing',
          },
          {
            start: '2026-12-24T02:00:00+00:00',
            end: '2026-12-24T04:00:00+00:00',
            state: 'not_yet_published',
          },
        ],
      },
      { area: 'FR', outcome: 'complete' },
      { area: 'ES', outcome: 'complete' },
    ]);
    expect(data.notes).toContain(
      'Newer values are overdue. The newest published interval starts at: Portugal 2026-12-23T17:00:00+00:00.',
    );
  });

  it('reads Germany as the country, and warns when its price zone is listed too', async () => {
    const { data } = await tools.call(getGeneration, { areas: ['Germany', 'DE-LU'], limit: 0 });
    expect(data.areas).toMatchObject([
      { code: 'DE', area_type: 'country', time_zone: 'Europe/Berlin' },
      { code: 'DE_LU', area_type: 'price_zone' },
    ]);
    expect(
      data.summary.map(({ area, total_output_mwh }: Record<string, unknown>) => [
        area,
        total_output_mwh,
      ]),
    ).toEqual([
      ['DE', 264],
      ['DE_LU', 288],
    ]);
    expect(data.notes).toContain(
      "DE_LU lies in Germany, which is listed too. The same power is in both, so don't add them up.",
    );
  });

  it('pages through every row once, with the window of the first page', async () => {
    const whole = await tools.call(getGeneration, { areas: ['FR', 'ES'], limit: 500 });
    // France: 24 nuclear, 24 gas, 6 solar, 24 pumped storage. Spain: 48.
    expect(whole.data.total_rows).toBe(126);
    expect(whole.data.rows).toHaveLength(126);
    const first = await tools.call(getGeneration, { areas: ['FR', 'ES'], limit: 63 });
    const second = await tools.call(getGeneration, {
      areas: ['FR', 'ES'],
      ...first.data.window,
      limit: 63,
      offset: first.data.next_offset,
    });
    expect([...first.data.rows, ...second.data.rows]).toEqual(whole.data.rows);
    expect(second.data).not.toHaveProperty('next_offset');
    const past = await tools.call(getGeneration, { areas: ['FR', 'ES'], offset: 126 });
    expect(past.data).toMatchObject({
      rows: [],
      notice: 'offset 126 is past the end: there are 126 rows.',
    });
  });

  it('goes to a table with a row for each area, fuel and interval', async () => {
    const answer = await tools.call(getGeneration, {
      areas: ['FR'],
      resolution: 'day',
      limit: 0,
      stage: true,
    });
    const { staged } = answer.data;
    expect(staged.row_count).toBe(78);
    expect(missingFromText(answer)).toEqual([]);
    const { data } = await tools.call(dataframeQuery, {
      sql: `select * from ${staged.table} where fuel = 'pumped_storage' order by start_utc limit 1`,
    });
    expect(data.rows).toEqual([
      {
        start_utc: expect.stringContaining('2026-12-23'),
        start_local: '2026-12-23T05:00:00+01:00',
        duration_minutes: 60,
        area: 'FR',
        fuel: 'pumped_storage',
        output_mw: null,
        consumption_mw: 200,
        share: null,
      },
    ]);
  });

  it('accepts other names for its arguments', async () => {
    const { data } = await tools.call(getGeneration, {
      country: 'España',
      fuel: 'wind',
      start: '2026-12-23',
      end: '2026-12-23',
      limit: 0,
    });
    expect(data.areas).toMatchObject([{ input: 'España', code: 'ES' }]);
    expect(data.window).toEqual({ from: '2026-12-23', to: '2026-12-23' });
    // A list of blanks counts as left out, which means every country.
    const every = await tools.call(getGeneration, { areas: [' '], limit: 0 });
    expect(every.data.summary).toHaveLength(4);
  });
});

describe('the wind and solar forecasts', () => {
  const START = '2026-12-22T23:00Z';
  const forecast = (
    item: string,
    column: 'current' | 'day_ahead' | 'intraday',
    values: readonly (number | null)[],
  ): SeedSeries => ({
    area: eicOf('NL'),
    column,
    dataset: 'wind_solar_forecast',
    item,
    minutes: 60,
    start: START,
    values,
  });
  const tools = useTools(
    {
      series: [
        forecast('solar', 'day_ahead', [...times(12, 10), ...times(12, 30)]),
        forecast('solar', 'intraday', times(24, 21)),
        forecast('solar', 'current', times(20, 22)),
        forecast('wind_offshore', 'day_ahead', times(24, 400)),
      ],
    },
    { canvas: true, now: '2026-12-24T05:00Z' },
  );
  const day = {
    areas: ['NL'],
    source: 'Wind Solar Forecast',
    from: '2026-12-23',
    to: '2026-12-23',
  };

  it('are summed up by the day-ahead one, without shares', async () => {
    const answer = await tools.call(getGeneration, { ...day, limit: 2, offset: 46 });
    const { data } = answer;
    expect(data.outcome).toBe('complete');
    expect(data.summary).toMatchObject([
      {
        total_output_mwh: 10080,
        fuels: [
          { fuel: 'wind_offshore', output_mwh: 9600, mean_mw: 400 },
          { fuel: 'solar', output_mwh: 480, mean_mw: 20 },
        ],
      },
    ]);
    expect(data.summary[0]).not.toHaveProperty('renewable');
    expect(data.summary[0].fuels[0]).not.toHaveProperty('share');
    expect(data.rows).toEqual([
      {
        area: 'NL',
        start: '2026-12-23T23:00:00+01:00',
        fuel: 'solar',
        day_ahead_mw: 30,
        intraday_mw: 21,
      },
      {
        area: 'NL',
        start: '2026-12-23T23:00:00+01:00',
        fuel: 'wind_offshore',
        day_ahead_mw: 400,
      },
    ]);
    expect(data.notes).toEqual([]);
    expect(data.source.datasets).toMatchObject([{ id: 'wind_solar_forecast' }]);
    expect(missingFromText(answer)).toEqual([]);
  });

  it('are of wind and solar alone, so any other fuel is asked of the wrong source', async () => {
    const { data } = await tools.call(getGeneration, {
      ...day,
      fuels: ['nuclear', 'renewable', 'onshore wind'],
    });
    expect(data.notes).toEqual([
      'Source "wind_solar_forecast" covers wind and solar only, so it has no "nuclear". Leave out source for the measured output.',
      'No "onshore wind" is published for NL around this window. That is a blank, not a published zero.',
    ]);
  });

  it('go to a table with a column for each of the three', async () => {
    const { data } = await tools.call(getGeneration, { ...day, limit: 0, stage: true });
    const { data: result } = await tools.call(dataframeQuery, {
      sql: `select * exclude (start_utc) from ${data.staged.table} where fuel = 'solar' order by start_utc limit 1`,
    });
    expect(result.rows).toEqual([
      {
        start_local: '2026-12-23T00:00:00+01:00',
        duration_minutes: 60,
        area: 'NL',
        fuel: 'solar',
        day_ahead_mw: 10,
        intraday_mw: 21,
        current_mw: 22,
      },
    ]);
  });
});

describe('limits', () => {
  const FUELS = ['biomass', 'gas', 'hard_coal', 'lignite', 'nuclear'];
  const tools = useTools(
    {
      // Five fuels over 19 days of quarter-hours are 9,120 rows.
      series: FUELS.map((fuel) => ({
        ...generation('FR', fuel, '2025-03-01T00:00Z', times(19 * 96, 5)),
        minutes: 15,
      })),
    },
    { now: '2026-12-24T05:00Z' },
  );
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('are 8,000 rows, to which a larger limit is lowered', async () => {
    vi.stubEnv('EUROGRID_CLAMP_LIMITS', 'true');
    const call = { areas: ['FR'], from: '2025-03-01', to: '2025-03-19', resolution: 'native' };
    const at = await tools.call(getGeneration, { ...call, limit: 8000 });
    expect(at.data.rows).toHaveLength(8000);
    expect(at.data.notice).not.toContain('lowered');
    const past = await tools.call(getGeneration, { ...call, limit: 8001 });
    expect(past.data.rows).toHaveLength(8000);
    expect(past.data.notice).toContain('limit 8001 was lowered to 8000');

    vi.stubEnv('EUROGRID_CLAMP_LIMITS', 'false');
    const refused = await tools.call(getGeneration, { ...call, limit: 8001 });
    expect(refused.error?.reason).toBe('invalid_arguments');
    expect(refused.error?.message).toContain('8000');
  });

  it('are 366 days', async () => {
    const at = await tools.call(getGeneration, {
      areas: ['FR'],
      from: '2025-01-01',
      to: '2026-01-01',
      limit: 0,
    });
    expect(at.data.coverage[0].intervals_expected).toBeGreaterThan(366 * 24 - 1);
    const past = await tools.call(getGeneration, {
      areas: ['FR'],
      from: '2025-01-01',
      to: '2026-01-02',
    });
    expect(past.error?.reason).toBe('window_too_long');
    expect(past.error?.hint).toContain('from 2025-01-01 to 2026-01-01');
  });

  const reporting = AREAS.filter(
    ({ reports, types }) => reports.includes('generation') && types.includes('BZN'),
  );
  const areas = reporting.slice(0, 41).map(({ code }) => code);
  const year = { from: '2025-01-01', to: '2026-01-01', limit: 0 };

  it('are 15,000 areas times days, with an offer of fewer areas or fewer days', async () => {
    // Their clocks differ, so together their days run for longer than one area's.
    expect(new Set(reporting.slice(0, 41).map(({ timeZone }) => timeZone)).size).toBeGreaterThan(3);
    const { error } = await tools.call(getGeneration, { ...year, areas });
    expect(error).toEqual({
      reason: 'request_too_large',
      message:
        '41 areas over 366 days is more than one call reads: areas times days can be at most 15000.',
      hint: 'Send at most 40 areas per call for this window, or at most 365 days for these areas.',
    });
    // Refused before anything was loaded.
    expect(tools.loaded).toEqual([]);
  });

  it.each([
    ['40 areas', { areas: areas.slice(0, 40) }],
    ['365 days', { areas, to: '2025-12-31' }],
  ])('are not passed with the %s that were offered', async (_what, fits) => {
    const { error } = await tools.call(getGeneration, { ...year, ...fits });
    expect(error).toBeUndefined();
  });
});

describe('published zeros (R8)', () => {
  const DAY_START = '2025-11-30T23:00Z';
  const zeroTools = useTools(
    {
      series: [
        // BA: 2 fuels, both report 0 at 18:00..20:00 local (+01:00); solar also 0 at night while lignite is 800.
        generation(
          'BA',
          'lignite',
          DAY_START,
          Array.from({ length: 24 }, (_, h) => (h >= 18 && h <= 20 ? 0 : 800)),
        ),
        generation(
          'BA',
          'solar',
          DAY_START,
          Array.from({ length: 24 }, (_, h) => (h >= 9 && h <= 15 ? 40 : 0)),
        ),
        // HR: 2 fuels, solar is 0 at 02:00 while gas is null (only 1 fuel reported in that interval -> negative control).
        generation(
          'HR',
          'gas',
          DAY_START,
          Array.from({ length: 24 }, (_, h) => (h === 2 ? null : 500)),
        ),
        generation(
          'HR',
          'solar',
          DAY_START,
          Array.from({ length: 24 }, (_, h) => (h >= 9 && h <= 15 ? 30 : 0)),
        ),
        // MT: 1-fuel area at 0 (negative control).
        generation('MT', 'solar', DAY_START, times(24, 0)),
        // MD: 2 fuels, both 0 at a single hour 04:00 local (+02:00 = 02:00Z) for multi-area grouping.
        generation(
          'MD',
          'gas',
          '2025-11-30T22:00Z',
          Array.from({ length: 24 }, (_, h) => (h === 4 ? 0 : 200)),
        ),
        generation(
          'MD',
          'solar',
          '2025-11-30T22:00Z',
          Array.from({ length: 24 }, (_, h) => (h >= 9 && h <= 15 ? 20 : 0)),
        ),
        // DE wind_solar_forecast: both wind and solar 0 at 02:00 (negative control for wind_solar_forecast).
        {
          area: eicOf('DE'),
          column: 'day_ahead',
          dataset: 'wind_solar_forecast',
          item: 'solar',
          minutes: 60,
          start: DAY_START,
          values: times(24, 0),
        },
        {
          area: eicOf('DE'),
          column: 'day_ahead',
          dataset: 'wind_solar_forecast',
          item: 'wind_onshore',
          minutes: 60,
          start: DAY_START,
          values: times(24, 0),
        },
      ],
    },
    { now: '2026-12-24T05:00Z' },
  );

  it('keeps published zero values and totals unchanged and stays silent on wind_solar_forecast, 1-fuel areas, and 1-reported-fuel zero intervals', async () => {
    const ba = await zeroTools.call(getGeneration, {
      areas: ['Bosnia and Herzegovina'],
      from: '2025-12-01',
      to: '2025-12-01',
      resolution: 'native',
    });
    expect(ba.data.outcome).toBe('complete');
    // 21 hours * 800 lignite + 7 hours * 40 solar = 17,080 MWh.
    expect(ba.data.summary[0].total_output_mwh).toBe(17080);
    expect(ba.data.rows[0].duration_minutes).toBe(60);
    expect(ba.text).toContain('duration_minutes');
    expect(missingFromText(ba)).toEqual([]);

    const hr = await zeroTools.call(getGeneration, {
      areas: ['Croatia'],
      from: '2025-12-01',
      to: '2025-12-01',
    });
    expect(hr.data.notes.join('\n')).not.toContain('published 0');

    const mt = await zeroTools.call(getGeneration, {
      areas: ['Malta'],
      from: '2025-12-01',
      to: '2025-12-01',
    });
    expect(mt.data.notes.join('\n')).not.toContain('published 0');

    const wsf = await zeroTools.call(getGeneration, {
      areas: ['Germany'],
      source: 'wind_solar_forecast',
      from: '2025-12-01',
      to: '2025-12-01',
    });
    expect(wsf.data.notes.join('\n')).not.toContain('published 0');
  });

  it('warns when total actual output is 0 with at least two fuels reported, across fuels filters, resolutions, and multi-area calls', async () => {
    const baNote =
      'Actual generation by fuel: published 0 for BA (3 intervals, first 2025-12-01T18:00:00+01:00, last 2025-12-01T20:00:00+01:00). A zero here is as published and can stand for a missing value, so means, totals, lows, changes or forecast errors that include it can be wrong.';
    const native = await zeroTools.call(getGeneration, {
      areas: ['Bosnia and Herzegovina'],
      from: '2025-12-01',
      to: '2025-12-01',
      resolution: 'native',
    });
    expect(native.data.notes).toContain(baNote);
    expect(native.text).toContain(baNote);
    expect(missingFromText(native)).toEqual([]);

    // Still fires when filtered to solar or aggregated to day with limit 0.
    const filtered = await zeroTools.call(getGeneration, {
      areas: ['Bosnia and Herzegovina'],
      fuels: ['solar'],
      from: '2025-12-01',
      to: '2025-12-01',
      resolution: 'day',
      limit: 0,
    });
    expect(filtered.data.notes).toContain(baNote);
    expect(missingFromText(filtered)).toEqual([]);

    // Multi-area grouping: BA and MD in one note, HR and MT excluded.
    const multi = await zeroTools.call(getGeneration, {
      areas: ['Bosnia and Herzegovina', 'Croatia', 'Malta', 'Moldova'],
      from: '2025-12-01',
      to: '2025-12-01',
      limit: 0,
    });
    const multiNote =
      'Actual generation by fuel: published 0 for BA (3 intervals, first 2025-12-01T18:00:00+01:00, last 2025-12-01T20:00:00+01:00), MD (1 interval, 2025-12-01T04:00:00+02:00). A zero here is as published and can stand for a missing value, so means, totals, lows, changes or forecast errors that include it can be wrong.';
    expect(multi.data.notes).toContain(multiNote);
    expect(multi.text).toContain(multiNote);
    expect(missingFromText(multi)).toEqual([]);
  });
});

describe('gaps_limit wiring', () => {
  const patchy = [100, null, 100, null, 100, null, 100, null, 100, ...times(15, 100)];
  const gapTools = useTools(
    {
      series: [
        generation('FR', 'nuclear', '2026-12-22T23:00Z', patchy),
        generation('ES', 'nuclear', '2026-12-22T23:00Z', times(24, 200)),
      ],
    },
    { now: '2026-12-24T05:00Z' },
  );

  it('cuts gaps with gaps_limit and composes gapsNotice with the overview notice', async () => {
    const answer = await gapTools.call(getGeneration, {
      from: '2026-12-23',
      to: '2026-12-23',
      limit: 0,
      gaps_limit: 1,
    });
    const fr = answer.data.coverage.find(({ area }: { area: string }) => area === 'FR');
    const es = answer.data.coverage.find(({ area }: { area: string }) => area === 'ES');
    expect(fr.gaps).toHaveLength(1);
    expect(fr.gaps_total).toBe(4);
    expect(es).not.toHaveProperty('gaps_total');
    expect(answer.data.notice).toContain(
      'summary has the totals of every country without its fuels.',
    );
    expect(answer.data.notice).toContain('pass gaps_limit 4.');
    expect(missingFromText(answer)).toEqual([]);
  });
});
