/**
 * @fileoverview Imbalance prices: one price or two, how final they are, the system's surplus or deficit with its sign, and the
 * areas Germany, Italy and Cyprus file them under and when.
 * @module tests/mcp-server/tools/definitions/get-imbalance-prices
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { dataframeQuery } from '@/mcp-server/tools/definitions/dataframe-query.tool.js';
import { getImbalancePrices } from '@/mcp-server/tools/definitions/get-imbalance-prices.tool.js';
import type { SeriesColumn } from '@/services/cache/cache-db.js';
import { eicOf, publishedImbalance } from '../../../fixtures/published/read-published.js';
import type { SeedSeries } from '../../../helpers/seed-cache.js';
import { missingFromText } from '../../../helpers/surfaces.js';
import { useTools } from '../../../helpers/use-tools.js';

type Values = readonly (number | null)[];
const times = (count: number, value: number | null) => Array<number | null>(count).fill(value);
const FINAL = 1;
const PROVISIONAL = 2;

/** Quarter-hourly columns of an area's prices. */
function prices(
  area: string,
  start: string,
  columns: Partial<Record<SeriesColumn<'imbalance_prices'>, Values>>,
  currency = 'EUR',
): SeedSeries[] {
  return (Object.entries(columns) as [SeriesColumn<'imbalance_prices'>, Values][]).map(
    ([column, values]) => ({
      area: eicOf(area),
      column,
      currency,
      dataset: 'imbalance_prices',
      minutes: 15,
      start,
      values,
    }),
  );
}
/** Quarter-hourly volumes of an area, positive for a surplus. */
const volumes = (
  area: string,
  start: string,
  values: Values,
  column: 'status' | 'volume' = 'volume',
): SeedSeries => ({
  area: eicOf(area),
  column,
  dataset: 'imbalance_volumes',
  minutes: 15,
  start,
  values,
});

describe('Belgium from 21 to 23 December 2026, as published', () => {
  const tools = useTools({ series: publishedImbalance() }, { now: '2026-12-24T05:00Z' });

  it('has 288 provisional prices, the same for a surplus and a deficit', async () => {
    const answer = await tools.call(getImbalancePrices, {
      areas: ['Belgium'],
      from: '2026-12-21',
      limit: 288,
    });
    const { data } = answer;
    expect(data.outcome).toBe('complete');
    const stats = {
      mean: 155.61,
      min: { value: 7.82, start: '2026-12-23T23:45:00+01:00' },
      max: { value: 242.2, start: '2026-12-21T00:15:00+01:00' },
      negative_intervals: 0,
    };
    expect(data.summary).toEqual([
      {
        area: 'BE',
        currency: 'EUR',
        single_price: true,
        surplus: stats,
        deficit: stats,
        system_volume_mwh: 1921,
        volume_status: { final: 0, provisional: 288, not_stated: 0 },
        status: { final: 0, provisional: 288, not_stated: 0 },
      },
    ]);
    expect(data.rows).toHaveLength(288);
    // Published as a deficit of 112.7 MWh.
    expect(data.rows[0]).toEqual({
      area: 'BE',
      start: '2026-12-21T00:00:00+01:00',
      duration_minutes: 15,
      currency: 'EUR',
      surplus_price: 198.04,
      deficit_price: 198.04,
      system_volume_mwh: -112.7,
      volume_status: 'provisional',
      status: 'provisional',
    });
    expect(data.payment).toBe(
      'Surplus price: paid to a party with a surplus when positive, paid by it when negative. Deficit price: paid by a party with a deficit when positive, paid to it when negative.',
    );
    expect(answer.text).toContain('**payment:** Surplus price: paid to a party');
    expect(missingFromText(answer)).toEqual([]);
  });

  it('averages prices and adds up volumes in coarser rows', async () => {
    const { data } = await tools.call(getImbalancePrices, {
      areas: ['BE'],
      from: '2026-12-21',
      to: '2026-12-23',
      resolution: 'hour',
      limit: 1,
    });
    // 198.04, 242.2, 208.59 and 187.27, beside deficits of 112.7, 69.33, 57.34 and 43.19 MWh.
    expect(data.rows).toMatchObject([
      { surplus_price: 209.03, deficit_price: 209.03, status: 'provisional' },
    ]);
    expect(data.rows[0].system_volume_mwh).toBe(-282.6);
    expect(data.total_rows).toBe(72);
  });
});

