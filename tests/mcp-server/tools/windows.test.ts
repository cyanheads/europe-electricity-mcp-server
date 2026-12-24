/**
 * @fileoverview The window of a call: whose midnight a date means, and the bounds that come back for the next page.
 * @module tests/mcp-server/tools/windows
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import { getFlows } from '@/mcp-server/tools/definitions/get-flows.tool.js';
import { getGeneration } from '@/mcp-server/tools/definitions/get-generation.tool.js';
import { getImbalancePrices } from '@/mcp-server/tools/definitions/get-imbalance-prices.tool.js';
import { getLoad } from '@/mcp-server/tools/definitions/get-load.tool.js';
import { getPriceDrivers } from '@/mcp-server/tools/definitions/get-price-drivers.tool.js';
import { getPrices } from '@/mcp-server/tools/definitions/get-prices.tool.js';
import { getUnitGeneration } from '@/mcp-server/tools/definitions/get-unit-generation.tool.js';
import { eicOf } from '../../fixtures/published/read-published.js';
import type { SeedSeries } from '../../helpers/seed-cache.js';
import { useTools } from '../../helpers/use-tools.js';
import { sec } from '../../services/series/series-of.js';

const load = (area: string): SeedSeries => ({
  area: eicOf(area),
  column: 'load',
  dataset: 'load',
  minutes: 60,
  start: '2026-12-22T00:00Z',
  values: Array.from({ length: 53 }, (_, i) => 100 + i),
});
const tools = useTools(
  { series: [load('PT'), load('FR'), load('FI')] },
  { now: '2026-12-24T05:00Z' },
);
const startsOf = (rows: { area: string; start: string }[]) =>
  rows.map(({ area, start }) => `${area} ${start}`);

describe('a window', () => {
  it('begins at the own midnight of each area', async () => {
    const { data } = await tools.call(getLoad, {
      areas: ['PT', 'FR', 'FI'],
      from: '2026-12-23',
      to: '2026-12-23',
      limit: 3,
    });
    expect(startsOf(data.rows)).toEqual([
      'FI 2026-12-23T00:00:00+02:00',
      'FR 2026-12-23T00:00:00+01:00',
      'FI 2026-12-23T01:00:00+02:00',
    ]);
    expect(data.coverage.map((each: { area: string }) => each.area)).toContain('PT');
  });

  it('is the market day for prices, also where the clocks of the area differ', async () => {
    const { data } = await tools.call(getPrices, {
      areas: ['Portugal', 'Cyprus'],
      from: '2026-12-23',
      to: '2026-12-23',
    });
    expect(
      data.areas.map(({ code, time_zone }: Record<string, string>) => [code, time_zone]),
    ).toEqual([
      ['PT', 'Europe/Brussels'],
      ['CY', 'Asia/Nicosia'],
    ]);
  });

  it.each([
    [
      { from: 'yesterday', to: 'today' },
      { from: '2026-12-23', to: '2026-12-24' },
    ],
    [{ from: '2026-12' }, { from: '2026-12', to: '2026-12-24T06:00:00+01:00' }],
    [
      { from: '2026-12-23T10:00+01:00', to: '2026-12-23T12:00+01:00' },
      { from: '2026-12-23T10:00+01:00', to: '2026-12-23T12:00+01:00' },
    ],
    [{}, { from: '2026-12-23T06:00:00+01:00', to: '2026-12-24T06:00:00+01:00' }],
    [
      { from: 'yesterday', to: 'now' },
      // The minute that has begun is in it.
      { from: '2026-12-23', to: '2026-12-24T06:01:00+01:00' },
    ],
  ])('comes back in a form that reads as the same window: %j', async (sent, window) => {
    const first = await tools.call(getLoad, { areas: ['FR'], ...sent });
    expect(first.data.window).toEqual(window);
    const again = await tools.call(getLoad, { areas: ['FR'], ...first.data.window });
    expect(again.data.rows).toEqual(first.data.rows);
    expect(again.data.window).toEqual(window);
  });

  it.each([
    [{ from: 'soon' }, 'from is "soon", which isn\'t a date'],
    [{ to: '2026-02-30' }, 'to is "2026-02-30", which isn\'t in the calendar.'],
    [
      { from: '2026-12-24', to: '2026-12-23' },
      'The window has to start before it ends, but from is 2026-12-24 and to is 2026-12-23.',
    ],
  ])('that cannot be read is refused: %j', async (sent, message) => {
    const { error } = await tools.call(getLoad, { areas: ['FR'], ...sent });
    expect(error?.reason).toBe('invalid_window');
    expect(error?.message).toContain(message);
    expect(error?.hint).toBe(
      'Pass dates like 2026-07-07 or timestamps like 2026-07-07T13:00+02:00, with from before to.',
    );
  });
});

it('without an end finds an area recent by its load, whether or not a forecast is there', async () => {
  const { data } = await tools.call(getLoad, { areas: ['FR'] });
  expect(data.coverage).toMatchObject([
    { dataset: 'load', outcome: 'complete' },
    { dataset: 'load_forecast', outcome: 'missing_upstream', newest: null },
  ]);
  expect(data.notes).toEqual([]);
});

describe('a window without an end, while the file with the newest values is not there', () => {
  // November holds the last days of every series; what December holds is what the server doesn't know yet.
  const START = '2026-11-28T23:00Z';
  const values = Array.from({ length: 48 }, () => 50);
  const ofFrance = { area: eicOf('FR'), minutes: 60, start: START, values };
  const tools = useTools(
    {
      loadRanges: [
        {
          area: eicOf('FR'),
          horizon: 'week_ahead',
          maxMw: 60000,
          minMw: 45000,
          resolution: 'P1D',
          start: sec('2026-12-23T23:00Z'),
        },
      ],
      series: [
        { column: 'load', dataset: 'load', ...ofFrance },
        { column: 'output', dataset: 'generation', item: 'nuclear', ...ofFrance },
        { column: 'price', currency: 'EUR', dataset: 'prices', item: 'day_ahead', ...ofFrance },
        { column: 'surplus', currency: 'EUR', dataset: 'imbalance_prices', ...ofFrance },
        { column: 'deficit', currency: 'EUR', dataset: 'imbalance_prices', ...ofFrance },
        { column: 'flow', dataset: 'flows', partner: eicOf('ES'), ...ofFrance },
        { column: 'output', dataset: 'unit_generation', item: 'UNIT-1', ...ofFrance },
      ],
      units: [{ area: eicOf('FR'), unitCode: 'UNIT-1', unitName: 'UNIT 1' }],
    },
    { now: '2026-12-24T05:00Z' },
  );
  const calls = [
    ['load', getLoad, { areas: ['FR'] }],
    ['generation', getGeneration, { areas: ['FR'] }],
    ['prices', getPrices, { areas: ['FR'] }],
    ['imbalance_prices', getImbalancePrices, { areas: ['FR'] }],
    ['flows', getFlows, { area: 'FR' }],
    ['prices', getPriceDrivers, { area: 'FR' }],
    ['unit_generation', getUnitGeneration, { units: ['UNIT-1'] }],
  ] as const;

  it.each(calls)('says that newer %s are still loading', async (dataset, tool, args) => {
    const known = await tools.call(tool, args);
    expect(known.data.pending_files).toEqual([]);
    // Imbalance prices can take half a year.
    if (dataset !== 'imbalance_prices') {
      expect(known.data.notes).toContainEqual(expect.stringMatching(/^Newer values are overdue/));
    }

    tools.setFile({ dataset, period: '2026-12' }, 'loading');
    const { data } = await tools.call(tool, args);
    expect(data.outcome).toBe('loading');
    expect(data.pending_files).toEqual([`${dataset} 2026-12`]);
    expect(data.notice).toContain(`Not loaded yet: ${dataset} 2026-12.`);
    // The window and rows are what November has, and nobody is late as far as the server knows.
    expect(data.window).toEqual(known.data.window);
    expect(data.rows).toEqual(known.data.rows);
    expect(data.rows).not.toEqual([]);
    expect(data.notes).not.toContainEqual(expect.stringMatching(/overdue|Nothing recent/));
  });

  it('says why newer values could not be loaded', async () => {
    const error = new McpError(JsonRpcErrorCode.ServiceUnavailable, 'The platform is down.', {
      reason: 'upstream_unavailable',
    });
    tools.setFile({ dataset: 'load', period: '2026-12' }, { failed: error });
    const { data } = await tools.call(getLoad, { areas: ['FR'] });
    expect(data).toMatchObject({ outcome: 'loading', pending_files: ['load 2026-12'] });
    expect(data.notes).toEqual([
      'Actual total load, 2026-12, could not be loaded: The platform is down.',
    ]);
  });

  it('does not say of an area that it publishes nothing recent', async () => {
    tools.setFile({ dataset: 'load', period: '2026-12' }, 'loading');
    const { data } = await tools.call(getLoad, { areas: ['FR', 'BE'] });
    expect(data.pending_files).toEqual(['load 2026-12']);
    expect(data.notes).not.toContainEqual(expect.stringContaining('Nothing recent'));
  });

  it('names a file further ahead that can hold more of a long forecast', async () => {
    const call = { areas: ['FR'], horizon: 'week_ahead' };
    const known = await tools.call(getLoad, call);
    expect(known.data).toMatchObject({ pending_files: [], window: { to: '2026-12-24' } });
    tools.setFile({ dataset: 'load_forecast_long', period: '2027-01' }, 'loading');
    const { data } = await tools.call(getLoad, call);
    expect(data).toMatchObject({
      outcome: 'loading',
      pending_files: ['load_forecast_long 2027-01'],
      rows: known.data.rows,
    });
  });
});
