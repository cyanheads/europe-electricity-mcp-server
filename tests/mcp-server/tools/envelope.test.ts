/**
 * @fileoverview What every answer about prices, generation, load and flows says of its files: which are loading, old or
 * failed, and why nothing could be loaded. Also that a cancelled call stops.
 * @module tests/mcp-server/tools/envelope
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import { AREAS } from '@/data/areas.generated.js';
import { getFlows } from '@/mcp-server/tools/definitions/get-flows.tool.js';
import { getGeneration } from '@/mcp-server/tools/definitions/get-generation.tool.js';
import { getHydroStorage } from '@/mcp-server/tools/definitions/get-hydro-storage.tool.js';
import { getImbalancePrices } from '@/mcp-server/tools/definitions/get-imbalance-prices.tool.js';
import { getLoad } from '@/mcp-server/tools/definitions/get-load.tool.js';
import { getPriceDrivers } from '@/mcp-server/tools/definitions/get-price-drivers.tool.js';
import { getPrices } from '@/mcp-server/tools/definitions/get-prices.tool.js';
import { listReference } from '@/mcp-server/tools/definitions/list-reference.tool.js';
import { type AreaCoverage, buildSeriesEnvelope, gapsNotice } from '@/mcp-server/tools/envelope.js';
import type { AreaRecord, CoverageEntry, DatasetId } from '@/services/types.js';
import { eicOf, publishedPrices } from '../../fixtures/published/read-published.js';
import { missingFromText } from '../../helpers/surfaces.js';
import { useTools } from '../../helpers/use-tools.js';
import { sec } from '../../services/series/series-of.js';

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

describe('gaps_limit and gaps_total in buildSeriesEnvelope', () => {
  const deArea = AREAS.find(({ code }) => code === 'DE_LU') as AreaRecord;
  const baseStart = sec('2026-07-01T00:00Z');
  const makeGaps = (count: number, startSec = baseStart): CoverageEntry['gaps'] =>
    Array.from({ length: count }, (_, i) => ({
      span: { from: startSec + i * 7200, to: startSec + i * 7200 + 3600 },
      state: 'missing',
    }));
  const makeCoverage = (gapCounts: readonly number[]): AreaCoverage[] =>
    gapCounts.map((count, i) => ({
      area: deArea,
      zone: 'UTC',
      entry: {
        area: `A${i}`,
        dataset: 'prices',
        outcome: count === 0 ? 'complete' : 'partial',
        intervalMinutes: 60,
        expected: Math.max(24, count * 2),
        present: Math.max(24, count * 2) - count,
        newest: baseStart + 86_400,
        gaps: makeGaps(count),
      },
    }));
  const build = (coverage: readonly AreaCoverage[], gapsLimit?: number | 'all') =>
    buildSeriesEnvelope(createMockContext(), {
      coverage,
      defaulted: false,
      ensured: [],
      gapsLimit,
      resolution: { areas: [{ input: null, record: deArea }], notes: [], unresolved: [] },
      searched: [],
      use: 'price',
      window: { from: '2026-07-01', to: '2026-07-02' },
    });

  it('shares 100 gaps across entries with gaps (floor 3), leaving shorter lists and 0-gap entries uncut', async () => {
    // 1 gapped entry (10 gaps) + 39 complete entries -> cap = floor(100/1) = 100 -> uncut.
    const lone = await build(makeCoverage([10, ...Array(39).fill(0)]));
    expect(lone.coverage[0]?.gaps).toHaveLength(10);
    expect(lone.coverage[0]).not.toHaveProperty('gaps_total');
    expect(gapsNotice(lone)).toBeUndefined();

    // 1 gapped entry (105 gaps) + 39 complete entries -> cap = 100 -> cut to first 100 in order.
    const over100 = await build(makeCoverage([105, ...Array(39).fill(0)]));
    expect(over100.coverage[0]?.gaps).toHaveLength(100);
    expect(over100.coverage[0]?.gaps[0]?.start).toBe('2026-07-01T00:00:00+00:00');
    expect(over100.coverage[0]?.gaps[99]?.start).toBe('2026-07-09T06:00:00+00:00');
    expect(over100.coverage[0]?.gaps_total).toBe(105);
    expect(over100.coverage[1]).not.toHaveProperty('gaps_total');
    expect(gapsNotice(over100)).toBe(
      'Coverage lists 100 of 105 gaps. For all of them, pass gaps_limit 105.',
    );

    // 20 gapped entries -> cap = floor(100/20) = 5.
    const twenty = await build(makeCoverage([8, 5, 2, ...Array(17).fill(6)]));
    expect(twenty.coverage[0]?.gaps).toHaveLength(5);
    expect(twenty.coverage[0]?.gaps_total).toBe(8);
    expect(twenty.coverage[1]?.gaps).toHaveLength(5);
    expect(twenty.coverage[1]).not.toHaveProperty('gaps_total');
    expect(twenty.coverage[2]?.gaps).toHaveLength(2);
    expect(twenty.coverage[2]).not.toHaveProperty('gaps_total');
    expect(gapsNotice(twenty)).toBe(
      'Coverage lists 97 of 117 gaps. For all of them, pass gaps_limit 8.',
    );

    // 30 gapped entries + 44 complete entries (total 185, max 51) -> cap = max(3, floor(100/30)) = 3.
    const thirty = await build(
      makeCoverage([
        51,
        ...Array(20).fill(5),
        ...Array(5).fill(4),
        ...Array(3).fill(3),
        5,
        ...Array(44).fill(0),
      ]),
    );
    const listed30 = thirty.coverage.reduce((sum, e) => sum + e.gaps.length, 0);
    expect(listed30).toBe(90);
    expect(thirty.coverage[0]?.gaps).toHaveLength(3);
    expect(thirty.coverage[0]?.gaps_total).toBe(51);
    expect(thirty.coverage[26]).not.toHaveProperty('gaps_total');
    expect(gapsNotice(thirty)).toBe(
      'Coverage lists 90 of 185 gaps. For all of them, pass gaps_limit 51.',
    );

    // 58 gapped entries + 20 complete entries -> floor 3: max(3, floor(100/58)) = 3.
    const fiftyEight = await build(
      makeCoverage([72, 1, 2, ...Array(55).fill(4), ...Array(20).fill(0)]),
    );
    expect(fiftyEight.coverage[0]?.gaps).toHaveLength(3);
    expect(fiftyEight.coverage[0]?.gaps_total).toBe(72);
    expect(fiftyEight.coverage[1]?.gaps).toHaveLength(1);
    expect(fiftyEight.coverage[1]).not.toHaveProperty('gaps_total');
    expect(fiftyEight.coverage[2]?.gaps).toHaveLength(2);
    expect(fiftyEight.coverage[2]).not.toHaveProperty('gaps_total');
    expect(gapsNotice(fiftyEight)).toBe(
      'Coverage lists 171 of 295 gaps. For all of them, pass gaps_limit 72.',
    );
  });

  it('handles gaps_limit 0, 1, >= max, and uncut ("all")', async () => {
    const cov = makeCoverage([0, 1, 5]);

    const zero = await build(cov, 0);
    expect(zero.coverage[0]).not.toHaveProperty('gaps_total');
    expect(zero.coverage[0]?.gaps).toEqual([]);
    expect(zero.coverage[1]).toMatchObject({ gaps: [], gaps_total: 1 });
    expect(zero.coverage[2]).toMatchObject({ gaps: [], gaps_total: 5 });
    expect(gapsNotice(zero)).toBe(
      'Coverage lists 0 of 6 gaps. For all of them, pass gaps_limit 5.',
    );

    // Singular 1 gap total with gaps_limit 0.
    const oneGapZero = await build(makeCoverage([1]), 0);
    expect(oneGapZero.coverage[0]).toMatchObject({ gaps: [], gaps_total: 1 });
    expect(gapsNotice(oneGapZero)).toBe(
      'Coverage lists 0 of 1 gap. To list it, pass gaps_limit 1.',
    );

    // All 0-gap entries with gaps_limit 0 -> no gaps_total, no notice.
    const cleanZero = await build(makeCoverage([0, 0]), 0);
    expect(cleanZero.coverage.every((e) => !('gaps_total' in e))).toBe(true);
    expect(gapsNotice(cleanZero)).toBeUndefined();

    // gaps_limit 1 -> 1-gap entry stays uncut; 5-gap entry is cut to first gap.
    const one = await build(cov, 1);
    expect(one.coverage[0]).not.toHaveProperty('gaps_total');
    expect(one.coverage[1]).not.toHaveProperty('gaps_total');
    expect(one.coverage[1]?.gaps).toHaveLength(1);
    expect(one.coverage[2]?.gaps).toHaveLength(1);
    expect(one.coverage[2]?.gaps[0]?.start).toBe('2026-07-01T00:00:00+00:00');
    expect(one.coverage[2]?.gaps_total).toBe(5);
    expect(gapsNotice(one)).toBe('Coverage lists 2 of 6 gaps. For all of them, pass gaps_limit 5.');

    // gaps_limit >= max -> uncut, no gaps_total, no notice.
    const full = await build(cov, 5);
    expect(full.coverage.every((e) => !('gaps_total' in e))).toBe(true);
    expect(full.coverage[2]?.gaps).toHaveLength(5);
    expect(gapsNotice(full)).toBeUndefined();

    // gapsLimit: 'all' keeps even 120 gaps uncut.
    const all = await build(makeCoverage([30, 30, 30, 30]), 'all');
    expect(all.coverage.every((e) => e.gaps.length === 30 && !('gaps_total' in e))).toBe(true);
    expect(gapsNotice(all)).toBeUndefined();
  });

  it('keeps outcome, counts, newest and may_explain invariant when gaps are cut (even past the matched gap)', async () => {
    // Gap 0 is on 2026-07-01; gap 4 is on 2026-12-19, which matches the dated issue.
    tools.setIssues([
      {
        category: 'Missing data',
        id: '9485128',
        reported: '2026-12-21',
        text: 'Missing prices on 19.12.2026.',
        title: '[19.12.2026] Missing Day-ahead Prices [12.1.D] for multiple bidding zones',
        updated: '2026-12-21',
        url: 'https://example.org/issues#9485128',
      },
    ]);
    const cov: AreaCoverage[] = [
      {
        area: deArea,
        zone: 'UTC',
        entry: {
          area: 'DE_LU',
          dataset: 'prices',
          outcome: 'partial',
          intervalMinutes: 60,
          expected: 100,
          present: 95,
          newest: sec('2026-12-20T00:00Z'),
          gaps: [
            ...makeGaps(4, sec('2026-07-01T00:00Z')),
            {
              span: { from: sec('2026-12-19T00:00Z'), to: sec('2026-12-19T01:00Z') },
              state: 'missing',
            },
          ],
        },
      },
    ];
    const full = await build(cov, 'all');
    const one = await build(cov, 1);
    const zero = await build(cov, 0);

    for (const variant of [full, one, zero]) {
      expect(variant.outcome).toBe('partial');
      expect(variant.coverage[0]).toMatchObject({
        outcome: 'partial',
        intervals_expected: 100,
        intervals_present: 95,
        newest: '2026-12-20T00:00:00+00:00',
        may_explain: [expect.objectContaining({ id: '9485128' })],
      });
    }
    expect(full.coverage[0]?.gaps).toHaveLength(5);
    expect(one.coverage[0]).toMatchObject({ gaps_total: 5 });
    expect(one.coverage[0]?.gaps).toHaveLength(1);
    expect(zero.coverage[0]).toMatchObject({ gaps: [], gaps_total: 5 });
  });
});