describe('two prices, their parts and their status', () => {
  // The day before in Central Europe.
  const START = '2026-12-22T23:00Z';
  const tools = useTools(
    {
      series: [
        ...prices('NL', START, {
          surplus: [-30, 40, 50, 60, ...times(92, 40)],
          deficit: [90, 91, 92, 93, ...times(92, 90)],
          surplus_scarcity: times(96, 7),
          deficit_incentive: times(96, 3),
          status: [FINAL, FINAL, PROVISIONAL, 0, ...times(92, FINAL)],
        }),
        volumes('NL', START, [12.5, -8, 0, 1.25, ...times(92, 1)]),
        ...prices('FR', START, { surplus: times(96, 70), deficit: [...times(95, 70), 71] }),
        ...prices('ES', START, {
          surplus: times(96, 0),
          deficit: times(96, 55),
          status: times(96, FINAL),
        }),
        ...prices('PT', START, {
          surplus: times(96, 80),
          deficit: times(96, 65),
          status: times(96, FINAL),
        }),
        volumes('PT', START, times(96, 4)),
        volumes('PT', START, times(96, PROVISIONAL), 'status'),
        ...prices('CZ', START, { surplus: times(96, 2400), deficit: times(96, 2500) }, 'CZK'),
        ...prices('AT', START, {
          surplus: [...times(48, 20), ...times(48, null)],
          deficit: [...times(48, 20), ...times(48, null)],
          status: [...times(48, FINAL), ...times(48, null)],
        }),
        volumes('AT', START, times(96, 2)),
        // Belgium's volume alone.
        volumes('BE', START, times(96, -3)),
      ],
    },
    { canvas: true, now: '2026-12-24T05:00Z' },
  );
  const yesterday = { from: 'yesterday', to: 'yesterday' };

  it('come apart, with the volume positive when the system was long', async () => {
    const answer = await tools.call(getImbalancePrices, { areas: ['NL'], ...yesterday, limit: 3 });
    const { data } = answer;
    const [first, second, third] = data.rows;
    const components = { surplus_scarcity: 7, deficit_incentive: 3 };
    expect(first).toEqual({
      area: 'NL',
      start: '2026-12-23T00:00:00+01:00',
      duration_minutes: 15,
      currency: 'EUR',
      surplus_price: -30,
      deficit_price: 90,
      components,
      system_volume_mwh: 12.5,
      volume_status: 'not_stated',
      status: 'final',
    });
    expect(second).toMatchObject({ surplus_price: 40, system_volume_mwh: -8 });
    expect(third).toMatchObject({ system_volume_mwh: 0, status: 'provisional' });
    // -30 + 40 + 50 + 60 + 92 × 40 = 3,800, and 90 + 91 + 92 + 93 + 92 × 90 = 8,646, over 96.
    expect(data.summary).toMatchObject([
      {
        single_price: false,
        surplus: { mean: 39.58, negative_intervals: 1 },
        deficit: { mean: 90.06, negative_intervals: 0 },
        system_volume_mwh: 97.8,
        status: { final: 94, provisional: 1, not_stated: 1 },
      },
    ]);
    expect(answer.text).toContain('components.surplus_scarcity');
    expect(missingFromText(answer)).toEqual([]);
  });

  it('give a coarser row its least final status and the sum of its volumes', async () => {
    const { data } = await tools.call(getImbalancePrices, {
      areas: ['NL'],
      ...yesterday,
      resolution: 'hour',
      limit: 2,
    });
    expect(data.rows).toMatchObject([
      { surplus_price: 30, deficit_price: 91.5, system_volume_mwh: 5.8, status: 'provisional' },
      { surplus_price: 40, deficit_price: 90, system_volume_mwh: 4, status: 'final' },
    ]);
  });

  it('say that no status was given rather than calling a price final', async () => {
    const { data } = await tools.call(getImbalancePrices, {
      areas: ['FR'],
      ...yesterday,
      limit: 1,
    });
    expect(data.rows[0].status).toBe('not_stated');
    expect(data.summary[0]).toMatchObject({
      // They differ in one interval.
      single_price: false,
      status: { final: 0, provisional: 0, not_stated: 96 },
    });
    // France files its volumes later, which is no zero.
    expect(data.summary[0]).not.toHaveProperty('system_volume_mwh');
    expect(data.summary[0]).not.toHaveProperty('volume_status');
    expect(data.rows[0]).not.toHaveProperty('volume_status');
    expect(data.coverage[1]).toMatchObject({
      dataset: 'imbalance_volumes',
      outcome: 'not_yet_published',
    });
  });

  it('carry a warning where one of them is mostly 0 or they are the wrong way round', async () => {
    const { data } = await tools.call(getImbalancePrices, {
      areas: ['ES', 'PT', 'NL'],
      ...yesterday,
      limit: 0,
    });
    expect(data.notes).toEqual(
      expect.arrayContaining([
        "The surplus price of ES is 0 in most intervals in which the other price isn't. These zeros are as published and can stand for a price that wasn't set, so don't read them, or a mean over them, as a surplus that cost nothing.",
        "The deficit price of PT is below the surplus price in most intervals, the reverse of what the payment rule leads to. The prices may have been filed by another convention in this period, so don't work out from them who paid whom.",
      ]),
    );
  });

  it('come with a note where the volume is not final yet, or is not published at all', async () => {
    const { data } = await tools.call(getImbalancePrices, {
      areas: ['PT', 'NL', 'AL'],
      ...yesterday,
    });
    expect(data.notes).toContain(
      'The prices are final but the system volume is still provisional for PT.',
    );
    expect(data.notes).toContain('No system volume is published for AL.');
  });

  it('stay in the currency they were published in', async () => {
    const answer = await tools.call(getImbalancePrices, {
      areas: ['Czechia', 'NL'],
      ...yesterday,
      limit: 0,
    });
    expect(
      answer.data.summary.map(({ area, currency }: Record<string, unknown>) => [area, currency]),
    ).toEqual([
      ['CZ', 'CZK'],
      ['NL', 'EUR'],
    ]);
    expect(answer.data.notes).toContain(
      'Prices are in CZK, EUR and are not converted. Compare them only within one currency.',
    );
    expect(missingFromText(answer)).toEqual([]);
  });

  it('leave a volume standing where the price is not there yet, and the other way round', async () => {
    const answer = await tools.call(getImbalancePrices, {
      areas: ['AT', 'BE'],
      from: '2026-12-23T11:45',
      to: '2026-12-23T12:15',
    });
    expect(answer.data.rows).toEqual([
      {
        area: 'AT',
        start: '2026-12-23T11:45:00+01:00',
        duration_minutes: 15,
        currency: 'EUR',
        surplus_price: 20,
        deficit_price: 20,
        system_volume_mwh: 2,
        volume_status: 'not_stated',
        status: 'final',
      },
      {
        area: 'BE',
        start: '2026-12-23T11:45:00+01:00',
        duration_minutes: 15,
        system_volume_mwh: -3,
        volume_status: 'not_stated',
      },
      {
        area: 'AT',
        start: '2026-12-23T12:00:00+01:00',
        duration_minutes: 15,
        system_volume_mwh: 2,
        volume_status: 'not_stated',
      },
      {
        area: 'BE',
        start: '2026-12-23T12:00:00+01:00',
        duration_minutes: 15,
        system_volume_mwh: -3,
        volume_status: 'not_stated',
      },
    ]);
    expect(answer.data.summary[1]).toEqual({
      area: 'BE',
      system_volume_mwh: -6,
      volume_status: { final: 0, provisional: 0, not_stated: 2 },
      status: { final: 0, provisional: 0, not_stated: 0 },
    });
    expect(missingFromText(answer)).toEqual([]);
  });

  it('page through every row once', async () => {
    const call = { areas: ['NL', 'FR'], ...yesterday };
    const whole = await tools.call(getImbalancePrices, { ...call, limit: 192 });
    expect(whole.data).not.toHaveProperty('next_offset');
    const first = await tools.call(getImbalancePrices, call);
    // 100 rows when no limit is given.
    expect(first.data.next_offset).toBe(100);
    const second = await tools.call(getImbalancePrices, { ...call, offset: 100 });
    expect([...first.data.rows, ...second.data.rows]).toEqual(whole.data.rows);
    const past = await tools.call(getImbalancePrices, { ...call, offset: 192 });
    expect(past.data).toMatchObject({
      rows: [],
      notice: 'offset 192 is past the end: there are 192 rows.',
    });
  });

  it('go to a table at published resolution, parts included', async () => {
    const answer = await tools.call(getImbalancePrices, {
      areas: ['NL'],
      ...yesterday,
      resolution: 'day',
      limit: 0,
      stage: true,
    });
    expect(answer.data.staged.row_count).toBe(96);
    expect(missingFromText(answer)).toEqual([]);
    const { data } = await tools.call(dataframeQuery, {
      sql: `select * exclude (start_utc) from ${answer.data.staged.table} order by start_utc limit 1`,
    });
    expect(data.rows).toEqual([
      {
        start_local: '2026-12-23T00:00:00+01:00',
        duration_minutes: 15,
        area: 'NL',
        currency: 'EUR',
        surplus_price: -30,
        deficit_price: 90,
        components_surplus_scarcity: 7,
        components_surplus_incentive: null,
        components_surplus_financial_neutrality: null,
        components_deficit_scarcity: null,
        components_deficit_incentive: 3,
        components_deficit_financial_neutrality: null,
        system_volume_mwh: 12.5,
        volume_status: 'not_stated',
        status: 'final',
      },
    ]);
  });
});

