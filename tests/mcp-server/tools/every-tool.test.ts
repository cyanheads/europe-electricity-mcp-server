/**
 * @fileoverview What the data tools have in common: how they refuse a table that can't be made, and that a long answer stops
 * when its caller does.
 * @module tests/mcp-server/tools/every-tool.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getFlows } from '@/mcp-server/tools/definitions/get-flows.tool.js';
import { getGeneration } from '@/mcp-server/tools/definitions/get-generation.tool.js';
import { getImbalancePrices } from '@/mcp-server/tools/definitions/get-imbalance-prices.tool.js';
import { getLoad } from '@/mcp-server/tools/definitions/get-load.tool.js';
import { getPriceDrivers } from '@/mcp-server/tools/definitions/get-price-drivers.tool.js';
import { getPrices } from '@/mcp-server/tools/definitions/get-prices.tool.js';
import { getUnitGeneration } from '@/mcp-server/tools/definitions/get-unit-generation.tool.js';
import { toolDefinitions } from '@/mcp-server/tools/definitions/index.js';
import { searchOutages } from '@/mcp-server/tools/definitions/search-outages.tool.js';
import { getServices } from '@/services/app-services.js';
import { eicOf } from '../../fixtures/published/read-published.js';
import type { Seed, SeedNotice, SeedSeries } from '../../helpers/seed-cache.js';
import { useTools } from '../../helpers/use-tools.js';
import { sec } from '../../services/series/series-of.js';

const NOW = '2026-12-24T05:00Z';
const NL = eicOf('NL');

afterEach(() => {
  vi.restoreAllMocks();
});

describe('stage on a server without a canvas', () => {
  const ANNA = { area: NL, fuel: 'gas', status: 'COMMISSIONED', unitCode: 'U-A', unitName: 'Anna' };
  const tools = useTools({ units: [ANNA] }, { now: NOW });
  const ARGS: Record<string, Record<string, unknown>> = {
    eurogrid_get_contracted_reserves: { areas: ['NL'] },
    eurogrid_get_flows: { area: 'NL' },
    eurogrid_get_generation: { areas: ['NL'] },
    eurogrid_get_imbalance_prices: { areas: ['NL'] },
    eurogrid_get_load: { areas: ['NL'] },
    eurogrid_get_prices: { areas: ['NL'] },
    eurogrid_get_unit_generation: { units: ['Anna'] },
    eurogrid_search_outages: { areas: ['NL'] },
  };
  const staging = toolDefinitions.filter(
    ({ input }) => input instanceof z.ZodObject && 'stage' in input.shape,
  );

  it('is an input of eight tools', () => {
    expect(staging.map(({ name }) => name).sort()).toEqual(Object.keys(ARGS));
  });

  it.each(staging.map((tool) => [tool.name, tool] as const))(
    'is refused by %s before it loads anything, with the way to go on',
    async (name, tool) => {
      const args = { ...ARGS[name], to: '2026-12-22' };
      const { error, text } = await tools.call(tool, { ...args, stage: true });
      expect(error?.reason).toBe('staging_unavailable');
      expect(error?.message).toBe('Staging is turned off on this server.');
      expect(error?.hint).toContain('without stage');
      expect(text).toContain('without stage');
      expect(tools.loaded).toEqual([]);

      const plain = await tools.call(tool, args);
      expect(plain.error).toBeUndefined();
      expect(plain.data).not.toHaveProperty('staged');
    },
  );
});

describe('what else is stored', () => {
  /** Hourly values of everything the tools read, from midnight in Paris on, and a forecast range for each of those days. */
  const valuesOf = (
    country: string,
    start: string,
    days: number,
  ): Required<Pick<Seed, 'loadRanges' | 'series'>> => {
    const area = eicOf(country);
    const partner = eicOf('ES');
    const of = {
      area,
      minutes: 60,
      start,
      values: Array.from({ length: days * 24 }, (_, i) => 100 + i),
    };
    const border = [
      { ...of, partner },
      { ...of, area: partner, partner: area },
    ];
    return {
      loadRanges: Array.from({ length: days }, (_, day) => ({
        area,
        horizon: 'week_ahead',
        maxMw: 200,
        minMw: 100,
        resolution: 'P1D',
        start: sec(start) + day * 86_400,
      })),
      series: [
        { ...of, column: 'price', currency: 'EUR', dataset: 'prices', item: 'day_ahead' },
        { ...of, column: 'load', dataset: 'load' },
        { ...of, column: 'load', dataset: 'load_forecast' },
        { ...of, column: 'output', dataset: 'generation', item: 'nuclear' },
        { ...of, column: 'day_ahead', dataset: 'wind_solar_forecast', item: 'solar' },
        { ...of, column: 'day_ahead', dataset: 'net_positions' },
        { ...of, column: 'surplus', currency: 'EUR', dataset: 'imbalance_prices' },
        { ...of, column: 'deficit', currency: 'EUR', dataset: 'imbalance_prices' },
        { ...of, column: 'volume', dataset: 'imbalance_volumes' },
        { ...of, column: 'output', dataset: 'unit_generation', item: `UNIT-${country}` },
        ...border.map((each) => ({ ...each, column: 'flow', dataset: 'flows' }) as const),
        ...border.map((each) => ({ ...each, column: 'day_ahead', dataset: 'schedules' }) as const),
      ],
    };
  };
  /** Everything of several countries or months in one seed. */
  const together = (...parts: ReturnType<typeof valuesOf>[]): Seed => ({
    loadRanges: parts.flatMap(({ loadRanges }) => loadRanges),
    series: parts.flatMap(({ series }) => series),
  });
  // France has values from 6 to 8 July and on 22 and 23 December. Belgium has none in either month.
  const tools = useTools(
    {
      ...together(valuesOf('FR', '2026-07-05T22:00Z', 3), valuesOf('FR', '2026-12-21T23:00Z', 2)),
      units: ['FR', 'BE'].map((code) => ({
        area: eicOf(code),
        plantCode: `PLANT-${code}`,
        status: 'COMMISSIONED',
        unitCode: `UNIT-${code}`,
        unitName: `Unit ${code}`,
      })),
    },
    { now: NOW },
  );
  const JULY = { from: '2026-07-06', to: '2026-07-08' };
  const LAST_HOUR = '2026-07-08T23:00:00+02:00';
  const both = { areas: ['FR', 'BE'] };
  const CALLS = [
    ['prices', getPrices, both, [LAST_HOUR, null]],
    ['generation', getGeneration, both, [LAST_HOUR, null]],
    [
      'forecasts of wind and solar',
      getGeneration,
      { ...both, source: 'wind_solar_forecast' },
      [LAST_HOUR, null],
    ],
    ['load and its forecast', getLoad, both, [LAST_HOUR, LAST_HOUR, null, null]],
    [
      'the load of the week ahead',
      getLoad,
      { ...both, horizon: 'week_ahead' },
      ['2026-07-08T00:00:00+02:00', null],
    ],
    ['flows', getFlows, { area: 'FR' }, [LAST_HOUR]],
    ['flows nobody files', getFlows, { area: 'BE' }, [null]],
    [
      'schedules and the net position',
      getFlows,
      { area: 'FR', basis: 'scheduled_day_ahead' },
      [LAST_HOUR, LAST_HOUR],
    ],
    ['imbalance prices and volumes', getImbalancePrices, both, [LAST_HOUR, LAST_HOUR, null, null]],
    [
      'price drivers',
      getPriceDrivers,
      { area: 'FR', include: ['actuals'] },
      Array(6).fill(LAST_HOUR),
    ],
    [
      'the output of units',
      getUnitGeneration,
      { units: ['Unit FR', 'Unit BE'] },
      [LAST_HOUR, null],
    ],
  ] as const;

  it.each(CALLS)('after the window is not the newest of %s', async (_what, tool, args, newest) => {
    const window = tool === getPriceDrivers ? { date: '2026-07-07' } : JULY;
    const { data } = await tools.call(tool, { ...args, ...window });
    expect(data.coverage.map((entry: { newest: string | null }) => entry.newest)).toEqual(newest);
  });

  it('changes nothing in an answer that does not read it, with a window or without', async () => {
    const answers = async () => {
      const found: Record<string, unknown> = {};
      for (const [what, tool, args] of CALLS) {
        const window = tool === getPriceDrivers ? { date: '2026-07-07' } : JULY;
        found[`${what} in July`] = (await tools.call(tool, { ...args, ...window })).data;
        found[`${what} now`] = (await tools.call(tool, args)).data;
      }
      return found;
    };
    const before = await answers();
    // Files older than the ones read, and one between those of July and those of a window without dates.
    tools.store(
      together(
        ...['2026-05-09T22:00Z', '2026-09-09T22:00Z'].flatMap((start) =>
          ['FR', 'BE'].map((country) => valuesOf(country, start, 2)),
        ),
      ),
    );
    expect(await answers()).toEqual(before);
  });
});

