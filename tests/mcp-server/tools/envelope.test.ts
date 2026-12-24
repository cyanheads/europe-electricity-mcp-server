/**
 * @fileoverview What every answer about prices, generation, load and flows says of its files: which are loading, old or
 * failed, and why nothing could be loaded. Also that a cancelled call stops.
 * @module tests/mcp-server/tools/envelope
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import { getFlows } from '@/mcp-server/tools/definitions/get-flows.tool.js';
import { getGeneration } from '@/mcp-server/tools/definitions/get-generation.tool.js';
import { getHydroStorage } from '@/mcp-server/tools/definitions/get-hydro-storage.tool.js';
import { getImbalancePrices } from '@/mcp-server/tools/definitions/get-imbalance-prices.tool.js';
import { getLoad } from '@/mcp-server/tools/definitions/get-load.tool.js';
import { getPriceDrivers } from '@/mcp-server/tools/definitions/get-price-drivers.tool.js';
import { getPrices } from '@/mcp-server/tools/definitions/get-prices.tool.js';
import { listReference } from '@/mcp-server/tools/definitions/list-reference.tool.js';
import type { DatasetId } from '@/services/types.js';
import { eicOf, publishedPrices } from '../../fixtures/published/read-published.js';
import { missingFromText } from '../../helpers/surfaces.js';
import { useTools } from '../../helpers/use-tools.js';

const day = { from: '2026-07-01', to: '2026-07-01' };
const tools = useTools(
  {
    files: [
      { dataset: 'prices', period: '2026-06', duplicates: 3, sourceUpdated: 1_782_900_000 },
      { dataset: 'prices', period: '2026-07', duplicates: 4, sourceUpdated: 1_785_600_000 },
    ],
    series: publishedPrices('prices-2026-07'),
  },
  { now: '2026-12-24T05:00Z' },
);

describe('the files of an answer', () => {
  it('are credited with their newest export and the values that updates replaced', async () => {
    const answer = await tools.call(getPrices, { areas: ['DE-LU'], ...day, limit: 0 });
    expect(answer.data.source).toEqual({
      credit: 'Source: ENTSO-E Transparency Platform',
      datasets: [
        {
          id: 'prices',
          title: 'Day-ahead and intraday prices',
          licence: 'platform_terms',
          updated: '2026-08-01T16:00:00Z',
          duplicates_dropped: 7,
        },
      ],
    });
    expect(missingFromText(answer)).toEqual([]);
  });

  it('are named while they load, beside what the others hold', async () => {
    tools.setFile({ dataset: 'prices', period: '2026-07' }, 'loading');
    const answer = await tools.call(getPrices, { areas: ['DE-LU'], ...day });
    expect(answer.data).toMatchObject({
      outcome: 'loading',
      pending_files: ['prices 2026-07'],
      notice:
        'Not loaded yet: prices 2026-07. Until then the answer covers the loaded files only. Repeat the same call to continue; where notes says why a file failed, see to that first.',
    });
    expect(answer.data.coverage[0].gaps).toEqual([]);
    expect(missingFromText(answer)).toEqual([]);
  });

  it('are dated when a stored copy stands in for a newer one', async () => {
    const file = { dataset: 'prices', period: '2026-06' } as const;
    tools.setFile(file, { stale: 'The platform could not be reached.' });
    const answer = await tools.call(getPrices, { areas: ['DE-LU'], ...day, limit: 0 });
    expect(answer.data.outcome).toBe('complete');
    expect(answer.data.source.datasets[0]).toMatchObject({ stale_since: '2026-07-01T10:00:00Z' });
    expect(answer.data.notes).toContain(
      'Day-ahead and intraday prices, 2026-06: this is the stored copy of 2026-07-01T10:00:00Z. The platform could not be reached.',
    );
    expect(missingFromText(answer)).toEqual([]);
  });

  it('come with the cause when one of them failed', async () => {
    const failed = new McpError(JsonRpcErrorCode.ServiceUnavailable, 'The download was cut off.', {
      reason: 'upstream_unavailable',
    });
    tools.setFile({ dataset: 'prices', period: '2026-07' }, { failed });
    const { data } = await tools.call(getPrices, { areas: ['DE-LU'], ...day, limit: 0 });
    expect(data).toMatchObject({ outcome: 'loading', pending_files: ['prices 2026-07'] });
    expect(data.notes).toContain(
      'Day-ahead and intraday prices, 2026-07, could not be loaded: The download was cut off.',
    );
  });
});

describe('an area that never publishes what was asked for', () => {
  const WHERE = (dataset: string) =>
    `For the areas that do, call eurogrid_list_reference with topic "areas" and filter "${dataset}".`;

  it('is named once, with the call that lists the areas that do', async () => {
    const { data } = await tools.call(getHydroStorage, { areas: ['Germany'] });
    expect(data.outcome).toBe('not_reported');
    expect(data.notes).toEqual([
      `Germany doesn't publish "Energy stored in reservoirs and hydro storage plants, by week". ${WHERE('hydro_storage')}`,
    ]);
    const list = await tools.call(listReference, { topic: 'areas', filter: 'hydro_storage' });
    const codes = list.data.entries.map(({ code }: { code: string }) => code);
    expect(codes).toContain('NO');
    expect(codes).not.toContain('DE');
  });

  it('shares its note with the others of the answer', async () => {
    const answer = await tools.call(getPrices, { areas: ['Iceland', 'Georgia', 'DE-LU'], ...day });
    expect(answer.data.notes).toEqual([
      `Iceland and Georgia don't publish "Day-ahead and intraday prices". ${WHERE('prices')}`,
    ]);
    expect(missingFromText(answer)).toEqual([]);
  });

  it('is left to the note that names its country where that publishes it', async () => {
    const { data } = await tools.call(getImbalancePrices, { areas: ['DE_50HzT'], ...day });
    expect(data.notes.filter((note: string) => note.includes('publish "'))).toEqual([
      'DE_50HzT (50Hertz control area) doesn\'t publish "Imbalance prices" now. "Germany" does.',
    ]);
  });

  it('is not told apart from the others while files are loading', async () => {
    tools.setFile({ dataset: 'flows', period: '2026-07' }, 'loading');
    const { data } = await tools.call(getFlows, {
      area: 'Cyprus',
      from: '2026-07-02',
      to: '2026-07-02',
    });
    expect(data).toMatchObject({ outcome: 'loading', notes: [] });
  });
});

const CALLS = [
  ['get_prices', getPrices, 'prices', { areas: ['FR', 'ES'], to: '2026-07-07' }],
  ['get_price_drivers', getPriceDrivers, 'load_forecast', { area: 'FR', date: '2026-07-20' }],
  ['get_generation', getGeneration, 'generation', { areas: ['FR', 'ES'], to: '2026-07-07' }],
  ['get_load', getLoad, 'load', { areas: ['FR', 'ES'], to: '2026-07-07' }],
  ['get_flows', getFlows, 'flows', { area: 'FR', to: '2026-07-07' }],
  [
    'get_imbalance_prices',
    getImbalancePrices,
    'imbalance_prices',
    { areas: ['FR', 'ES'], to: '2026-07-07' },
  ],
] as const;

describe.each(CALLS)('%s', (_name, tool, dataset: DatasetId, args) => {
  it.each([
    ['credential_missing', JsonRpcErrorCode.ConfigurationError, 'Set ENTSOE_EMAIL and'],
    ['credential_rejected', JsonRpcErrorCode.ConfigurationError, 'Check ENTSOE_EMAIL and'],
    ['rate_limited', JsonRpcErrorCode.RateLimited, 'Wait the stated seconds'],
    ['upstream_unavailable', JsonRpcErrorCode.ServiceUnavailable, 'Repeat the same call'],
    ['upstream_format_changed', JsonRpcErrorCode.ServiceUnavailable, 'Update the server'],
    ['cache_error', JsonRpcErrorCode.InternalError, 'Check that the disk'],
  ])('fails as %s when nothing could be loaded, with a way out', async (reason, code, hint) => {
    const failed = new McpError(code, `Refused: ${reason}.`, { reason });
    for (const period of ['2026-06', '2026-07']) {
      tools.setFile({ dataset: 'prices', period }, { failed });
      tools.setFile({ dataset, period }, { failed });
    }
    const { error, text } = await tools.call(tool, args);
    expect(error).toMatchObject({ reason, message: `Refused: ${reason}.` });
    expect(error?.hint).toContain(hint);
    expect(text).toContain(hint);
  });

  it('stops when the call is cancelled', async () => {
    const controller = new AbortController();
    controller.abort(new Error('cancelled by the client'));
    const ctx = createMockContext({ errors: tool.errors, signal: controller.signal });
    const input = tool.input.parse(args);
    // The handler is called without the runner, which reports a cancellation whatever the handler does.
    const handler = tool.handler as (input: unknown, ctx: unknown) => Promise<unknown>;
    await expect(handler(input, ctx)).rejects.toThrow('cancelled by the client');
  });
});

describe('an area nobody knows', () => {
  it('is refused with near names, and with a call that finds the right one', async () => {
    const { error } = await tools.call(getPrices, { areas: ['Danemrk'], ...day });
    expect(error?.reason).toBe('area_not_found');
    expect(error?.message).toContain('closest: Danmark');
    expect(error?.hint).toBe(
      'Call eurogrid_list_reference with topic "areas" and part of the name as filter, then pass a returned code.',
    );
    const list = await tools.call(listReference, { topic: 'areas', filter: 'Denm' });
    const codes = list.data.entries.map(({ code }: { code: string }) => code);
    expect(codes).toContain('DK1');
  });

  it('is listed beside the ones that were found, its Markdown inert', async () => {
    const answer = await tools.call(getPrices, { areas: ['DE-LU', 'a|b [x](y) `c`'], ...day });
    expect(answer.data.unresolved).toEqual([{ input: 'a|b [x](y) `c`', closest: [] }]);
    expect(answer.data.summary).toMatchObject([{ area: 'DE_LU' }]);
    expect(answer.text).toContain('a\\|b \\[x\\](y) \\`c\\`');
    expect(missingFromText(answer)).toEqual([]);
  });

  it('is told by its EIC code as well', async () => {
    const { data } = await tools.call(getPrices, { areas: [eicOf('DE_LU')], ...day, limit: 0 });
    expect(data.areas).toMatchObject([{ code: 'DE_LU' }]);
  });
});