describe('volume settlement', () => {
  const start = '2026-12-07T16:00Z';
  const tools = useTools(
    {
      series: [
        ...prices('FR', start, { surplus: times(8, 40) }),
        { ...volumes('FR', start, [-60, 120]), minutes: 60 },
        { ...volumes('FR', start, [PROVISIONAL, FINAL], 'status'), minutes: 60 },
        ...prices('DE', start, { surplus: times(4, 10), status: times(4, FINAL) }),
        ...['DE_50HzT', 'DE_Amprion', 'DE_TenneT_GER', 'DE_TransnetBW'].flatMap((area, i) => [
          volumes(area, start, [1, i === 2 ? null : 2, 0, -1]),
          volumes(
            area,
            start,
            [FINAL, PROVISIONAL, i === 1 ? 0 : FINAL, i === 3 ? PROVISIONAL : FINAL],
            'status',
          ),
        ]),
        volumes('HU', start, [-8]),
        volumes('HU', start, [PROVISIONAL], 'status'),
      ],
    },
    { canvas: true, now: '2026-12-24T05:00Z' },
  );

  it('prorates hourly volumes across quarter-hour prices and a cut window', async () => {
    const answer = await tools.call(getImbalancePrices, {
      areas: ['FR'],
      from: '2026-12-07T16:15Z',
      to: '2026-12-07T17:15Z',
      limit: 2,
      offset: 2,
    });
    expect(answer.data.rows).toMatchObject([
      { duration_minutes: 15, system_volume_mwh: -15, status: 'not_stated' },
      { duration_minutes: 15, system_volume_mwh: 30, status: 'not_stated' },
    ]);
    expect(answer.data.summary).toMatchObject([{ system_volume_mwh: -15 }]);
    expect(answer.data.summary[0].volume_status).toEqual({
      final: 1,
      provisional: 1,
      not_stated: 0,
    });
    expect(answer.data.rows).toMatchObject([
      { volume_status: 'provisional' },
      { volume_status: 'final' },
    ]);
    expect(answer.text).toContain('volume_status');
    expect(missingFromText(answer)).toEqual([]);
  });

  it('counts each complete German sum once and stages independent statuses even without prices', async () => {
    const answer = await tools.call(getImbalancePrices, {
      areas: ['DE', 'HU'],
      from: start,
      to: '2026-12-07T17:00Z',
      resolution: 'hour',
      stage: true,
    });
    expect(answer.data.rows).toMatchObject([
      {
        area: 'DE',
        system_volume_mwh: 0,
        status: 'final',
        volume_status: 'provisional',
        unreported_volume_intervals: 1,
      },
      { area: 'HU', system_volume_mwh: -8, volume_status: 'provisional' },
    ]);
    expect(answer.data.summary[0].volume_status).toEqual({
      final: 1,
      provisional: 1,
      not_stated: 1,
    });
    const staged = await tools.call(dataframeQuery, {
      sql: `select area, status, volume_status from ${answer.data.staged.table} order by area, start_utc`,
    });
    expect(staged.data.rows).toEqual([
      { area: 'DE', status: 'final', volume_status: 'final' },
      { area: 'DE', status: 'final', volume_status: null },
      { area: 'DE', status: 'final', volume_status: 'not_stated' },
      { area: 'DE', status: 'final', volume_status: 'provisional' },
      { area: 'HU', status: null, volume_status: 'provisional' },
    ]);
    expect(missingFromText(staged)).toEqual([]);
    expect(missingFromText(answer)).toEqual([]);
  });
});

