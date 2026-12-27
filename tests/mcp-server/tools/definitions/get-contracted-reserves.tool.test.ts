/**
 * @fileoverview Reserve exports through the parser, cache, tool surfaces and SQL canvas.
 * @module tests/mcp-server/tools/definitions/get-contracted-reserves.tool.test
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { dataframeQuery } from '@/mcp-server/tools/definitions/dataframe-query.tool.js';
import { getContractedReserves } from '@/mcp-server/tools/definitions/get-contracted-reserves.tool.js';
import { missingFromText } from '../../../helpers/surfaces.js';
import { useTools } from '../../../helpers/use-tools.js';

const file = { dataset: 'contracted_reserves', period: '2026-12' } as const;
const tools = useTools({}, { canvas: true, now: '2026-12-07T16:00Z' });
const ask = (args: Record<string, unknown> = {}) => tools.call(getContractedReserves, args);
const daily = {
  InstanceCode: '7da3eb42adfa13c50399269da1da4a0e',
  'ContractedTimePeriodStart(UTC)': '2026-12-06 23:00:00',
  'ContractedTimePeriodEnd(UTC)': '2026-12-07 23:00:00',
  'ProcurementDateAndTime(UTC)': '2026-12-06 08:30:00',
  AreaCode: '10YNL----------L',
  AreaTypeCode: 'SCA',
  AreaMapCode: 'NL',
  TimeHorizon: 'Daily',
  ReserveType: 'aFRR',
  TypeOfProduct: 'Standard',
  ReserveSource: 'Generation',
  Direction: 'Down',
  ResolutionCode: 'PT15M',
  'ISP(UTC)': '2026-12-07 16:00:00',
  'Volume[MW]': 309,
  'Price[Currency/MW/ISP]': 2.04,
  Currency: 'EUR',
  PriceType: 'Average',
  'UpdateTime(UTC)': '2026-12-06 08:35:33',
};
const hourly = {
  ...daily,
  InstanceCode: '108a51cb23629dbbe76c032c863e8950',
  'ContractedTimePeriodStart(UTC)': '2026-12-07 15:00:00',
  'ContractedTimePeriodEnd(UTC)': '2026-12-07 19:00:00',
  TimeHorizon: 'Hourly',
  'Volume[MW]': 265,
  'Price[Currency/MW/ISP]': 0.25,
};
const filters = {
  areas: 'SCA|nl, Netherlands',
  reserve_type: 'a-frr',
  direction: 'down',
  product: 'STANDARD',
  from: '2026-12-07T16:00Z',
  to: '2026-12-07T16:15Z',
};

beforeAll(async () => {
  await tools.publish(file, [
    daily,
    hourly,
    { ...daily, 'ISP(UTC)': '2026-12-07 16:15:00' },
    {
      ...daily,
      InstanceCode: 'symmetric',
      ReserveType: 'FCR',
      Direction: 'Symmetric',
      PriceType: 'Marginal',
      TimeHorizon: 'Long term',
      TypeOfProduct: 'Not Specified',
      'Volume[MW]': 0,
      'Price[Currency/MW/ISP]': '',
      Currency: '',
      'ProcurementDateAndTime(UTC)': '',
    },
    {
      ...daily,
      InstanceCode: 'exemption',
      Direction: 'Symmetric',
      ReserveSource: 'Load',
      'Volume[MW]': '',
      'Price[Currency/MW/ISP]': 0,
    },
    {
      ...daily,
      InstanceCode: 'fb19db71f3e19b91194b8debf878305f',
      AreaCode: '10YBE----------2',
      AreaMapCode: 'BE',
      ReserveSource: 'Mixed',
      TypeOfProduct: 'Local',
      'Volume[MW]': 89,
      'Price[Currency/MW/ISP]': 0.28,
    },
  ]);
});

it('pages two awards for the same ISP and stages both even on page two', async () => {
  const first = await ask({ ...filters, limit: 1 });
  expect(first.data).toMatchObject({
    outcome: 'complete',
    areas: [{ code: 'NL', area_type: 'scheduling_area' }],
    total_rows: 2,
    next_offset: 1,
    rows: [
      {
        instance: hourly.InstanceCode,
        contracted_mw: 265,
        price_per_mw_per_isp: 0.25,
        duration: 'PT15M',
        delivery_start: '2026-12-07T16:00:00+01:00',
        delivery_end: '2026-12-07T20:00:00+01:00',
      },
    ],
  });
  expect(missingFromText(first)).toEqual([]);
  const second = await ask({ ...filters, limit: 1, offset: first.data.next_offset, stage: true });
  expect(second.data).toMatchObject({
    total_rows: 2,
    rows: [
      {
        instance: daily.InstanceCode,
        horizon: 'Daily',
        contracted_mw: 309,
        price_per_mw_per_isp: 2.04,
        currency: 'EUR',
        price_type: 'Average',
        source: 'Generation',
        procurement: '2026-12-06T09:30:00+01:00',
      },
    ],
    staged: { row_count: 2 },
  });
  expect(missingFromText(second)).toEqual([]);
  const sql = await tools.call(dataframeQuery, {
    sql: `SELECT instance, contracted_mw, price_per_mw_per_isp, horizon FROM ${second.data.staged.table} ORDER BY horizon`,
  });
  expect(sql.data.rows).toEqual([
    {
      instance: daily.InstanceCode,
      contracted_mw: 309,
      price_per_mw_per_isp: 2.04,
      horizon: 'Daily',
    },
    {
      instance: hourly.InstanceCode,
      contracted_mw: 265,
      price_per_mw_per_isp: 0.25,
      horizon: 'Hourly',
    },
  ]);
  expect(missingFromText(sql)).toEqual([]);
});

it('resolves aliases and the local day, keeping each ISP of one instance', async () => {
  const local = await ask({
    country: 'Belgium',
    date: '2026-12-07',
    product: 'local',
    type: 'afrr',
  });
  expect(local.data.rows).toMatchObject([
    { area: 'BE', source: 'Mixed', price_per_mw_per_isp: 0.28, contracted_mw: 89 },
  ]);
  const result = await ask({ areas: 'NL', horizon: 'daily', direction: 'down' });
  expect(result.data).toMatchObject({
    window: { from: '2026-12-07', to: '2026-12-07' },
    total_rows: 2,
    rows: [
      { instance: daily.InstanceCode, start: '2026-12-07T17:00:00+01:00' },
      { instance: daily.InstanceCode, start: '2026-12-07T17:15:00+01:00' },
    ],
  });
  expect(missingFromText(result)).toEqual([]);
});

it('preserves the distinction between missing and zero for both payment and power', async () => {
  const result = await ask({ areas: 'nl', direction: 'symmetric', horizon: ' ' });
  expect(result.data).toMatchObject({
    outcome: 'partial',
    total_rows: 2,
    coverage: [{ matched: 2, with_volume: 1, with_price: 1 }],
    rows: [
      { instance: 'exemption', reserve_type: 'aFRR', price_per_mw_per_isp: 0 },
      { reserve_type: 'FCR', contracted_mw: 0, price_type: 'Marginal' },
    ],
  });
  expect(result.data.rows[0]).not.toHaveProperty('contracted_mw');
  for (const key of ['procurement', 'currency', 'price_per_mw_per_isp'])
    expect(result.data.rows[1]).not.toHaveProperty(key);
  expect(missingFromText(result)).toEqual([]);
  const one = await ask({
    area: 'NL',
    direction: 'symmetric',
    product: 'not_specified',
    horizon: 'LONG-TERM',
    reserve_type: 'fcr',
  });
  expect(one.data.rows).toMatchObject([{ instance: 'symmetric' }]);
});

it('counts matching filings without inferring how many awards should exist', async () => {
  const empty = await ask({ ...filters, direction: 'Up', stage: true });
  expect(empty.data).toMatchObject({
    rows: [],
    total_rows: 0,
    coverage: [{ matched: 0 }],
    notice: expect.stringContaining('No matching'),
  });
  expect(empty.data).not.toHaveProperty('staged');
  expect(missingFromText(empty)).toEqual([]);
  const past = await ask({ ...filters, offset: 3 });
  expect(past.data).toMatchObject({
    rows: [],
    total_rows: 2,
    notice: expect.stringContaining('past the end'),
  });
  expect((await ask({ ...filters, limit: 0 })).data).toMatchObject({ rows: [], total_rows: 2 });
});

it('keeps earlier scheduling areas, calendar durations and both months around midnight', async () => {
  const legacy = {
    ...daily,
    AreaCode: '10Y1001A1001A82H',
    AreaMapCode: 'DE_LU',
    'ProcurementDateAndTime(UTC)': '',
    'ContractedTimePeriodStart(UTC)': '',
    'ContractedTimePeriodEnd(UTC)': '',
  };
  await tools.publish({ ...file, period: '2016-07' }, [
    { ...legacy, ResolutionCode: 'P1M', 'ISP(UTC)': '2016-07-31 22:00:00' },
  ]);
  await tools.publish({ ...file, period: '2016-08' }, [
    { ...legacy, ResolutionCode: 'P7D', 'ISP(UTC)': '2016-08-01 00:00:00' },
  ]);
  const result = await ask({ area: 'Germany', date: '2016-08-01' });
  expect(result.data.rows).toMatchObject([
    { area: 'DE_LU', duration: 'P1M' },
    { area: 'DE_LU', duration: 'P7D' },
  ]);
  expect(result.data.notes).toEqual([]);
  expect(tools.loaded).toEqual(['contracted_reserves 2016-07', 'contracted_reserves 2016-08']);
});

it('keeps Belgian awards whose procurement time is the year-one placeholder', async () => {
  await tools.publish({ ...file, period: '2023-12' }, [
    {
      ...daily,
      AreaCode: '10YBE----------2',
      AreaMapCode: 'BE',
      'ProcurementDateAndTime(UTC)': '0001-01-01 00:00:00',
      'ISP(UTC)': '2023-12-02 23:00:00',
      ResolutionCode: 'PT60M',
      'Volume[MW]': 120,
      'Price[Currency/MW/ISP]': 2.274375,
    },
  ]);
  const answer = await ask({ areas: 'BE', to: '2023-12-03' });
  expect(answer.data.rows).toMatchObject([{ contracted_mw: 120, price_per_mw_per_isp: 2.274375 }]);
  expect(answer.data.rows[0]).not.toHaveProperty('procurement');
  expect(missingFromText(answer)).toEqual([]);
});

it('distinguishes missing, early, future, loading and stale files', async () => {
  for (const [to, outcome] of [
    ['2013-01-03', 'not_reported'],
    ['2026-03-03', 'missing_upstream'],
    ['2027-03-03', 'not_yet_published'],
  ]) {
    expect((await ask({ areas: 'NL', to })).data.outcome).toBe(outcome);
  }
  tools.setFile(file, 'loading');
  expect((await ask({ ...filters, stage: true })).data).toMatchObject({
    outcome: 'loading',
    pending_files: ['contracted_reserves 2026-12'],
    rows: [],
  });
  tools.setFile(file, { stale: 'Refresh failed.' });
  const stale = await ask(filters);
  expect(stale.data.source.datasets).toMatchObject([
    { id: 'contracted_reserves', licence: 'cc_by_4_0', stale_since: '2026-12-24T04:00:00Z' },
  ]);
  expect(missingFromText(stale)).toEqual([]);
});

it.each([
  [{ areas: 'Narnia' }, 'area_not_found'],
  [{ from: '2026-01-01', to: '2026-02-01' }, 'window_too_long'],
  [{ from: 'tomorrow', to: 'yesterday' }, 'invalid_window'],
  [{ reserve_type: 'energy' }, 'invalid_arguments'],
  [{ direction: 'sideways' }, 'invalid_arguments'],
  [{ horizon: 'soon' }, 'invalid_arguments'],
  [{ product: 'unknown' }, 'invalid_arguments'],
] as const)('rejects %j as %s', async (args, reason) => {
  const result = await ask(args);
  expect(result.error?.reason).toBe(reason);
  expect(result.text).toContain(reason);
  if (reason !== 'invalid_arguments') expect(result.text).toContain(result.error?.hint);
});

describe('a large file', () => {
  it('clamps only the page, and a replacement removes all its periods', async () => {
    const july = { ...file, period: '2026-07' };
    const row = { ...daily, 'ISP(UTC)': '2026-07-07 16:00:00' };
    await tools.publish(
      july,
      Array.from({ length: 2001 }, (_, i) => ({ ...row, InstanceCode: String(i) })),
    );
    const found = await ask({ areas: 'NL', to: '2026-07-07', limit: 2001 });
    expect(found.data).toMatchObject({
      total_rows: 2001,
      next_offset: 2000,
      notice: expect.stringContaining('lowered to 2000'),
    });
    expect(found.data.rows).toHaveLength(2000);
    await tools.publish(july, [row]);
    expect((await ask({ areas: 'NL', to: '2026-07-07' })).data.total_rows).toBe(1);
  });
});