describe('a long answer whose call is cancelled half-way', () => {
  const COUNTRIES = ['AT', 'BE', 'CH', 'CZ', 'ES', 'FI', 'FR', 'HU', 'NL', 'PL', 'PT', 'RO'];
  const DECEMBER = [sec('2026-12-01T00:00Z'), sec('2027-01-01T00:00Z')] as const;
  useTools(
    {
      notices: Array.from(
        { length: 6000 },
        (_, i): SeedNotice => ({
          area: NL,
          assetCodes: `U-${i}`,
          assetNames: `Unit ${i}`,
          dataset: 'generation_outages',
          fuel: 'gas',
          instance: `N-${i}`,
          month: '2026-12',
          segments: [[...DECEMBER, 0]],
          type: 'Planned',
        }),
      ),
      series: COUNTRIES.map(
        (code): SeedSeries => ({
          area: eicOf(code),
          column: 'load',
          dataset: 'load',
          minutes: 60,
          start: '2026-11-30T22:00Z',
          values: Array.from({ length: 480 }, () => 1000),
        }),
      ),
      units: [{ area: NL, unitCode: 'U-0', unitMw: 100, unitName: 'Unit 0' }],
    },
    { now: NOW },
  );

  /**
   * Runs a handler to its end, then again until half as many steps are done, when the caller leaves. `watch` calls its
   * argument at each step. Returns the steps of both runs.
   */
  async function leaveHalfWay(
    run: (signal: AbortSignal) => unknown,
    watch: (step: () => void) => void,
  ): Promise<{ stopped: number; whole: number }> {
    const caller = new AbortController();
    let steps = 0;
    let last = Number.POSITIVE_INFINITY;
    watch(() => {
      steps++;
      if (steps === last) caller.abort(new Error('stopped by the caller'));
    });
    await run(caller.signal);
    const whole = steps;
    steps = 0;
    last = Math.ceil(whole / 2);
    // The handler itself has to throw: whoever runs it reports a cancelled call as one, whatever it returns.
    await expect(run(caller.signal)).rejects.toThrow('stopped by the caller');
    return { stopped: steps, whole };
  }

  it('reads no further countries', async () => {
    const input = getLoad.input.parse({ areas: COUNTRIES, from: '2026-12-01', to: '2026-12-20' });
    const services = getServices();
    const open = services.db;
    const { stopped, whole } = await leaveHalfWay(
      (signal) => getLoad.handler(input, createMockContext({ errors: getLoad.errors, signal })),
      (step) => {
        vi.spyOn(services, 'db').mockImplementation(() => {
          step();
          return open();
        });
      },
    );
    expect(whole).toBeGreaterThan(COUNTRIES.length);
    expect(stopped).toBeLessThan((whole * 3) / 4);
  });

  it('measures no further outages', async () => {
    const input = searchOutages.input.parse({
      areas: ['NL'],
      from: '2026-12-01',
      to: '2026-12-20',
    });
    const units = getServices().units();
    const { byCode } = units;
    const { stopped, whole } = await leaveHalfWay(
      (signal) =>
        searchOutages.handler(input, createMockContext({ errors: searchOutages.errors, signal })),
      (step) => {
        vi.spyOn(units, 'byCode').mockImplementation((...args) => {
          step();
          return byCode(...args);
        });
      },
    );
    expect(whole).toBeGreaterThanOrEqual(6000);
    expect(stopped).toBeLessThan((whole * 3) / 4);
  });
});