describe('the areas prices and volumes are filed under', () => {
  const CONTROL_AREAS = ['DE_50HzT', 'DE_Amprion', 'DE_TenneT_GER', 'DE_TransnetBW'];
  // Germany's prices moved from its zone to the country on 22 June 2022.
  const BEFORE = '2022-06-20T22:00Z';
  const tools = useTools(
    {
      series: [
        ...prices('DE_LU', BEFORE, { surplus: times(96, 100), deficit: times(96, 100) }),
        ...prices('DE', '2022-06-21T22:00Z', { surplus: times(96, 200), deficit: times(96, 200) }),
        ...[1, 2, 4, -16].map((value, i) =>
          volumes(CONTROL_AREAS[i] as string, BEFORE, times(192, value)),
        ),
        ...prices('IT-NORTH', '2026-12-21T23:00Z', {
          surplus: times(96, 30),
          deficit: times(96, 30),
        }),
        ...prices('IT-SOUTH', '2026-12-21T23:00Z', {
          surplus: times(96, 31),
          deficit: times(96, 31),
        }),
        volumes('IT', '2026-12-21T23:00Z', times(96, 5)),
        // Cyprus settles months later.
        ...prices('CY', '2026-04-30T21:00Z', {
          surplus: times(96, 45),
          deficit: times(96, 45),
          status: times(96, FINAL),
        }),
      ],
    },
    { now: '2026-12-24T05:00Z' },
  );

  it('are the zone and then the country for Germany, with one volume of four control areas', async () => {
    const answer = await tools.call(getImbalancePrices, {
      areas: ['Germany'],
      from: '2022-06-21',
      to: '2022-06-22',
      resolution: 'day',
    });
    const { data } = answer;
    expect(data.outcome).toBe('complete');
    // 1 + 2 + 4 - 16 MWh in each of 96 quarter-hours.
    expect(data.rows).toEqual([
      expect.objectContaining({
        area: 'DE_LU',
        start: '2022-06-21T00:00:00+02:00',
        surplus_price: 100,
        system_volume_mwh: -864,
      }),
      expect.objectContaining({
        area: 'DE',
        start: '2022-06-22T00:00:00+02:00',
        surplus_price: 200,
        system_volume_mwh: -864,
      }),
    ]);
    expect(data.notes).toEqual(
      expect.arrayContaining([
        'DE_LU (Germany-Luxembourg) has data for "Imbalance prices" only until 2022-06-21.',
        expect.stringMatching(
          /^The system volume of .+ is the sum of DE_50HzT, DE_Amprion, DE_TenneT_GER, DE_TransnetBW\.$/,
        ),
      ]),
    );
    expect(missingFromText(answer)).toEqual([]);
  });

  it.each([
    ['2022-06-21', 'DE_LU', 100],
    ['2022-06-22', 'DE', 200],
  ])('are one for Germany on %s: %s', async (date, area, price) => {
    const { data } = await tools.call(getImbalancePrices, {
      areas: ['Germany'],
      from: date,
      to: date,
      limit: 0,
    });
    expect(data.summary).toMatchObject([
      { area, surplus: { mean: price }, system_volume_mwh: -864 },
    ]);
    expect(data.outcome).toBe('complete');
  });

  it('are zones for the prices of Italy, beside one national volume', async () => {
    const { data } = await tools.call(getImbalancePrices, {
      areas: ['IT-North', 'IT-South'],
      from: '2026-12-22',
      to: '2026-12-22',
      limit: 0,
    });
    expect(data.summary).toMatchObject([
      { area: 'IT-NORTH', surplus: { mean: 30 }, system_volume_mwh: 480, volume_area: 'IT' },
      { area: 'IT-SOUTH', surplus: { mean: 31 }, system_volume_mwh: 480, volume_area: 'IT' },
    ]);
    expect(data.notes).toContain(
      'The system volume beside IT-NORTH, IT-SOUTH is the one of Italy as a whole. Count it once.',
    );
    const ofVolumes = data.coverage.filter(
      ({ dataset }: { dataset: string }) => dataset === 'imbalance_volumes',
    );
    expect(ofVolumes).toMatchObject([{ area: 'IT', outcome: 'complete' }]);
  });

  it('say of a country that settles months later that its recent prices are not due yet', async () => {
    const recent = await tools.call(getImbalancePrices, { areas: ['Cyprus'] });
    expect(recent.data).toMatchObject({ outcome: 'not_yet_published', rows: [], summary: [] });
    expect(recent.data.notes).toContain(
      'Nothing recent is published for CY. Ask for an earlier time.',
    );
    const earlier = await tools.call(getImbalancePrices, {
      areas: ['Cyprus'],
      from: '2026-05-01',
      to: '2026-05-01',
      limit: 0,
    });
    expect(earlier.data.summary).toMatchObject([
      { area: 'CY', surplus: { mean: 45 }, status: { final: 96 } },
    ]);
    // 180 days after 2 May they are due.
    const later = await tools.call(getImbalancePrices, {
      areas: ['Cyprus'],
      from: '2026-05-02',
      to: '2026-05-02',
    });
    expect(later.data.coverage[0]).toMatchObject({
      dataset: 'imbalance_prices',
      outcome: 'missing_upstream',
    });
  });
});

