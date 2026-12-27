/**
 * @fileoverview What is out of service: published cases first, then every filter, order and page on notices written here.
 * @module tests/mcp-server/tools/definitions/search-outages.tool.test
 */

import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dataframeDescribe } from '@/mcp-server/tools/definitions/dataframe-describe.tool.js';
import { dataframeQuery } from '@/mcp-server/tools/definitions/dataframe-query.tool.js';
import { searchOutages } from '@/mcp-server/tools/definitions/search-outages.tool.js';
import type { NoticeVersion, StoredNotice } from '@/services/types.js';
import {
  eicOf,
  publishedNotices,
  publishedUnits,
} from '../../../fixtures/published/read-published.js';
import type { SeedNotice } from '../../../helpers/seed-cache.js';
import { missingFromText } from '../../../helpers/surfaces.js';
import { type Tools, useTools } from '../../../helpers/use-tools.js';
import { sec } from '../../../services/series/series-of.js';

const DE = eicOf('DE_LU');
const NL = eicOf('NL');
const FI = eicOf('FI');
const DK1 = eicOf('DK1');

afterEach(() => {
  vi.unstubAllEnvs();
});

const idsOf = ({ data }: { data: any }): string[] => data.rows.map((row: any) => row.notice_id);

describe('published outages', () => {
  const inJuly = (notice: StoredNotice): SeedNotice => ({ ...notice, month: '2026-07' });
  const tools = useTools(
    {
      files: (['generation_outages', 'transmission_outages'] as const).map((dataset) => ({
        dataset,
        period: '2026-06',
      })),
      notices: [
        ...publishedNotices('outages-french-nuclear-2026-07'),
        ...publishedNotices('outages-filed-twice-2026-07'),
        ...publishedNotices('outages-norway-germany-2026-07'),
      ].map(inJuly),
      units: publishedUnits(),
    },
    { now: '2026-07-07T10:00:30Z' },
  );
  const JULY = { from: '2026-07-01T00:00Z', to: '2026-08-01T00:00Z' };

  it('says how much French nuclear capacity is out right now, and until when', async () => {
    const answer = await tools.call(searchOutages, { areas: ['France'], fuels: ['nuclear'] });
    const { data } = answer;
    expect(data.outcome).toBe('complete');
    expect(data.window).toEqual({
      from: '2026-07-07T12:00:00+02:00',
      to: '2026-07-07T12:00:00+02:00',
    });
    expect(data.totals.notices).toBe(21);
    expect(data.totals.by_fuel).toEqual([
      {
        fuel: 'nuclear',
        units: 21,
        units_at_zero: 12,
        unavailable_mw: 15_550,
        installed_mw: 22_675,
        units_without_installed: 0,
      },
    ]);
    // Two units of 1,330 MW are fully out; the one whose code comes first leads.
    expect(data.totals.largest_units[0]).toEqual({
      unit: 'PALUEL 1',
      code: '17W100P100P0139E',
      area: 'FR',
      fuel: 'nuclear',
      notices: 1,
      installed_mw: 1330,
      unavailable_mw: 1330,
      expected_end: '2026-09-12T08:15:00+02:00',
    });
    expect(data.rows[0]).not.toHaveProperty('unavailable_mwh');
    expect(missingFromText(answer)).toEqual([]);
  });

  it('counts the energy lost to one cause once where notices overlap', async () => {
    const answer = await tools.call(searchOutages, {
      areas: ['France'],
      fuels: ['nuclear'],
      text: 'environ',
      ...JULY,
      limit: 100,
    });
    const { data } = answer;
    expect(data.totals.notices).toBe(64);
    expect(data.totals.by_fuel).toMatchObject([
      { fuel: 'nuclear', units: 13, unavailable_mwh: 2_790_112.6 },
    ]);
    expect(data.totals.largest_units[0]).toMatchObject({
      unit: 'CHOOZ 2',
      unavailable_mwh: 759_375,
    });
    const oneByOne = data.rows.reduce((sum: number, row: any) => sum + row.unavailable_mwh, 0);
    expect(oneByOne).toBeCloseTo(2_817_307.2, 0);
    expect(data.notes).toContain(
      'The totals cover the matching notices only. While a unit is also out for another reason, its loss still counts in full here.',
    );
    expect(missingFromText(answer)).toEqual([]);
  });

  it('totals every unit by fuel, and names the 25 that lost most, with a notice for the rest', async () => {
    const answer = await tools.call(searchOutages, { areas: ['France'], ...JULY, limit: 0 });
    const { data } = answer;
    expect(data.totals.by_fuel).toMatchObject([{ fuel: 'nuclear', units: 30 }]);
    expect(data.totals.largest_units).toHaveLength(25);
    expect(data.notice).toBe('largest_units lists 25 of 30 units. For more, pass units_limit.');
    expect(missingFromText(answer)).toEqual([]);

    // Raising units_limit returns every unit without a truncation notice.
    const all = await tools.call(searchOutages, {
      areas: ['France'],
      ...JULY,
      limit: 0,
      units_limit: 50,
    });
    expect(all.data.totals.largest_units).toHaveLength(30);
    expect(all.data.totals.by_fuel).toEqual(data.totals.by_fuel);
    expect(all.data.totals.by_day).toEqual(data.totals.by_day);
    expect(all.data.notice).toBeUndefined();
    expect(missingFromText(all)).toEqual([]);

    // Exact boundary and string form both return all 30 without a notice.
    const exact = await tools.call(searchOutages, {
      areas: ['France'],
      ...JULY,
      limit: 0,
      units_limit: '30',
    });
    expect(exact.data.totals.largest_units).toHaveLength(30);
    expect(exact.data.notice).toBeUndefined();

    // Smaller units_limit truncates to that count and names it.
    const ten = await tools.call(searchOutages, {
      areas: ['France'],
      ...JULY,
      limit: 0,
      units_limit: 10,
    });
    expect(ten.data.totals.largest_units).toHaveLength(10);
    expect(ten.data.notice).toBe('largest_units lists 10 of 30 units. For more, pass units_limit.');
    expect(missingFromText(ten)).toEqual([]);

    // units_limit: 0 returns an empty list with no truncation notice.
    const none = await tools.call(searchOutages, {
      areas: ['France'],
      ...JULY,
      limit: 0,
      units_limit: 0,
    });
    expect(none.data.totals.largest_units).toEqual([]);
    expect(none.data.totals.by_fuel).toEqual(data.totals.by_fuel);
    expect(none.data.notice).toBeUndefined();
    expect(missingFromText(none)).toEqual([]);
  });

  it('gives the wording operators use when the words asked for find nothing', async () => {
    const { data, text } = await tools.call(searchOutages, {
      areas: ['France'],
      fuels: ['nuclear'],
      text: 'river temperature',
      ...JULY,
    });
    expect(data).toMatchObject({ outcome: 'complete', rows: [], total_rows: 0 });
    expect(data.notice).toContain('None of the 83 notices in force in this window in these areas');
    expect(data.notice).toContain('There are 83 without text.');
    expect(data.notice).toContain(
      `"Causes externes liées à l'environnement ------------ Environmental issues." (57)`,
    );
    expect(text).toContain('Environmental issues.');
    expect(data.notice.match(/" \(\d+\)/g)).toHaveLength(5);
  });

  it('lists a power plant outage filed for the zone and the control area once', async () => {
    const answer = await tools.call(searchOutages, {
      asset: 'BERGKAMEN_A',
      from: '2026-07-13',
      to: '2026-07-16',
    });
    expect(answer.data.rows).toMatchObject([
      {
        notice_id: 'DjVXMyowhtqqWbwNHdr8dw',
        also_filed_as: ['xZEw1zozhVgfj3A3_osy-A'],
        area: 'DE_LU',
        available_mw: 220,
        installed_mw: 717,
        unavailable_mw: 497,
      },
    ]);
    expect(missingFromText(answer)).toEqual([]);
  });

  it('lists a border outage filed at both levels once', async () => {
    const { data } = await tools.call(searchOutages, {
      kind: 'transmission',
      asset: 'Grohnde-Wuergassen 2',
      from: '2026-07',
      to: '2026-07',
    });
    expect(data.rows).toMatchObject([
      {
        notice_id: 'YNk8bNgO8zMHyxIR3at-UA',
        also_filed_as: ['9NMqTZnx8SFmFJV1KQDNRg'],
        area: 'DE_LU',
        counterpart: 'DK1',
        remaining_transfer_mw: 2500,
      },
    ]);
  });

  it('finds a notice that only a control area filed when its price zone is asked for', async () => {
    const { data } = await tools.call(searchOutages, {
      kind: 'transmission',
      areas: ['DE-LU'],
      counterpart: 'NL',
      from: '2026-07-31',
      to: '2026-07-31',
    });
    expect(data.rows).toMatchObject([
      {
        notice_id: '-RHjxF4igpWrD6hPNXMi4Q',
        area: 'DE_TenneT_GER',
        counterpart: 'NL',
        remaining_transfer_mw: 553,
      },
    ]);
  });

  it('puts a dead cable before a border that can still carry something', async () => {
    const answer = await tools.call(searchOutages, {
      kind: 'transmission',
      areas: ['NO2'],
      counterpart: 'Germany',
      from: '2026-07',
      to: '2026-07',
      include_segments: true,
    });
    const { data } = answer;
    expect(data.rows.map((row: any) => [row.notice_id, row.remaining_transfer_mw])).toEqual([
      ['xPlVrYJgTJFGeF5vybGk8w', 0],
      ['yiA2dspRwCnzAtZpKVheDg', 0],
      // Equal losses: the newest report first, and at one moment by id.
      ['-P3dIpPO2FzlV_FE_qzMIQ', 1444],
      ['R81GZKShdo2f7MUQReoq0A', 1444],
      ['oO4aEyTOd7hQAAPXNjagWw', 1444],
      ['LRdbPhcgQ9zZH-0NXT92Yg', 1444],
    ]);
    expect(data.rows[0]).toMatchObject({
      asset: 'Nordlink (Tonstad-Wilster)',
      area: 'NO2',
      counterpart: 'DE_LU',
      type: 'forced',
      start: '2026-07-19T11:56:00+02:00',
      expected_end: '2026-07-19T18:30:00+02:00',
      segments: [
        { start: '2026-07-19T11:56:00+02:00', end: '2026-07-19T17:30:00+02:00', mw: 685 },
        { start: '2026-07-19T17:30:00+02:00', end: '2026-07-19T18:30:00+02:00', mw: 0 },
      ],
    });
    expect(data.rows[1]).toMatchObject({ area: 'DE_LU', counterpart: 'NO2' });
    expect(data.totals).toEqual({ notices: 6 });
    expect(missingFromText(answer)).toEqual([]);
  });
});

/** One step from start to end at `mw` left, written as `2026-12-20T00:00Z`. */
const step = (start: string, end: string, mw: number | null): [number, number, number | null] => [
  sec(start),
  sec(end),
  mw,
];
const generation = (
  instance: string,
  segments: SeedNotice['segments'],
  more: Partial<SeedNotice> = {},
): SeedNotice => ({
  dataset: 'generation_outages',
  month: '2026-12',
  area: DE,
  assetType: 'GENERATION',
  fuel: 'gas',
  instance,
  published: sec('2026-12-01T00:00Z'),
  segments,
  type: 'Planned',
  ...more,
});
const border = (
  instance: string,
  segments: SeedNotice['segments'],
  more: Partial<SeedNotice> = {},
): SeedNotice => ({
  ...generation(instance, segments, more),
  dataset: 'transmission_outages',
  partner: NL,
  assetType: 'AC Link',
  fuel: null,
  ...more,
});

const COMMENT =
  'Revision | Block `A` *now*\n- see [plan](https://example.test/x) <b>wichtig</b>\nKühlwasser';
const DAY24 = { from: '2026-12-24', to: '2026-12-24' };
const NOW = { from: '2026-12-24T05:00Z', to: '2026-12-24T05:00Z' };

const version = (over: Partial<NoticeVersion> & Pick<NoticeVersion, 'version'>): NoticeVersion => ({
  comment: '',
  end: sec('2026-12-26T00:00Z'),
  published: sec('2026-12-10T08:00Z'),
  reason: 'Failure',
  repeats: 0,
  segments: [step('2026-12-22T00:00Z', '2026-12-26T00:00Z', 200)],
  start: sec('2026-12-22T00:00Z'),
  status: 'Active',
  type: 'Forced',
  ...over,
});

/** In an order that no sort returns. In force now: BETA, ALPHA-1, ALPHA-2, HEL and NOMW. */
const NOTICES: SeedNotice[] = [
  generation('BETA', [step('2026-12-22T00:00Z', '2026-12-26T00:00Z', 200)], {
    assetCodes: 'U-BETA',
    assetNames: 'Beta 1',
    fuel: 'hard_coal',
    published: sec('2026-12-23T08:00Z'),
    reason: 'Unforeseen problem',
    type: 'Forced',
    version: 4,
    history: [
      version({ version: 1, repeats: 1 }),
      version({
        version: 3,
        published: sec('2026-12-12T08:00Z'),
        comment: 'Turbine',
        segments: [
          step('2026-12-22T00:00Z', '2026-12-24T00:00Z', 150),
          step('2026-12-24T00:00Z', '2026-12-26T00:00Z', 0),
        ],
      }),
      version({
        version: 4,
        published: sec('2026-12-23T08:00Z'),
        reason: 'Unforeseen problem',
      }),
    ],
  }),
  generation('ALPHA-1', [step('2026-12-20T00:00Z', '2026-12-28T00:00Z', 100)], {
    assetCodes: 'U-ALPHA-A',
    assetNames: 'Alpha A',
    comment: COMMENT,
    published: sec('2026-12-19T10:00Z'),
    reason: 'Foreseen Maintenance',
  }),
  generation('NOMW', [step('2026-12-23T00:00Z', '2026-12-24T10:00Z', 50)], {
    area: NL,
    assetCodes: 'U-NOMW',
    assetNames: 'Keno',
    published: sec('2026-12-22T10:00Z'),
    type: 'Forced',
  }),
  generation('ALPHA-2', [step('2026-12-24T00:00Z', '2026-12-24T12:00Z', 0)], {
    assetCodes: 'U-ALPHA-A',
    assetNames: 'Alpha A',
    published: sec('2026-12-24T01:00Z'),
    reason: 'Failure',
    comment: 'Turbinenschaden: l’alternateur',
    type: 'Forced',
  }),
  generation('HEL', [step('2026-12-24T04:00Z', '2027-01-05T00:00Z', 40)], {
    area: FI,
    assetCodes: 'U-HEL',
    assetNames: 'Hanasaari Ä',
    fuel: 'biomass',
    published: sec('2026-12-05T00:00Z'),
  }),
  generation('LATER', [step('2026-12-27T00:00Z', '2026-12-29T00:00Z', 0)], {
    assetCodes: 'U-ALPHA-B',
    assetNames: 'Alpha B',
  }),
  generation('OVER', [step('2026-12-23T00:00Z', '2026-12-24T05:00Z', 0)], {
    assetCodes: 'U-ALPHA-B',
    assetNames: 'Alpha B',
  }),
  generation('GONE', [step('2026-12-22T00:00Z', '2026-12-30T00:00Z', 0)], {
    assetCodes: 'U-ALPHA-B',
    assetNames: 'Alpha B',
    status: 'Withdrawn',
  }),
  generation('CALLED-OFF', [step('2026-12-22T00:00Z', '2026-12-30T00:00Z', 0)], {
    assetCodes: 'U-ALPHA-B',
    assetNames: 'Alpha B',
    status: 'Cancelled',
  }),
  // Its newest version lies in the last days of the month; the one before covered the 24th.
  generation('MOVED', [step('2026-12-30T00:00Z', '2026-12-31T00:00Z', 0)], {
    assetCodes: 'U-ALPHA-B',
    assetNames: 'Alpha B',
    version: 2,
    history: [
      version({
        version: 1,
        type: 'Planned',
        segments: [step('2026-12-24T00:00Z', '2026-12-25T00:00Z', 30)],
        start: sec('2026-12-24T00:00Z'),
        end: sec('2026-12-25T00:00Z'),
      }),
      version({
        version: 2,
        type: 'Planned',
        segments: [step('2026-12-30T00:00Z', '2026-12-31T00:00Z', 0)],
        start: sec('2026-12-30T00:00Z'),
        end: sec('2026-12-31T00:00Z'),
      }),
    ],
  }),
  border('DE-NL', [step('2026-12-24T00:00Z', '2026-12-25T00:00Z', 900)], {
    assetCodes: 'L-1',
    assetNames: 'Diele - Meeden',
  }),
  border('NL-DE', [step('2026-12-24T00:00Z', '2026-12-25T00:00Z', 700)], {
    area: NL,
    partner: DE,
    assetCodes: 'L-1',
    assetNames: 'Diele - Meeden',
  }),
  border('DK-DE', [step('2026-12-24T00:00Z', '2026-12-25T00:00Z', 300)], {
    area: DK1,
    partner: DE,
    assetCodes: 'L-2',
    assetNames: 'Kassø - Audorf',
  }),
  border('LINE', [step('2026-12-24T00:00Z', '2026-12-25T00:00Z', 250)], {
    dataset: 'transmission_asset_outages',
    assetCodes: 'L-3',
    assetNames: 'Ganderkesee',
    installedMw: 1790,
    partner: null,
  }),
  generation('WIND', [step('2026-12-24T00:00Z', '2026-12-25T00:00Z', 123)], {
    dataset: 'offshore_grid_outages',
    assetCodes: 'W-1',
    assetNames: 'BorWin 9',
    assetType: 'DC Link',
    fuel: null,
    installedMw: 900,
    type: null,
  }),
];

const unit = (unitCode: string, unitName: string, more: object = {}) => ({
  area: DE,
  fuel: 'gas',
  location: 'Musterstadt',
  plantCode: 'P-ALPHA',
  plantMw: 800,
  plantName: 'Kraftwerk Alpha',
  status: 'COMMISSIONED',
  unitCode,
  unitName,
  ...more,
});

const SEED = {
  files: (
    ['generation_outages', 'transmission_outages', 'transmission_asset_outages'] as const
  ).map((dataset) => ({ dataset, period: '2026-11' })),
  notices: NOTICES,
  units: [
    unit('U-ALPHA-A', 'Alpha A', { unitMw: 500 }),
    unit('U-ALPHA-B', 'Alpha B', { unitMw: 300 }),
    unit('U-BETA', 'Beta 1', {
      fuel: 'hard_coal',
      location: 'Völklingen',
      plantCode: 'P-BETA',
      plantMw: 600,
      plantName: 'Beta',
      unitMw: 600,
    }),
    unit('U-NOMW', 'Keno', { area: NL, plantCode: 'P-NOMW', plantMw: null, plantName: 'Keno' }),
    unit('U-HEL', 'Hanasaari Ä', {
      area: FI,
      fuel: 'biomass',
      location: 'Helsinki',
      plantCode: 'P-HEL',
      plantMw: 200,
      plantName: 'Hanasaari',
      unitMw: 200,
    }),
  ],
};

describe('a plant whose rating lapses while its unit stays registered', () => {
  const from = '2026-12-23T22:00Z';
  const change = '2026-12-23T23:00Z';
  const to = '2026-12-24T00:00Z';
  const tools = useTools(
    {
      units: [
        unit('U', 'Unit', { unitMw: 500, validTo: sec(change) }),
        unit('U', 'Unit', { unitMw: 500, plantMw: null, validFrom: sec(change) }),
      ],
      notices: [
        generation('plant', [step(from, change, 600)], {
          assetCodes: 'P-ALPHA',
          assetType: 'PRODUCTION',
        }),
        generation('unit', [step(change, to, 0)], { assetCodes: 'U' }),
      ],
    },
    { now: '2026-12-25T00:00Z' },
  );

  it('knows the loss on each side of the change', async () => {
    const first = await tools.call(searchOutages, { from, to: change });
    const second = await tools.call(searchOutages, { from: change, to });
    expect(first.data.totals.by_fuel).toMatchObject([{ installed_mw: 800, unavailable_mwh: 200 }]);
    expect(second.data.totals.by_fuel).toMatchObject([{ installed_mw: 500, unavailable_mwh: 500 }]);
  });

  it('counts known unit losses when the plant rating is missing at the peak', async () => {
    const answer = await tools.call(searchOutages, { from, to });
    const { by_day, by_fuel, largest_units } = answer.data.totals;
    const loss = { unavailable_mw: 500, unavailable_mwh: 700 };
    expect(largest_units).toMatchObject([{ code: 'P-ALPHA', ...loss }]);
    expect(largest_units[0]).not.toHaveProperty('installed_mw');
    expect(by_day).toEqual([
      { date: '2026-12-23', unavailable_mwh: 200 },
      { date: '2026-12-24', unavailable_mwh: 500 },
    ]);
    expect(by_fuel).toMatchObject([{ ...loss, installed_mw: 0, units_without_installed: 1 }]);
    expect(answer.data.notes).toContain(
      'Registered capacity is unknown at peak loss for at least one entry. Totals include known unit losses.',
    );
    expect(answer.text).not.toContain("isn't known");
    expect(missingFromText(answer)).toEqual([]);
  });
});

describe('changes to installed capacity', () => {
  const from = '2026-12-24T00:00Z';
  const change = '2026-12-24T02:00Z';
  const to = '2026-12-24T04:00Z';
  const tools = useTools(
    {
      units: [
        { unitCode: 'A', unitMw: 300, validTo: sec(change) },
        { unitCode: 'A', unitMw: 600, validFrom: sec(change) },
      ],
      notices: [
        generation('changing', [step(from, change, 50), step(change, to, 100)], {
          assetCodes: 'A',
        }),
      ],
    },
    { canvas: true, now: '2026-12-25T00:00Z' },
  );

  it('uses a single peak step for both capacities and integrates every step on both surfaces', async () => {
    const args = { from, to, areas: ['DE-LU'] };
    const answer = await tools.call(searchOutages, {
      ...args,
      min_unavailable_mw: 500,
      stage: true,
    });
    const peak = { installed_mw: 600, unavailable_mw: 500, unavailable_mwh: 1500 };
    expect(answer.data.rows).toMatchObject([{ ...peak, available_mw: 100 }]);
    expect(answer.data.totals.by_fuel).toMatchObject([peak]);
    expect(missingFromText(answer)).toEqual([]);
    const result = await tools.call(dataframeQuery, { sql: `FROM ${answer.data.staged.table}` });
    expect(result.data.rows).toMatchObject([{ ...peak, available_mw: 100 }]);
    const over = await tools.call(searchOutages, { ...args, min_unavailable_mw: 501 });
    expect(over.data.rows).toEqual([]);
  });
});

describe('a search', () => {
  const tools: Tools = useTools(SEED, { canvas: true, now: '2026-12-24T05:00Z' });
  const search = (args: Record<string, unknown> = {}) => tools.call(searchOutages, args);

  it.each([
    ['text', ', ,'],
    ['asset', ', ,'],
    ['fuels', ', ,'],
    ['asset', '*'],
    ['text', '-------'],
    ['text', '('],
  ] as const)('rejects punctuation alone in %s before loading: %s', async (field, value) => {
    const { error, text } = await search({ [field]: value });
    expect(error?.reason).toBe('invalid_arguments');
    expect(text).toContain(field);
    expect(tools.loaded).toEqual([]);
  });

  it('returns what is out at this moment when called without arguments', async () => {
    const answer = await search();
    expect(idsOf(answer).sort()).toEqual(['ALPHA-1', 'ALPHA-2', 'BETA', 'HEL', 'NOMW']);
    expect(answer.data.window.from).toBe(answer.data.window.to);
    expect(new Date(answer.data.window.from).toISOString()).toBe('2026-12-24T05:00:00.000Z');
    expect(answer.data.areas.map(({ code }: any) => code).sort()).toEqual(['DE_LU', 'FI', 'NL']);
    expect(answer.data.source).toMatchObject({
      credit: 'Source: ENTSO-E Transparency Platform',
      datasets: [{ id: 'generation_outages' }, { id: 'units' }],
    });
    expect(tools.loaded).toEqual(['generation_outages 2026-12', 'units all']);
    expect(missingFromText(answer)).toEqual([]);
  });

  it('gives a row its figures, dates in the area’s clock and the operator’s words', async () => {
    const { data, text } = await search({ areas: ['Germany'], ...DAY24, asset: 'U-ALPHA-A' });
    expect(data.rows).toEqual([
      {
        notice_id: 'ALPHA-2',
        version: 1,
        published: '2026-12-24T02:00:00+01:00',
        status: 'active',
        asset: 'Alpha A',
        asset_code: 'U-ALPHA-A',
        asset_type: 'GENERATION',
        fuel: 'gas',
        area: 'DE_LU',
        type: 'forced',
        start: '2026-12-24T01:00:00+01:00',
        expected_end: '2026-12-24T13:00:00+01:00',
        available_mw: 0,
        installed_mw: 500,
        unavailable_mw: 500,
        unavailable_mwh: 6000,
        segment_count: 1,
        reason: 'Failure',
        comment: 'Turbinenschaden: l’alternateur',
      },
      {
        notice_id: 'ALPHA-1',
        version: 1,
        published: '2026-12-19T11:00:00+01:00',
        status: 'active',
        asset: 'Alpha A',
        asset_code: 'U-ALPHA-A',
        asset_type: 'GENERATION',
        fuel: 'gas',
        area: 'DE_LU',
        type: 'planned',
        start: '2026-12-20T01:00:00+01:00',
        expected_end: '2026-12-28T01:00:00+01:00',
        available_mw: 100,
        installed_mw: 500,
        unavailable_mw: 400,
        unavailable_mwh: 9600,
        segment_count: 1,
        reason: 'Foreseen Maintenance',
        comment: COMMENT,
      },
    ]);
    // Nothing the operator wrote is read as Markdown or HTML.
    expect(text).not.toMatch(/(?<!\\)(?:<b>|\[plan|\]\(|`A)/);
    expect(text).not.toMatch(/^- see/m);
    expect(text).toContain('Kühlwasser');
  });

  it('counts overlapping notices on one unit once in totals', async () => {
    const { data } = await search({ areas: ['Germany'], fuels: ['gas'], ...DAY24 });
    // The local day runs from 23:00Z. 500 MW are out from 00:00Z to 12:00Z and 400 MW in the other 12 hours.
    expect(data.totals).toEqual({
      notices: 3,
      by_fuel: [
        {
          fuel: 'gas',
          units: 2,
          units_at_zero: 2,
          unavailable_mw: 800,
          installed_mw: 800,
          units_without_installed: 0,
          unavailable_mwh: 12_600,
        },
      ],
      largest_units: [
        {
          unit: 'Alpha A',
          code: 'U-ALPHA-A',
          area: 'DE_LU',
          fuel: 'gas',
          notices: 2,
          installed_mw: 500,
          unavailable_mw: 500,
          unavailable_mwh: 10_800,
          expected_end: '2026-12-28T01:00:00+01:00',
        },
        // Six hours, to 05:00Z.
        {
          unit: 'Alpha B',
          code: 'U-ALPHA-B',
          area: 'DE_LU',
          fuel: 'gas',
          notices: 1,
          installed_mw: 300,
          unavailable_mw: 300,
          unavailable_mwh: 1800,
          expected_end: '2026-12-24T06:00:00+01:00',
        },
      ],
    });
  });

  describe('over more than one day', () => {
    it('gives the energy lost on each of them, in the area’s own time', async () => {
      const answer = await search({
        areas: ['Germany'],
        fuels: ['gas'],
        from: '2026-12-23',
        to: '2026-12-25',
      });
      const { totals } = answer.data;
      // Days run from 23:00Z. Alpha A loses 400 MW, and 500 from 00:00Z to 12:00Z on the 24th. Alpha B loses 300 MW from
      // 00:00Z on the 23rd to 05:00Z on the 24th: 23 hours of one day and 6 of the next.
      expect(totals.by_day).toEqual([
        { date: '2026-12-23', unavailable_mwh: 9600 + 6900 },
        { date: '2026-12-24', unavailable_mwh: 10_800 + 1800 },
        { date: '2026-12-25', unavailable_mwh: 9600 },
      ]);
      expect(totals.by_fuel).toMatchObject([{ fuel: 'gas', unavailable_mwh: 38_700 }]);
      expect(missingFromText(answer)).toEqual([]);
    });

    it('gives 0 for a day on which nothing was lost', async () => {
      const { data } = await search({ areas: ['Finland'], from: '2026-12-23', to: '2026-12-25' });
      // 160 MW from 06:00 on the 24th.
      expect(data.totals.by_day).toEqual([
        { date: '2026-12-23', unavailable_mwh: 0 },
        { date: '2026-12-24', unavailable_mwh: 2880 },
        { date: '2026-12-25', unavailable_mwh: 3840 },
      ]);
    });

    it('adds up areas by their own dates', async () => {
      const args = { from: '2026-12-24', to: '2026-12-25' };
      const { data } = await search({ areas: ['Finland', 'Germany'], ...args });
      // 24th: Alpha 12,600, Beta 400 MW for 24 hours, Hanasaari 2,880. 25th: Alpha A and Beta 9,600 each, Hanasaari 3,840.
      expect(data.totals.by_day).toEqual([
        { date: '2026-12-24', unavailable_mwh: 25_080 },
        { date: '2026-12-25', unavailable_mwh: 23_040 },
      ]);
    });

    it.each<[string, Record<string, unknown>]>([
      ['on one day', DAY24],
      ['at one moment', NOW],
      ['now, by the word for it', { from: 'now', to: 'now' }],
      ['now in mixed case', { from: 'NOW', to: 'now' }],
      ['where no loss is known', { areas: ['NL'], from: '2026-12-23', to: '2026-12-24' }],
      ['for borders', { kind: 'transmission', from: '2026-12-23', to: '2026-12-24' }],
      // Its days would all read 0.
      ['with a month that has no file', { from: '2026-10-20', to: '2026-12-24' }],
    ])('is not broken down %s', async (_what, args) => {
      const { data } = await search({ areas: ['DE'], ...args });
      expect(data.totals.notices).toBeGreaterThan(0);
      expect(data.totals).not.toHaveProperty('by_day');
      if (args.from === 'NOW') {
        expect(data.window.from).toBe(data.window.to);
        expect(data.rows[0]).not.toHaveProperty('unavailable_mwh');
      }
    });

    it('is not broken down before every file is loaded', async () => {
      const args = { areas: ['DE'], from: '2026-12-23', to: '2026-12-24' };
      expect((await search(args)).data.totals.by_day).toHaveLength(2);
      tools.setFile({ dataset: 'units', period: 'all' }, 'loading');
      const { data } = await search(args);
      expect(data.outcome).toBe('loading');
      expect(data.totals).not.toHaveProperty('by_day');
    });
  });

  it('leaves out what a unit without a registered capacity loses, and says so', async () => {
    const answer = await search({ areas: ['NL'], ...DAY24 });
    const { data } = answer;
    expect(data.rows).toHaveLength(1);
    expect(data.rows[0]).toMatchObject({ notice_id: 'NOMW', available_mw: 50 });
    for (const field of ['installed_mw', 'unavailable_mw', 'unavailable_mwh']) {
      expect(data.rows[0]).not.toHaveProperty(field);
    }
    expect(data.totals.by_fuel).toEqual([
      {
        fuel: 'gas',
        units: 1,
        units_at_zero: 0,
        unavailable_mw: 0,
        installed_mw: 0,
        units_without_installed: 1,
      },
    ]);
    expect(data.notes).toEqual([
      expect.stringMatching(/^The loss of 1 of the units in totals isn't known/),
    ]);
    expect(missingFromText(answer)).toEqual([]);
  });

  it('shows a Finnish outage in Finnish time', async () => {
    const { data } = await search({ areas: ['Finland'] });
    expect(data.rows[0]).toMatchObject({
      start: '2026-12-24T06:00:00+02:00',
      expected_end: '2027-01-05T02:00:00+02:00',
    });
    expect(data.window.from).toBe('2026-12-24T07:00:00+02:00');
  });

  describe('for a time', () => {
    it.each([
      ['a past moment', { from: '2026-12-21T12:00Z', to: '2026-12-21T12:00Z' }, ['ALPHA-1']],
      [
        'the moment a notice begins',
        { to: '2026-12-27T00:00Z', from: '2026-12-27T00:00Z' },
        ['LATER', 'ALPHA-1'],
      ],
      [
        'the moment a notice ends',
        { to: '2026-12-28T00:00Z', from: '2026-12-28T00:00Z' },
        ['LATER'],
      ],
      [
        'a window that starts as one ends',
        { from: '2026-12-24T05:00Z', to: '2026-12-24T06:00Z' },
        ['ALPHA-2', 'ALPHA-1', 'BETA'],
      ],
      [
        'a window one minute earlier',
        { from: '2026-12-24T04:59Z', to: '2026-12-24T06:00Z' },
        ['ALPHA-2', 'ALPHA-1', 'BETA', 'OVER'],
      ],
      ['a coming day', { from: '2026-12-29', to: '2026-12-29' }, ['LATER']],
      ['one day, by its older name', { date: '2026-12-21' }, ['ALPHA-1']],
    ])('finds the notices in force at %s', async (_what, window, ids) => {
      const { data } = await search({ areas: ['DE-LU'], ...window });
      expect(idsOf({ data }).sort()).toEqual([...ids].sort());
    });

    it('returns the bounds as sent, and the same rows when they are passed back', async () => {
      const first = await search({ areas: ['DE-LU'] });
      const again = await search({ areas: ['DE-LU'], ...first.data.window });
      expect(again.data.rows).toEqual(first.data.rows);
      expect(again.data.window).toEqual(first.data.window);
      const month = await search({ from: '2026-12', to: '2026-12' });
      expect(month.data.window).toEqual({ from: '2026-12', to: '2026-12' });
    });

    it('takes 92 days, and names two windows to send when there is one more', async () => {
      const longest = await search({ areas: ['DE-LU'], from: '2026-10-01', to: '2026-12-31' });
      expect(longest.error).toBeUndefined();
      const { error } = await search({ areas: ['DE-LU'], from: '2026-09-30', to: '2026-12-31' });
      expect(error).toMatchObject({ reason: 'window_too_long' });
      expect(error?.message).toContain('92');
      const dates = error?.hint?.match(/\d{4}-\d{2}-\d{2}/g) ?? [];
      expect(dates).toHaveLength(4);
      const [from, to, nextFrom, nextTo] = dates;
      expect(from).toBe('2026-09-30');
      expect(nextTo).toBe('2026-12-31');
      for (const window of [
        { from, to },
        { from: nextFrom, to: nextTo },
      ]) {
        expect((await search({ areas: ['DE-LU'], ...window })).error).toBeUndefined();
      }
    });

    it.each([
      ['a date that does not exist', { from: '2026-02-30' }],
      ['an end before the start', { from: '2026-12-24', to: '2026-12-20' }],
    ])('refuses %s', async (_what, window) => {
      const { error, text } = await search(window);
      expect(error?.reason).toBe('invalid_window');
      expect(error?.hint).toContain('Pass dates like 2026-07-07');
      expect(text).toContain('Pass dates like 2026-07-07');
    });
  });

  describe('filters', () => {
    it.each<[string, Record<string, unknown>, string[]]>([
      ['type', { type: 'Forced' }, ['ALPHA-2', 'BETA']],
      ['a fuel', { fuels: ['Hard coal'] }, ['BETA']],
      ['a fuel group sent as text', { fuel: 'coal, nuclear' }, ['BETA']],
      ['the name of a unit', { asset: 'beta 1' }, ['BETA']],
      ['the code of a unit', { asset: ' u-beta ' }, ['BETA']],
      ['the name of a plant', { asset: 'Kraftwerk Alpha' }, ['ALPHA-2', 'ALPHA-1']],
      ['the code of a plant', { asset: 'P-ALPHA' }, ['ALPHA-2', 'ALPHA-1']],
      ['the place a plant stands in', { asset: 'Voelklingen' }, ['BETA']],
      ['the start of a word in the comment', { text: 'kuhlw' }, ['ALPHA-1']],
      ['an accent in either Unicode form', { text: 'Ku\u0308hlwasser' }, ['ALPHA-1']],
      ['words of reason and comment together', { text: 'maintenance revision' }, ['ALPHA-1']],
      ['a straight apostrophe for a curly one', { text: "l'alternateur" }, ['ALPHA-2']],
      [
        'the capacity lost, at its value',
        { min_unavailable_mw: 400 },
        ['ALPHA-2', 'ALPHA-1', 'BETA'],
      ],
      ['the capacity lost, just above it', { min_unavailable_mw: '400.1' }, ['ALPHA-2']],
      ['two filters at once', { type: 'forced', text: 'failure' }, ['ALPHA-2']],
      [
        'blank filters, which count as left out',
        { asset: ' ', text: '', type: '', fuels: '' },
        ['ALPHA-2', 'ALPHA-1', 'BETA'],
      ],
    ])('keep the notices that match %s', async (_what, filter, ids) => {
      const { data } = await search({ areas: ['DE_LU'], ...NOW, ...filter });
      expect(idsOf({ data }).sort()).toEqual([...ids].sort());
      expect(data.totals.notices).toBe(ids.length);
    });

    it('say how many notices a minimum leaves out because the loss is not known', async () => {
      const { data } = await search({ areas: ['NL'], min_unavailable_mw: 0 });
      expect(data.rows).toEqual([]);
      expect(data.notes).toContainEqual(
        expect.stringMatching(/^min_unavailable_mw leaves out 1 notice whose loss/),
      );
      expect((await search({ areas: ['NL'] })).data.rows).toHaveLength(1);
    });

    it('that leave nothing are named with what each alone keeps out', async () => {
      const { data } = await search({ areas: ['DE'], ...NOW, type: 'planned', text: 'turbine' });
      expect(data.notice).toBe(
        'None of the 3 notices in force at this moment in these areas matches type and text. There is 1 without type, 1 without text. The commonest comments of these, in the operators\' words: "' +
          COMMENT +
          '" (1).',
      );
      const { data: neither } = await search({
        areas: ['DE'],
        ...NOW,
        fuels: ['solar'],
        text: 'zebra',
      });
      expect(neither.notice).toContain("Dropping one of these filters isn't enough.");
      const { data: alone } = await search({ areas: ['DE'], ...NOW, min_unavailable_mw: 501 });
      expect(alone.notice).toBe(
        'None of the 3 notices in force at this moment in these areas matches min_unavailable_mw.',
      );
      const { data: wordless } = await search({
        areas: ['DE'],
        ...NOW,
        asset: 'Beta 1',
        text: 'zebra',
      });
      expect(wordless.notice).toMatch(/There is 1 without text\. None of them has a comment\.$/);
    });

    it.each<[string, Record<string, unknown>, boolean]>([
      ['by type', { type: 'forced' }, true],
      ['by asset', { asset: 'Beta 1' }, true],
      ['by text', { text: 'failure' }, true],
      ['by a minimum', { min_unavailable_mw: 1 }, true],
      ['by fuel, which no unit has two of', { fuels: ['gas'] }, false],
      ['by type where none is left', { type: 'forced', fuels: ['solar'] }, false],
      [
        'by type on a border, which has no totals',
        { kind: 'transmission', type: 'planned' },
        false,
      ],
    ])(
      '%s say whether the totals can hold a loss with another cause',
      async (_what, args, says) => {
        const { data } = await search({ areas: ['DE'], ...NOW, ...args });
        expect(data.notes.join().includes('The totals cover the matching notices only.')).toBe(
          says,
        );
      },
    );

    it('say of a plant without a notice whether the registry knows it', async () => {
      const known = await search({ areas: ['DE'], ...NOW, asset: 'Alpha B' });
      expect(known.data.notice).toContain(
        'The registry has Alpha B (U-ALPHA-B, commissioned), and no notice in force at this moment in these areas is for it.',
      );
      const unknown = await search({ areas: ['DE'], ...NOW, asset: 'Gamma' });
      expect(unknown.data.notice).toContain('The registry has no plant or unit called "Gamma"');
      expect(unknown.data.notice).toMatch(
        /Lines and cables are found with kind "transmission" or "offshore_grid"\. .*eurogrid_get_installed_capacity/,
      );
      expect(known.data.notice).not.toContain('Lines and cables');
      const misspelt = await search({ areas: ['DE'], ...NOW, asset: 'Alfa Kraftwerk' });
      expect(misspelt.data.notice).toContain('The closest plant name is Kraftwerk Alpha.');
    });

    it('lead from the name of a cable to the kind that has it', async () => {
      // Whether there are notices of plants in the area or not.
      for (const areas of [['DE'], ['Cyprus']]) {
        const plants = await search({ areas, ...NOW, asset: 'kasso' });
        expect(plants.data.rows).toEqual([]);
        expect(plants.data.notice).toContain('The registry has no plant or unit called "kasso"');
        expect(plants.data.notice).toContain('kind "transmission" or "offshore_grid"');
      }
      const cables = await search({ kind: 'transmission', ...NOW, asset: 'kasso' });
      expect(idsOf(cables)).toEqual(['DK-DE']);
      const none = await search({ kind: 'transmission', ...NOW, asset: 'Atlantis' });
      expect(none.data.notice).not.toContain('The registry has');
    });

    it('do not say that of a plant whose notice another filter leaves out', async () => {
      const { data } = await search({ areas: ['DE_LU'], ...NOW, asset: 'Beta 1', type: 'planned' });
      expect(data.notice).toContain('There is 1 without type');
      expect(data.notice).not.toContain('The registry has');
    });

    it.each<[string, Record<string, unknown>, string, string]>([
      ['counterpart', { counterpart: 'NL' }, 'counterpart', 'transmission'],
      ['fuels', { kind: 'transmission', fuels: ['gas'] }, 'fuels', 'generation'],
      [
        'min_unavailable_mw',
        { kind: 'Offshore grid', min_unavailable_mw: 1 },
        'min_unavailable_mw',
        'generation',
      ],
      ['type', { kind: 'offshore_grid', type: 'forced' }, 'type', 'generation'],
    ])('refuse %s where it is not published', async (_what, args, named, kind) => {
      const { error, text } = await search(args);
      expect(error?.reason).toBe('filter_not_supported');
      expect(error?.message).toContain(named);
      expect(error?.hint).toContain(`kind "${kind}"`);
      expect(text).toContain(`kind "${kind}"`);
      expect((await search({ ...args, kind })).error).toBeUndefined();
    });

    it.each<[Record<string, unknown>, string]>([
      [{ counterpart: 'NL' }, 'Drop counterpart, or call again with kind "transmission".'],
      [
        { kind: 'transmission', fuels: ['gas'], min_unavailable_mw: 1 },
        'Drop fuels and min_unavailable_mw, or call again with kind "generation".',
      ],
      [
        { kind: 'offshore_grid', type: 'forced' },
        'Drop type, or call again with kind "generation" or "transmission".',
      ],
      [
        { kind: 'offshore_grid', counterpart: 'NL', type: 'forced' },
        'Drop counterpart and type, or call again with kind "transmission".',
      ],
      [{ kind: 'offshore_grid', counterpart: 'NL', fuels: ['gas'] }, 'Drop counterpart and fuels.'],
      // The kind that has the one refused doesn't have the other.
      [{ counterpart: 'NL', fuels: ['gas'] }, 'Drop counterpart.'],
      [{ kind: 'transmission', counterpart: 'NL', fuels: ['gas'] }, 'Drop fuels.'],
    ])('are refused for %j with a way on that works', async (args, hint) => {
      const { error } = await search({ ...NOW, ...args });
      expect(error?.reason).toBe('filter_not_supported');
      expect(error?.hint).toBe(hint);
      const [drop = '', ...kinds] = hint.split(', or call again with ');
      const dropped = drop.match(/\w+(?= and|\.|$)/g)?.map((name) => [name, undefined]) ?? [];
      const kept = await search({ ...NOW, ...args, ...Object.fromEntries(dropped) });
      expect(kept.error).toBeUndefined();
      for (const [, kind] of kinds.join().matchAll(/"(\w+)"/g)) {
        expect((await search({ ...NOW, ...args, kind })).error).toBeUndefined();
      }
    });

    it('refuse a fuel that does not exist and list those that do', async () => {
      const { error } = await search({ fuels: ['nuclear', 'plutonium'] });
      expect(error?.reason).toBe('fuel_not_found');
      expect(error?.message).toContain('"plutonium"');
      expect(error?.message).not.toContain('"nuclear"');
      expect(error?.message).toContain('hard_coal');
    });
  });

  describe('areas', () => {
    it('that match nothing are reported beside those that do', async () => {
      const answer = await search({ areas: ['Atlantis', 'Netherlands'], ...NOW });
      expect(answer.data.unresolved).toMatchObject([{ input: 'Atlantis' }]);
      expect(idsOf(answer)).toEqual(['NOMW']);
      expect(missingFromText(answer)).toEqual([]);
    });

    it('that all match nothing fail with the way to find them', async () => {
      const { error } = await search({ areas: ['Atlantis'] });
      expect(error?.reason).toBe('area_not_found');
      expect(error?.message).toContain('"Atlantis"');
      expect(error?.hint).toContain('eurogrid_list_reference');
    });

    it('that are not known to file outages come back empty with a warning', async () => {
      const { data } = await search({ areas: ['Cyprus'] });
      expect(data).toMatchObject({ outcome: 'complete', rows: [] });
      expect(data.notes).toContainEqual(
        expect.stringContaining("an empty answer doesn't show that nothing was out"),
      );
      const quiet = await search({ areas: ['Portugal'] });
      expect(quiet.data.rows).toEqual([]);
      expect(quiet.data.notes.join()).not.toContain("doesn't show that nothing was out");
      // Portugal files outages of its borders, but none of single lines.
      const { data: borders } = await search({ kind: 'transmission', areas: ['Portugal'] });
      expect(borders.rows).toEqual([]);
      expect(borders.notes.join()).not.toContain("doesn't show that nothing was out");
      expect(quiet.data.notice).toContain('No such outage is in force at this moment');
    });
  });

  describe('of borders and offshore links', () => {
    it.each<[string, Record<string, unknown>, string[]]>([
      ['either end', { areas: ['Germany'] }, ['DK-DE', 'NL-DE', 'DE-NL', 'LINE']],
      ['one border in both directions', { areas: ['DE'], counterpart: 'NL' }, ['NL-DE', 'DE-NL']],
      [
        'the same border from its other side',
        { areas: ['NL'], counterpart: 'Germany' },
        ['NL-DE', 'DE-NL'],
      ],
      ['a counterpart alone', { counterpart: 'DK1' }, ['DK-DE']],
      ['the name of a cable', { asset: 'kasso' }, ['DK-DE']],
      ['the code of a cable, which is in no registry', { asset: 'l-2' }, ['DK-DE']],
    ])('finds them by %s, the least transfer capacity left first', async (_what, args, ids) => {
      const { data } = await search({ kind: 'transmission', ...NOW, ...args });
      expect(idsOf({ data })).toEqual(ids);
    });

    it('keeps what a border can still carry apart from what a line has left', async () => {
      const answer = await search({ kind: 'transmission', ...NOW });
      const byId = new Map(answer.data.rows.map((row: any) => [row.notice_id, row]));
      expect(byId.get('DK-DE')).toMatchObject({
        area: 'DK1',
        counterpart: 'DE_LU',
        remaining_transfer_mw: 300,
      });
      expect(byId.get('DK-DE')).not.toHaveProperty('available_mw');
      expect(byId.get('LINE')).toMatchObject({
        available_mw: 250,
        installed_mw: 1790,
        unavailable_mw: 1540,
      });
      expect(byId.get('LINE')).not.toHaveProperty('remaining_transfer_mw');
      expect(byId.get('LINE')).not.toHaveProperty('counterpart');
      expect(answer.data.totals).toEqual({ notices: 4 });
      expect(tools.loaded).not.toContain('units all');
      expect(missingFromText(answer)).toEqual([]);
    });

    it('says which way the capacity of a border row goes, where there is one', async () => {
      const direction =
        'Each row with remaining_transfer_mw is one direction of a border: it is what can still flow from area to counterpart.';
      const { data } = await search({ kind: 'transmission', ...NOW });
      expect(data.notes.filter((note: string) => note === direction)).toHaveLength(1);
      const others = [
        { kind: 'transmission', ...NOW, asset: 'Ganderkesee' },
        { kind: 'transmission', ...NOW, areas: ['Portugal'] },
        { kind: 'offshore_grid', ...NOW },
        NOW,
      ];
      for (const args of others) {
        expect((await search(args)).data.notes).not.toContain(direction);
      }
    });

    it('gives the wind power still fed in over an offshore link', async () => {
      const answer = await search({ kind: 'offshore grid', ...NOW });
      expect(answer.data.rows).toMatchObject([
        { notice_id: 'WIND', wind_fed_in_mw: 123, installed_wind_mw: 900 },
      ]);
      expect(answer.data.rows[0]).not.toHaveProperty('type');
      expect(answer.data.rows[0]).not.toHaveProperty('unavailable_mw');
      expect(missingFromText(answer)).toEqual([]);
    });
  });

  describe('for more than the current notices', () => {
    it('returns cancelled and withdrawn ones on request, outside the totals', async () => {
      const args = { areas: ['DE'], ...NOW };
      const { data } = await search({ ...args, include_inactive: 'true' });
      const status = new Map(data.rows.map((row: any) => [row.notice_id, row.status]));
      expect(status.get('GONE')).toBe('withdrawn');
      expect(status.get('CALLED-OFF')).toBe('cancelled');
      expect(data.total_rows).toBe(5);
      expect(data.totals.notices).toBe(3);
      expect(data.totals).toEqual((await search(args)).data.totals);
    });

    it('returns each step of the capacity on request', async () => {
      const { data } = await search({
        areas: ['DE'],
        ...NOW,
        asset: 'Beta',
        include_segments: true,
      });
      expect(data.rows[0].segments).toEqual([
        { start: '2026-12-22T01:00:00+01:00', end: '2026-12-26T01:00:00+01:00', mw: 200 },
      ]);
      expect(data.rows[0].segment_count).toBe(1);
      expect(data.notice).toBeUndefined();
      expect((await search({ areas: ['DE'], ...NOW })).data.rows[0]).not.toHaveProperty('segments');
    });

    it('keeps full version history and 100-row cap when include_versions and include_segments are combined', async () => {
      const answer = await search({
        areas: ['DE'],
        ...NOW,
        asset: 'Beta',
        include_segments: true,
        include_versions: true,
        limit: 101,
      });
      expect(answer.data.rows[0].versions).toHaveLength(3);
      expect(answer.data.rows[0].segments).toHaveLength(1);
      expect(answer.data.notice).toBe(
        'limit 101 was lowered to 100, the most rows this call returns.',
      );
      expect(missingFromText(answer)).toEqual([]);
    });

    it('returns the versions that changed something, with a text only where it changed', async () => {
      const answer = await search({ areas: ['DE'], ...NOW, asset: 'Beta', include_versions: true });
      expect(answer.data.rows[0].versions).toEqual([
        {
          version: 1,
          published: '2026-12-10T09:00:00+01:00',
          status: 'active',
          type: 'forced',
          start: '2026-12-22T01:00:00+01:00',
          expected_end: '2026-12-26T01:00:00+01:00',
          lowest_mw: 200,
          segment_count: 1,
          unchanged_repeats: 1,
          reason: 'Failure',
        },
        {
          version: 3,
          published: '2026-12-12T09:00:00+01:00',
          status: 'active',
          type: 'forced',
          start: '2026-12-22T01:00:00+01:00',
          expected_end: '2026-12-26T01:00:00+01:00',
          lowest_mw: 0,
          segment_count: 2,
          unchanged_repeats: 0,
          comment: 'Turbine',
        },
        {
          version: 4,
          published: '2026-12-23T09:00:00+01:00',
          status: 'active',
          type: 'forced',
          start: '2026-12-22T01:00:00+01:00',
          expected_end: '2026-12-26T01:00:00+01:00',
          lowest_mw: 200,
          segment_count: 1,
          unchanged_repeats: 0,
          reason: 'Unforeseen problem',
          comment: '',
        },
      ]);
      expect(missingFromText(answer)).toEqual([]);
    });

    it('returns a notice that has since moved as superseded, outside the totals', async () => {
      const args = { areas: ['DE'], ...NOW, asset: 'Alpha B' };
      expect((await search(args)).data.rows).toEqual([]);
      const { data } = await search({ ...args, include_versions: true });
      expect(data.rows).toMatchObject([
        {
          notice_id: 'MOVED',
          superseded: true,
          version: 1,
          available_mw: 30,
          expected_end: '2026-12-25T01:00:00+01:00',
        },
      ]);
      expect(data.totals.notices).toBe(0);
    });
  });

  describe('order and pages', () => {
    const args = { areas: ['DE', 'NL', 'FI'], ...NOW };

    it.each([
      // Losses of 500, 400, 400 and 160 MW, then the one that isn't known. Of equal ones, the newest report.
      ['largest', ['ALPHA-2', 'BETA', 'ALPHA-1', 'HEL', 'NOMW']],
      ['start', ['HEL', 'ALPHA-2', 'NOMW', 'BETA', 'ALPHA-1']],
      ['end', ['NOMW', 'ALPHA-2', 'BETA', 'ALPHA-1', 'HEL']],
      ['Published', ['ALPHA-2', 'BETA', 'NOMW', 'ALPHA-1', 'HEL']],
    ])('sorts by %s', async (sort, ids) => {
      expect(idsOf(await search({ ...args, sort }))).toEqual(ids);
    });

    it('goes through every row once when each page is asked for as the last one says', async () => {
      const whole = await search(args);
      const ids: string[] = [];
      let page = await search({ ...args, limit: 2 });
      expect(page.data).toMatchObject({ total_rows: 5, next_offset: 2 });
      expect(page.data.totals).toEqual(whole.data.totals);
      for (let pages = 0; pages < 3; pages++) {
        ids.push(...idsOf(page));
        const { next_offset: offset, notice, window } = page.data;
        if (offset === undefined) break;
        expect(notice).toContain(`pass offset ${offset}, from ${window.from} and to ${window.to}`);
        page = await search({ ...args, ...window, limit: 2, offset });
      }
      expect(ids).toEqual(idsOf(whole));
      expect(page.data).not.toHaveProperty('next_offset');
    });

    it('returns the totals without rows for a limit of 0, and none past the end', async () => {
      const none = await search({ ...args, limit: 0 });
      expect(none.data).toMatchObject({ rows: [], total_rows: 5, totals: { notices: 5 } });
      const last = await search({ ...args, offset: 4 });
      expect(idsOf(last)).toEqual(['NOMW']);
      const past = await search({ ...args, offset: 5 });
      expect(past.data.rows).toEqual([]);
      expect(past.data.notice).toBe('offset 5 is past the end: there are 5 rows.');
    });

    it.each([
      [1000, {}],
      [100, { include_versions: true }],
    ])('returns at most %i rows', async (cap, more) => {
      const atCap = await search({ ...args, ...more, limit: cap });
      expect(atCap.data.notice).toBeUndefined();
      const above = await search({ ...args, ...more, limit: cap + 1 });
      expect(above.data.notice).toBe(
        `limit ${cap + 1} was lowered to ${cap}, the most rows this call returns.`,
      );
      expect(above.data.rows).toEqual(atCap.data.rows);

      vi.stubEnv('EUROGRID_CLAMP_LIMITS', 'false');
      expect((await search({ ...args, ...more, limit: cap })).error).toBeUndefined();
      expect((await search({ ...args, ...more, limit: cap + 1 })).error?.message).toContain(
        String(cap),
      );
    });
  });

  describe('while files are not all there', () => {
    const DECEMBER = { dataset: 'generation_outages', period: '2026-12' } as const;
    const UNITS = { dataset: 'units', period: 'all' } as const;

    it('says which file is loading and still gives what it has', async () => {
      tools.setFile(UNITS, 'loading');
      const answer = await search({ areas: ['DE'], ...NOW });
      expect(answer.data).toMatchObject({ outcome: 'loading', pending_files: ['units all'] });
      expect(answer.data.rows).toHaveLength(3);
      expect(answer.data.notice).toContain('Repeat the same call to continue');
      expect(missingFromText(answer)).toEqual([]);
    });

    it('does not call an area quiet before its notices are loaded', async () => {
      tools.setFile(DECEMBER, 'loading');
      const { data } = await search({ areas: ['Cyprus'] });
      expect(data).toMatchObject({ outcome: 'loading', rows: [] });
      expect(data.notice).not.toContain('No such outage');
      expect(data.notes).toEqual([]);

      const cause = 'The platform does not answer.';
      tools.setFile(DECEMBER, { failed: serviceUnavailable(cause) });
      const { data: failed } = await search({ areas: ['Cyprus'] });
      expect(failed).toMatchObject({ outcome: 'loading', rows: [] });
      expect(failed.notice).not.toContain('No such outage');
      expect(failed.notes).toEqual([expect.stringContaining(cause)]);
    });

    it('does not call a capacity unregistered before the registry is loaded', async () => {
      tools.setFile(UNITS, 'loading');
      const { data } = await search({ areas: ['NL'] });
      expect(data.totals.by_fuel).toMatchObject([{ units_without_installed: 1 }]);
      expect(data.notes).toEqual([]);
      const { data: none } = await search({ areas: ['NL'], min_unavailable_mw: 1 });
      expect(none).toMatchObject({ outcome: 'loading', rows: [], notes: [] });
    });

    it('marks a stored copy that could not be renewed', async () => {
      tools.setFile(DECEMBER, { stale: 'It could not be renewed.' });
      const answer = await search({ areas: ['DE'], ...NOW });
      expect(answer.data.outcome).toBe('complete');
      expect(answer.data.source.datasets[0].stale_since).toBe('2026-12-24T00:00:00Z');
      expect(answer.data.notes).toContainEqual(expect.stringContaining('It could not be renewed.'));
      expect(missingFromText(answer)).toEqual([]);
    });

    it('fails when nothing could be loaded', async () => {
      const failed = serviceUnavailable('The platform does not answer.', {
        reason: 'upstream_unavailable',
      });
      tools.setFile(DECEMBER, { failed });
      tools.setFile(UNITS, { failed });
      const { error } = await search();
      expect(error).toMatchObject({ reason: 'upstream_unavailable' });
      expect(error?.hint).toContain('Repeat the same call in a few minutes');
    });

    it.each<[string, Record<string, unknown>, string, RegExp]>([
      [
        'a past month without a file',
        { from: '2026-08-10', to: '2026-08-11' },
        'missing_upstream',
        /has no file for 2026-08/,
      ],
      [
        'one of two months without a file',
        { from: '2026-10-20', to: '2026-11-20' },
        'partial',
        /has no file for 2026-10/,
      ],
      [
        'a month to come',
        { from: '2027-02-01', to: '2027-02-02' },
        'complete',
        /nothing is filed for 2027-01, 2027-02/,
      ],
      [
        'a time before the first file',
        { from: '2011-03-01', to: '2011-03-02' },
        'not_reported',
        /published data begins in 2011-10/,
      ],
    ])('reads %s as what it is', async (_what, window, outcome, note) => {
      const { data } = await search({ areas: ['DE'], ...window });
      expect(data.outcome).toBe(outcome);
      expect(data.notes).toContainEqual(expect.stringMatching(note));
      // One reading of an absent file, never two.
      expect(
        data.notes.join().match(/has no file for|nothing is filed for|data begins in/g),
      ).toEqual([expect.any(String)]);
    });
  });

  it('is partial over a window that begins before the first file, with no day at 0', async () => {
    tools.store({
      files: [{ dataset: 'generation_outages', period: '2011-10' }],
      notices: [
        generation('EARLY', [step('2011-10-02T00:00Z', '2011-10-03T00:00Z', 0)], {
          area: eicOf('DE_AT_LU'),
          assetCodes: 'U-ALPHA-A',
          month: '2011-10',
        }),
      ],
    });
    const { data } = await search({ areas: ['DE_AT_LU'], from: '2011-09-20', to: '2011-10-05' });
    expect(data.outcome).toBe('partial');
    expect(data.notes).toEqual([
      'Outages of power plants and generating units: the published data begins in 2011-10.',
    ]);
    expect(data.totals.by_fuel).toMatchObject([{ fuel: 'gas', unavailable_mwh: 12_000 }]);
    expect(data.totals).not.toHaveProperty('by_day');
  });

  it('is partial from before the first file on, too, where months without a notice have no file', async () => {
    const window = { from: '2014-12-20', to: '2015-01-05' };
    const { data } = await search({ areas: ['DE'], kind: 'offshore_grid', ...window });
    expect(data).toMatchObject({ outcome: 'partial', total_rows: 0 });
  });

  it.each([
    ['plants', 'generation'],
    ['Power plants', 'generation'],
    ['interconnectors', 'transmission'],
    ['cross-border', 'transmission'],
    ['offshore', 'offshore_grid'],
  ])('reads the kind "%s" as %s', async (word, kind) => {
    const expected = await search({ ...NOW, kind });
    expect(expected.error).toBeUndefined();
    expect((await search({ ...NOW, kind: word })).data).toEqual(expected.data);
  });

  it('stages every notice for SQL, whatever the page', async () => {
    const answer = await search({ areas: ['DE'], ...NOW, limit: 1, stage: true });
    const { staged } = answer.data;
    expect(staged).toMatchObject({ row_count: 3 });
    expect(missingFromText(answer)).toEqual([]);
    const { data } = await tools.call(dataframeQuery, {
      sql: `SELECT * FROM ${staged.table} ORDER BY notice_id`,
    });
    expect(data.rows).toHaveLength(3);
    expect(data.rows[0]).toEqual({
      start_utc: '2026-12-20 00:00:00',
      start_local: '2026-12-20T01:00:00+01:00',
      end_utc: '2026-12-28 00:00:00',
      notice_id: 'ALPHA-1',
      also_filed_as: null,
      version: 1,
      published: '2026-12-19T11:00:00+01:00',
      status: 'active',
      superseded: null,
      asset: 'Alpha A',
      asset_code: 'U-ALPHA-A',
      asset_type: 'GENERATION',
      fuel: 'gas',
      area: 'DE_LU',
      counterpart: null,
      type: 'planned',
      expected_end: '2026-12-28T01:00:00+01:00',
      available_mw: 100,
      installed_mw: 500,
      unavailable_mw: 400,
      unavailable_mwh: null,
      remaining_transfer_mw: null,
      wind_fed_in_mw: null,
      installed_wind_mw: null,
      segment_count: 1,
      reason: 'Foreseen Maintenance',
      comment: COMMENT,
    });
  });

  it('stops when the call is cancelled', async () => {
    const stop = new AbortController();
    const call = searchOutages.handler(
      searchOutages.input.parse({}),
      createMockContext({ errors: searchOutages.errors, signal: stop.signal }),
    );
    // Ahead of the turn in which the first notices are handed over.
    setImmediate(() => stop.abort(new Error('stopped by the caller')));
    await expect(call).rejects.toThrow('stopped by the caller');
  });
});

describe('notices that leave the capacity blank', () => {
  const tools: Tools = useTools(
    {
      units: SEED.units,
      notices: [
        generation('BLANK', [step('2026-12-24T00:00Z', '2026-12-25T00:00Z', null)], {
          assetCodes: 'U-ALPHA-A',
          assetNames: 'Alpha A',
        }),
      ],
    },
    { now: '2026-12-24T05:00Z' },
  );
  const search = (args: Record<string, unknown> = {}) =>
    tools.call(searchOutages, { areas: ['DE_LU'], ...NOW, ...args });

  it('are said to be the reason why a loss is missing from the totals', async () => {
    const { data } = await search();
    expect(data.rows).toMatchObject([{ notice_id: 'BLANK', installed_mw: 500 }]);
    expect(data.totals.by_fuel).toMatchObject([{ units: 1, units_without_installed: 1 }]);
    expect(data.notes).toEqual([
      "The loss of 1 of the units in totals isn't known: the registry has no usable capacity for it, or its notice doesn't say how much is left. It counts in units, but not in the MW or MWh.",
    ]);
  });

  it('are said to be left out by a minimum', async () => {
    const { data } = await search({ min_unavailable_mw: 1 });
    expect(data.rows).toEqual([]);
    expect(data.notes).toEqual([
      "min_unavailable_mw leaves out 1 notice whose loss isn't known: the registry has no usable capacity for the unit, or the notice doesn't say how much is left.",
    ]);
  });

  it.each(['asset', 'plant', 'unit'])('are found by a name sent as %s', async (field) => {
    expect(idsOf(await search({ [field]: 'alpha unit a' }))).toEqual(['BLANK']);
    expect(idsOf(await search({ [field]: 'omega' }))).toEqual([]);
  });
});

describe('notices of other shapes', () => {
  const omega = (n: number, status: string | null = 'COMMISSIONED') =>
    unit(`U-O${n}`, `Omega ${n}`, { plantCode: 'P-OMEGA', plantName: 'Omega', status, unitMw: 50 });
  const tools: Tools = useTools(
    {
      ...SEED,
      notices: [
        // Finland's day begins an hour before Germany's and ends an hour before it.
        generation('FI-FIRST-HOUR', [step('2026-12-23T22:00Z', '2026-12-23T23:00Z', 60)], {
          area: FI,
          assetCodes: 'U-HEL',
          assetNames: 'Hanasaari Ä',
          fuel: 'biomass',
        }),
        generation('FI-ALL-WEEK', [step('2026-12-21T00:00Z', '2026-12-28T00:00Z', 99.5)], {
          area: FI,
          assetCodes: 'U-HEL',
          assetNames: 'Hanasaari Ä',
          fuel: 'biomass',
          published: sec('2026-12-02T00:00Z'),
        }),
        generation('DE-LAST-HOUR', [step('2026-12-24T22:00Z', '2026-12-24T23:00Z', 0)], {
          assetCodes: 'U-ALPHA-A',
          assetNames: 'Alpha A',
        }),
        generation('CYPRUS', [step('2026-12-24T00:00Z', '2026-12-25T00:00Z', 10)], {
          area: eicOf('CY'),
          assetCodes: 'U-CY',
          assetNames: 'Vasilikos/Vasilikos',
          fuel: 'oil',
          history: [version({ version: 1, type: '' })],
        }),
        border('UNLISTED', [step('2026-12-24T00:00Z', '2026-12-25T00:00Z', 5)], {
          area: '10Y-NOT-LISTED-X',
          assetCodes: 'L-7/L-8',
          assetNames: 'East/West',
        }),
        border('DE-NL', [step('2026-12-24T00:00Z', '2026-12-25T00:00Z', 900)], {
          assetCodes: 'L-1/L-1/L-1',
          assetNames: 'Diele - Meeden/Diele - Meeden/Diele - Meeden',
        }),
      ],
      units: [
        ...SEED.units,
        ...[1, 2, 10, 4, 5, 6].map((n) => omega(n)),
        omega(3, null),
        unit('U-ZETA', 'Zeta', { plantCode: 'P-ZETA', plantName: 'Zeta', status: null }),
      ],
    },
    { canvas: true, now: '2026-12-24T05:00Z' },
  );
  const search = (args: Record<string, unknown> = {}) => tools.call(searchOutages, args);
  const TRANSMISSION = { kind: 'transmission', ...NOW };

  it.each([[['FI', 'DE']], [['DE', 'FI']]])(
    'are read over the day of their own area for %j',
    async (areas) => {
      const answer = await search({ areas, ...DAY24, sort: 'start' });
      const rows = answer.data.rows.map((row: any) => [row.notice_id, row.unavailable_mwh]);
      expect(rows).toEqual([
        ['DE-LAST-HOUR', 500],
        ['FI-FIRST-HOUR', 140],
        ['FI-ALL-WEEK', 2412],
      ]);
      // Both Finnish notices are for one unit: 140 MW in the first hour, and 100.5 MW in the other 23.
      expect(answer.data.totals.by_fuel).toMatchObject([
        { fuel: 'biomass', unavailable_mwh: 2451.5 },
        { fuel: 'gas', unavailable_mwh: 500 },
      ]);
    },
  );

  it('are listed with the areas of the rows on the page, and only those', async () => {
    const codesOf = ({ data }: { data: any }) => data.areas.map(({ code }: any) => code);
    const every = 'Every area was searched. areas lists those of the rows returned.';
    const plants = await search({ limit: 1 });
    expect(idsOf(plants)).toEqual(['FI-ALL-WEEK']);
    expect(plants.data.total_rows).toBe(2);
    expect(codesOf(plants)).toEqual(['FI']);
    expect(plants.data.notes).toContain(every);

    const borders = await search({ ...TRANSMISSION, limit: 1, offset: 1 });
    expect(idsOf(borders)).toEqual(['DE-NL']);
    expect(codesOf(borders)).toEqual(['DE_LU', 'NL']);
    expect(borders.data.notes).toContain(every);

    const named = await search({ ...TRANSMISSION, areas: ['DE'], counterpart: 'NL' });
    expect(codesOf(named)).toEqual(['DE_LU', 'NL']);
    expect(named.data.notes).not.toContain(every);
    const oneSide = await search({ ...TRANSMISSION, counterpart: 'NL' });
    expect(oneSide.data.notes).not.toContain(every);
  });

  it('are read by the clock of a counterpart that is the only area named', async () => {
    const { data } = await search({ kind: 'transmission', counterpart: 'Finland' });
    expect(data.window.from).toBe('2026-12-24T07:00:00+02:00');
  });

  it('come from an area not known to file any without a warning about it', async () => {
    const { data } = await search({ areas: ['Cyprus'] });
    expect(idsOf({ data })).toEqual(['CYPRUS']);
    expect(data.notes.join()).not.toContain('knows of no notice');
  });

  it('name an asset filed several times over once, and several assets each', async () => {
    const { data } = await search(TRANSMISSION);
    expect(data.rows).toMatchObject([
      { area: '10Y-NOT-LISTED-X', asset: 'East/West', asset_code: 'L-7/L-8' },
      { area: 'DE_LU', asset: 'Diele - Meeden', asset_code: 'L-1' },
    ]);
    for (const asset of ['l-7', 'L-8']) {
      expect(idsOf(await search({ ...TRANSMISSION, asset }))).toEqual(['UNLISTED']);
    }
  });

  it('leave out the type of a version that has none', async () => {
    const { data } = await search({ areas: ['Cyprus'], include_versions: true });
    expect(data.rows[0].versions).toMatchObject([{ version: 1, status: 'active' }]);
    expect(data.rows[0].versions[0]).not.toHaveProperty('type');
  });

  it('that a plant has none of are answered with up to five of its units by name', async () => {
    const many = await search({ areas: ['DE'], ...DAY24, asset: 'Omega' });
    expect(many.data.notice).toBe(
      "The only notice in force in this window in these areas doesn't match asset. The registry has Omega 1 (U-O1, commissioned), Omega 2 (U-O2, commissioned), Omega 3 (U-O3), Omega 4 (U-O4, commissioned), Omega 5 (U-O5, commissioned) and 2 more, and no notice in force in this window in these areas is for them.",
    );
    const one = await search({ areas: ['DE'], ...DAY24, asset: 'Zeta' });
    expect(one.data.notice).toContain(
      'The registry has Zeta (U-ZETA), and no notice in force in this window in these areas is for it.',
    );
  });

  it('fill a table with every column of a row, energy to the decimal', async () => {
    const staged = async (args: Record<string, unknown>) =>
      (await search({ ...args, stage: true })).data.staged.table;
    const columnsOf = async (table: string) => {
      const { data } = await tools.call(dataframeDescribe, { table });
      return data.tables[0].columns.map(({ name, type }: any) => `${name} ${type}`);
    };
    const COLUMNS = [
      'start_utc TIMESTAMP',
      'start_local VARCHAR',
      'end_utc TIMESTAMP',
      'notice_id VARCHAR',
      'also_filed_as VARCHAR',
      'version INTEGER',
      'published VARCHAR',
      'status VARCHAR',
      'superseded BOOLEAN',
      'asset VARCHAR',
      'asset_code VARCHAR',
      'asset_type VARCHAR',
      'fuel VARCHAR',
      'area VARCHAR',
      'counterpart VARCHAR',
      'type VARCHAR',
      'expected_end VARCHAR',
      'available_mw DOUBLE',
      'installed_mw DOUBLE',
      'unavailable_mw DOUBLE',
      'unavailable_mwh DOUBLE',
      'remaining_transfer_mw DOUBLE',
      'wind_fed_in_mw DOUBLE',
      'installed_wind_mw DOUBLE',
      'segment_count INTEGER',
      'reason VARCHAR',
      'comment VARCHAR',
    ];
    const plain = await staged({ areas: ['FI'], ...DAY24 });
    expect(await columnsOf(plain)).toEqual(COLUMNS);

    const steps = await staged({ areas: ['FI'], ...DAY24, include_segments: true });
    expect(await columnsOf(steps)).toEqual(COLUMNS.toSpliced(25, 0, 'segments VARCHAR'));
    const { data } = await tools.call(dataframeQuery, {
      sql: `SELECT available_mw, segments FROM ${steps} WHERE notice_id = 'FI-ALL-WEEK'`,
    });
    expect(data.rows).toEqual([
      {
        available_mw: 99.5,
        segments:
          '[{"start":"2026-12-21T02:00:00+02:00","end":"2026-12-28T02:00:00+02:00","mw":99.5}]',
      },
    ]);
  });
});

describe('segments narrowed to the window and units_limit', () => {
  const SEGMENTS_NOTICE = [
    // Strictly before DE-LU 2026-12-10 (which is 2026-12-09T23:00Z .. 2026-12-10T23:00Z)
    step('2026-12-08T00:00Z', '2026-12-09T12:00Z', 400),
    // Ends exactly at window.from (excluded)
    step('2026-12-09T12:00Z', '2026-12-09T23:00Z', 350),
    // Straddles window.from (included uncut)
    step('2026-12-09T22:00Z', '2026-12-10T06:00Z', 200),
    // Strictly inside window (included)
    step('2026-12-10T06:00Z', '2026-12-10T18:00Z', 100),
    // Straddles window.to (included uncut)
    step('2026-12-10T18:00Z', '2026-12-11T04:00Z', 250),
    // Starts exactly at window.to (excluded)
    step('2026-12-11T00:00Z', '2026-12-11T12:00Z', 300),
    // Strictly after window.to (excluded)
    step('2026-12-11T12:00Z', '2026-12-12T00:00Z', 450),
  ];
  const EXACT_BOUNDARY_SEGMENTS = [
    // Ends at 2026-12-09T23:00Z (window.from) -> excluded
    step('2026-12-09T00:00Z', '2026-12-09T23:00Z', 300),
    // Inside window
    step('2026-12-09T23:00Z', '2026-12-10T23:00Z', 150),
    // Starts at 2026-12-10T23:00Z (window.to) -> excluded
    step('2026-12-10T23:00Z', '2026-12-11T23:00Z', 350),
  ];
  const INSIDE_ONLY_SEGMENTS = [
    step('2026-12-10T02:00Z', '2026-12-10T08:00Z', 50),
    step('2026-12-10T08:00Z', '2026-12-10T14:00Z', 100),
  ];

  // 30 generation units so default units_limit (25) omits 5 units.
  const manyUnits = Array.from({ length: 30 }, (_, i) =>
    unit(`U-M${String(i + 1).padStart(2, '0')}`, `Multi ${i + 1}`, {
      plantCode: `P-M${String(i + 1).padStart(2, '0')}`,
      plantName: `Multi ${i + 1}`,
      unitMw: 500 + i * 10,
    }),
  );
  const manyNotices: SeedNotice[] = [
    // Unit 1 has 7 segments across 5 days (3 overlap 2026-12-10).
    generation('GEN-MULTI', SEGMENTS_NOTICE, {
      assetCodes: 'U-M01',
      assetNames: 'Multi 1',
      published: sec('2026-12-09T00:00Z'),
    }),
    // Unit 2 has only segments strictly inside 2026-12-10 (highest MW loss so it sorts first).
    generation('GEN-INSIDE', INSIDE_ONLY_SEGMENTS, {
      assetCodes: 'U-M02',
      assetNames: 'Multi 2',
      published: sec('2026-12-10T00:00Z'),
    }),
    // Units 3..30 each have a single segment covering 2026-12-10.
    ...Array.from({ length: 28 }, (_, i) =>
      generation(`GEN-U${i + 3}`, [step('2026-12-09T23:00Z', '2026-12-10T23:00Z', 100 + i)], {
        assetCodes: `U-M${String(i + 3).padStart(2, '0')}`,
        assetNames: `Multi ${i + 3}`,
        published: sec('2026-12-08T00:00Z'),
      }),
    ),
    // Superseded notice whose earlier version had 3 segments across Dec 9-11.
    generation('GEN-SUPER', [step('2026-12-20T00:00Z', '2026-12-21T00:00Z', 0)], {
      assetCodes: 'U-M01',
      assetNames: 'Multi 1',
      version: 2,
      history: [
        version({
          version: 1,
          type: 'Planned',
          segments: EXACT_BOUNDARY_SEGMENTS,
          start: sec('2026-12-09T00:00Z'),
          end: sec('2026-12-11T23:00Z'),
        }),
        version({
          version: 2,
          type: 'Planned',
          segments: [step('2026-12-20T00:00Z', '2026-12-21T00:00Z', 0)],
          start: sec('2026-12-20T00:00Z'),
          end: sec('2026-12-21T00:00Z'),
        }),
      ],
    }),
    // Transmission border (transmission_outages) with 7 segments
    border('TX-BORDER', SEGMENTS_NOTICE, {
      assetCodes: 'L-B1',
      assetNames: 'Border Link',
    }),
    // Transmission asset (transmission_asset_outages) with exact boundary segments
    border('TX-ASSET', EXACT_BOUNDARY_SEGMENTS, {
      dataset: 'transmission_asset_outages',
      assetCodes: 'L-A1',
      assetNames: 'Asset Line',
      installedMw: 1000,
      partner: null,
    }),
    // Offshore grid with 7 segments
    generation('OFF-MULTI', SEGMENTS_NOTICE, {
      dataset: 'offshore_grid_outages',
      assetCodes: 'W-M1',
      assetNames: 'Offshore Link',
      assetType: 'DC Link',
      fuel: null,
      installedMw: 800,
      type: null,
    }),
  ];

  const tools: Tools = useTools(
    { notices: manyNotices, units: manyUnits },
    { canvas: true, now: '2026-12-10T10:00Z' },
  );
  const search = (args: Record<string, unknown> = {}) => tools.call(searchOutages, args);
  const DAY10 = { from: '2026-12-10', to: '2026-12-10' };

  it('narrows reply segments to a range window uncut, keeps segment_count and figures unchanged, and emits the omission notice', async () => {
    const plain = await search({ areas: ['DE-LU'], asset: 'U-M01', ...DAY10 });
    const withSegs = await search({
      areas: ['DE-LU'],
      asset: 'U-M01',
      ...DAY10,
      include_segments: true,
    });
    const row = withSegs.data.rows[0];
    expect(row.segment_count).toBe(7);
    expect(row.segments).toEqual([
      // Straddles start: uncut at 2026-12-09T23:00+01:00
      { start: '2026-12-09T23:00:00+01:00', end: '2026-12-10T07:00:00+01:00', mw: 200 },
      // Strictly inside
      { start: '2026-12-10T07:00:00+01:00', end: '2026-12-10T19:00:00+01:00', mw: 100 },
      // Straddles end: uncut at 2026-12-11T05:00+01:00
      { start: '2026-12-10T19:00:00+01:00', end: '2026-12-11T05:00:00+01:00', mw: 250 },
    ]);
    // Figures and totals are identical with or without include_segments.
    expect(row.available_mw).toBe(plain.data.rows[0].available_mw);
    expect(row.unavailable_mw).toBe(plain.data.rows[0].unavailable_mw);
    expect(row.unavailable_mwh).toBe(plain.data.rows[0].unavailable_mwh);
    expect(withSegs.data.totals).toEqual(plain.data.totals);
    expect(withSegs.data.notice).toBe(
      'segments leaves out steps outside the window. Pass a wider window for the rest.',
    );
    expect(missingFromText(withSegs)).toEqual([]);
  });

  it('narrows segments across transmission (border and asset), offshore_grid, and superseded rows', async () => {
    const tx = await search({
      kind: 'transmission',
      areas: ['DE-LU'],
      ...DAY10,
      include_segments: true,
    });
    const txById = new Map<string, any>(tx.data.rows.map((r: any) => [r.notice_id, r]));
    expect(txById.get('TX-BORDER').segment_count).toBe(7);
    expect(txById.get('TX-BORDER').segments).toHaveLength(3);
    expect(txById.get('TX-BORDER').remaining_transfer_mw).toBe(100);
    // Exact boundaries (end === from, start === to) are excluded.
    expect(txById.get('TX-ASSET').segment_count).toBe(3);
    expect(txById.get('TX-ASSET').segments).toEqual([
      { start: '2026-12-10T00:00:00+01:00', end: '2026-12-11T00:00:00+01:00', mw: 150 },
    ]);
    expect(txById.get('TX-ASSET').available_mw).toBe(150);
    expect(tx.data.notice).toContain('segments leaves out steps outside the window');
    expect(missingFromText(tx)).toEqual([]);

    const off = await search({
      kind: 'offshore_grid',
      areas: ['DE-LU'],
      ...DAY10,
      include_segments: true,
    });
    expect(off.data.rows[0].segment_count).toBe(7);
    expect(off.data.rows[0].segments).toHaveLength(3);
    expect(off.data.rows[0].wind_fed_in_mw).toBe(100);
    expect(off.data.notice).toContain('segments leaves out steps outside the window');
    expect(missingFromText(off)).toEqual([]);

    const sup = await search({
      areas: ['DE-LU'],
      asset: 'U-M01',
      ...DAY10,
      include_segments: true,
      include_versions: true,
    });
    const moved = sup.data.rows.find((r: any) => r.notice_id === 'GEN-SUPER');
    expect(moved.superseded).toBe(true);
    expect(moved.segment_count).toBe(3);
    expect(moved.segments).toEqual([
      { start: '2026-12-10T00:00:00+01:00', end: '2026-12-11T00:00:00+01:00', mw: 150 },
    ]);
    expect(sup.data.notice).toContain('segments leaves out steps outside the window');
    expect(missingFromText(sup)).toEqual([]);
  });

  it.each<[string, Record<string, unknown>]>([
    ['omitted bounds (now)', {}],
    ['now / now', { from: 'now', to: 'now' }],
    ['equal timestamps', { from: '2026-12-10T10:00Z', to: '2026-12-10T10:00Z' }],
  ])(
    'keeps the step in force and those after it for a single moment (%s)',
    async (_label, bounds) => {
      const answer = await search({
        areas: ['DE-LU'],
        asset: 'U-M01',
        ...bounds,
        include_segments: true,
      });
      const row = answer.data.rows[0];
      expect(row.segment_count).toBe(7);
      // At 2026-12-10T10:00Z: steps 0, 1, 2 ended at or before 10:00Z; steps 3, 4, 5, 6 end after 10:00Z.
      expect(row.segments).toEqual([
        { start: '2026-12-10T07:00:00+01:00', end: '2026-12-10T19:00:00+01:00', mw: 100 },
        { start: '2026-12-10T19:00:00+01:00', end: '2026-12-11T05:00:00+01:00', mw: 250 },
        { start: '2026-12-11T01:00:00+01:00', end: '2026-12-11T13:00:00+01:00', mw: 300 },
        { start: '2026-12-11T13:00:00+01:00', end: '2026-12-12T01:00:00+01:00', mw: 450 },
      ]);
      expect(answer.data.notice).toBe(
        'segments leaves out steps outside the window. Pass a wider window for the rest.',
      );
      expect(missingFromText(answer)).toEqual([]);
    },
  );

  it('omits the segment notice when every returned row matches segment_count or rows is empty', async () => {
    // Wide window covers all 7 steps of GEN-MULTI.
    const wide = await search({
      areas: ['DE-LU'],
      asset: 'U-M01',
      from: '2026-12-08',
      to: '2026-12-12',
      include_segments: true,
    });
    expect(wide.data.rows[0].segments).toHaveLength(7);
    expect(wide.data.notice).toBeUndefined();

    // Notice whose steps all lie inside DAY10 has no notice.
    const inside = await search({
      areas: ['DE-LU'],
      asset: 'U-M02',
      ...DAY10,
      include_segments: true,
    });
    expect(inside.data.rows[0].segments).toHaveLength(2);
    expect(inside.data.notice).toBeUndefined();

    // limit: 0 has no returned rows -> no segment omission notice.
    const zeroRows = await search({
      areas: ['DE-LU'],
      asset: 'U-M01',
      ...DAY10,
      include_segments: true,
      limit: 0,
    });
    expect(zeroRows.data.rows).toEqual([]);
    expect(zeroRows.data.notice).toBeUndefined();

    // offset past end -> only offset notice, no segment omission notice.
    const pastEnd = await search({
      areas: ['DE-LU'],
      asset: 'U-M01',
      ...DAY10,
      include_segments: true,
      offset: 5,
    });
    expect(pastEnd.data.notice).toBe('offset 5 is past the end: there is 1 row.');
  });

  it('keeps full-month segments in staged tables while narrowing reply rows, and strips units_limit from staged metadata', async () => {
    const answer = await search({
      areas: ['DE-LU'],
      asset: 'U-M01',
      ...DAY10,
      include_segments: true,
      units_limit: 50,
      stage: true,
    });
    expect(answer.data.rows[0].segments).toHaveLength(3);
    expect(answer.data.rows[0].segment_count).toBe(7);
    expect(answer.data.notice).toBe(
      'segments leaves out steps outside the window. Pass a wider window for the rest.',
    );
    const table = answer.data.staged.table;
    const { data: queried } = await tools.call(dataframeQuery, {
      sql: `SELECT segment_count, segments FROM ${table} WHERE notice_id = 'GEN-MULTI'`,
    });
    expect(queried.rows[0].segment_count).toBe(7);
    expect(JSON.parse(queried.rows[0].segments)).toHaveLength(7);
    const { data: described } = await tools.call(dataframeDescribe, { table });
    expect(described.tables[0].arguments).not.toHaveProperty('units_limit');
    expect(missingFromText(answer)).toEqual([]);
  });

  it('clamps or rejects units_limit > 5000 by EUROGRID_CLAMP_LIMITS, and ignores it on non-generation kinds', async () => {
    const atCap = await search({ areas: ['DE-LU'], ...DAY10, limit: 0, units_limit: 5000 });
    expect(atCap.data.totals.largest_units).toHaveLength(30);
    expect(atCap.data.notice).toBeUndefined();

    const clamped = await search({ areas: ['DE-LU'], ...DAY10, limit: 0, units_limit: 5001 });
    expect(clamped.data.totals.largest_units).toHaveLength(30);
    expect(clamped.data.notice).toBe(
      'units_limit 5001 was lowered to 5000, the most units this call returns.',
    );
    expect(missingFromText(clamped)).toEqual([]);

    // Non-generation kinds ignore units_limit: never filter_not_supported, no clamp notice.
    for (const kind of ['transmission', 'offshore_grid'] as const) {
      const ignored = await search({ kind, areas: ['DE-LU'], ...DAY10, units_limit: 5001 });
      expect(ignored.error).toBeUndefined();
      expect(ignored.data.notice).toBeUndefined();
      expect(ignored.data.totals).not.toHaveProperty('largest_units');
    }

    // Invalid units_limit fails validation.
    for (const bad of [-1, 1.5, 'all']) {
      const invalid = await search({ areas: ['DE-LU'], ...DAY10, units_limit: bad });
      expect(invalid.error?.reason).toBe('invalid_arguments');
    }

    // EUROGRID_CLAMP_LIMITS=false rejects > 5000 at schema validation and accepts 5000.
    vi.stubEnv('EUROGRID_CLAMP_LIMITS', 'false');
    expect(
      (await search({ areas: ['DE-LU'], ...DAY10, limit: 0, units_limit: 5000 })).error,
    ).toBeUndefined();
    const rejected = await search({ areas: ['DE-LU'], ...DAY10, limit: 0, units_limit: 5001 });
    expect(rejected.error?.reason).toBe('invalid_arguments');
    expect(rejected.error?.message).toContain('5000');
  });

  it('composes loading, limit clamp, units_limit clamp/truncation, paging, and segment notices cleanly', async () => {
    // limit clamped + units_limit clamped + segments narrowed
    const clampedBoth = await search({
      areas: ['DE-LU'],
      ...DAY10,
      include_segments: true,
      limit: 1001,
      units_limit: 5001,
    });
    expect(clampedBoth.data.notice).toBe(
      'limit 1001 was lowered to 1000, the most rows this call returns. units_limit 5001 was lowered to 5000, the most units this call returns. segments leaves out steps outside the window. Pass a wider window for the rest.',
    );
    expect(missingFromText(clampedBoth)).toEqual([]);

    // paging + largest_units truncation + segments narrowed (sort: published puts GEN-MULTI on page 1)
    const multi = await search({
      areas: ['DE-LU'],
      ...DAY10,
      include_segments: true,
      sort: 'published',
      limit: 2,
      units_limit: 10,
    });
    expect(multi.data.notice).toContain('Rows 1 to 2 of 30.');
    expect(multi.data.notice).toContain(
      'largest_units lists 10 of 30 units. For more, pass units_limit.',
    );
    expect(multi.data.notice).toContain('segments leaves out steps outside the window.');
    expect(missingFromText(multi)).toEqual([]);
  });

  it('describes segments, include_segments, include_versions, stage, units_limit and largest_units accurately', () => {
    const input = searchOutages.input.shape;
    const output = searchOutages.output.shape;
    const row = output.rows.element.shape;
    expect(row.segments.description).toContain('window');
    expect(row.segments.description).toContain('one moment');
    expect(input.include_segments.description).toContain('window');
    expect(input.include_versions.description).toContain('hundreds of versions');
    expect(input.include_versions.description).toContain('limit');
    expect(input.stage.description).toContain('UTC months');
    expect(input.units_limit.description).toContain('transmission');
    expect(input.units_limit.description).toContain('offshore_grid');
    expect(output.totals.shape.largest_units.description).toContain('units_limit');
    expect(output.totals.shape.largest_units.description).not.toContain('the 25 units');
  });
});
