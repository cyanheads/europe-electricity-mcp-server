/**
 * @fileoverview What the data tools have in common: how they refuse a table that can't be made, and that a long answer stops
 * when its caller does.
 * @module tests/mcp-server/tools/every-tool.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getLoad } from '@/mcp-server/tools/definitions/get-load.tool.js';
import { toolDefinitions } from '@/mcp-server/tools/definitions/index.js';
import { searchOutages } from '@/mcp-server/tools/definitions/search-outages.tool.js';
import { getServices } from '@/services/app-services.js';
import { eicOf } from '../../fixtures/published/read-published.js';
import type { SeedNotice, SeedSeries } from '../../helpers/seed-cache.js';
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

  it('is an input of seven tools', () => {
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