describe('limits', () => {
  const tools = useTools(
    {
      series: prices('FR', '2025-01-01T00:00Z', {
        surplus: times(5200, 5),
        deficit: times(5200, 6),
      }),
    },
    { now: '2026-12-24T05:00Z' },
  );
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('are 5,000 rows, to which a larger limit is lowered', async () => {
    vi.stubEnv('EUROGRID_CLAMP_LIMITS', 'true');
    const call = { areas: ['FR'], from: '2025-01-01T00:00Z', to: '2025-02-28' };
    const at = await tools.call(getImbalancePrices, { ...call, limit: 5000 });
    expect(at.data.rows).toHaveLength(5000);
    expect(at.data.notice).not.toContain('lowered');
    const past = await tools.call(getImbalancePrices, { ...call, limit: 5001 });
    expect(past.data.rows).toHaveLength(5000);
    expect(past.data.notice).toContain('limit 5001 was lowered to 5000');

    vi.stubEnv('EUROGRID_CLAMP_LIMITS', 'false');
    const refused = await tools.call(getImbalancePrices, { ...call, limit: 5001 });
    expect(refused.error?.message).toContain('5000');
  });

  it('are 366 days', async () => {
    const year = { areas: ['FR'], from: '2025-01-01', to: '2026-01-01', limit: 0 };
    const at = await tools.call(getImbalancePrices, year);
    expect(at.error).toBeUndefined();
    const past = await tools.call(getImbalancePrices, { ...year, to: '2026-01-02' });
    expect(past.error?.reason).toBe('window_too_long');
    expect(past.error?.hint).toContain('from 2025-01-01 to 2026-01-01');
  });

  it('are 15,000 areas times days, with an offer of fewer days that works', async () => {
    const year = { from: '2025-01-01', to: '2026-01-01', limit: 0 };
    const { error } = await tools.call(getImbalancePrices, year);
    expect(error?.reason).toBe('request_too_large');
    expect(error?.message).toContain('areas times days can be at most 15000.');
    expect(tools.loaded).toEqual([]);
    const [, days] = /at most (\d+) days for these areas/.exec(error?.hint ?? '') ?? [];
    expect(Number(days)).toBeGreaterThan(200);
    const end = new Date(Date.UTC(2025, 0, Number(days))).toISOString().slice(0, 10);
    const shorter = await tools.call(getImbalancePrices, { ...year, to: end });
    expect(shorter.error).toBeUndefined();
  });
});

describe('gaps_limit wiring', () => {
  const patchy = [50, null, 50, null, 50, null, 50, null, ...times(88, 50)];
  const gapTools = useTools(
    {
      series: [
        ...prices('BE', '2026-12-22T23:00Z', { surplus: patchy, deficit: patchy }),
        volumes('BE', '2026-12-22T23:00Z', times(96, 10)),
      ],
    },
    { now: '2026-12-24T05:00Z' },
  );

  it('cuts imbalance gaps with gaps_limit and emits gapsNotice', async () => {
    const answer = await gapTools.call(getImbalancePrices, {
      areas: ['BE'],
      from: '2026-12-23',
      to: '2026-12-23',
      limit: 0,
      gaps_limit: 2,
    });
    const priceEntry = answer.data.coverage.find(
      ({ dataset }: { dataset: string }) => dataset === 'imbalance_prices',
    );
    const volEntry = answer.data.coverage.find(
      ({ dataset }: { dataset: string }) => dataset === 'imbalance_volumes',
    );
    expect(priceEntry.gaps).toHaveLength(2);
    expect(priceEntry.gaps_total).toBe(4);
    expect(volEntry).not.toHaveProperty('gaps_total');
    expect(answer.data.notice).toBe(
      'Coverage lists 2 of 4 gaps. For all of them, pass gaps_limit 4.',
    );
    expect(missingFromText(answer)).toEqual([]);
  });
});
