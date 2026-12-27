/**
 * @fileoverview How full the reservoirs are: Norway as published, and weeks, years and gaps on levels written here.
 * @module tests/mcp-server/tools/definitions/get-hydro-storage.tool.test
 */

import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getHydroStorage } from '@/mcp-server/tools/definitions/get-hydro-storage.tool.js';
import type { StorageRow } from '@/services/types.js';
import { eicOf, publishedStorage } from '../../../fixtures/published/read-published.js';
import { missingFromText } from '../../../helpers/surfaces.js';
import { useTools } from '../../../helpers/use-tools.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

/** Levels as filed: a year, a week of it and MWh. */
const levels = (
  code: string,
  ...rows: [year: number, week: number, mwh: number | null][]
): StorageRow[] => rows.map(([year, week, mwh]) => ({ area: eicOf(code), year, week, mwh }));

const tools = useTools(
  {
    storage: [
      ...publishedStorage(),
      ...levels(
        'ES',
        [2016, 10, 10],
        [2017, 10, 40],
        [2018, 10, 20],
        [2019, 10, 31],
        [2020, 10, 25],
        // 2015 and 2020 have a week 53. The one filed for 2021, which has none, is that of 2020.
        [2015, 53, 8_000_000],
        // The week after week 52 of 2016, which had no week 53.
        [2017, 1, 1],
        [2020, 52, 9_000_000],
        [2021, 53, 9_100_000],
        [2021, 1, 9_300_000],
        [2026, 47, 500],
        [2026, 48, null],
        [2026, 49, 700],
      ),
    ],
  },
  { now: '2026-12-24T05:00Z' },
);
const read = (args: Record<string, unknown> = {}) => tools.call(getHydroStorage, args);
const weeksOf = ({ data }: { data: any }) =>
  data.rows.map(({ area, week }: any) => `${area} ${week}`);

describe('Norway’s reservoirs', () => {
  it('are given for the newest week, beside the week and the year before', async () => {
    const answer = await read({ areas: ['Norway'] });
    expect(answer.data.outcome).toBe('complete');
    expect(answer.data.window).toEqual({ from: '2026-W51', to: '2026-W51' });
    expect(answer.data.rows).toEqual([
      {
        area: 'NO',
        week: '2026-W51',
        week_start: '2026-12-14',
        stored_mwh: 50_872_845,
        change_mwh: -1_387_383,
        last_year_mwh: 64_931_039,
        earlier: { min: 64_931_039, median: 64_931_039, max: 64_931_039, years: [2025] },
      },
    ]);
    expect(answer.data.coverage).toEqual([
      {
        area: 'NO',
        dataset: 'hydro_storage',
        outcome: 'complete',
        interval_minutes: 10_080,
        intervals_expected: 1,
        intervals_present: 1,
        newest: '2026-12-14T00:00:00+01:00',
        gaps: [],
      },
    ]);
    // Every year is read, to compare with.
    expect(tools.loaded).toHaveLength(13);
    expect(tools.loaded[0]).toBe('hydro_storage 2014');
    expect(missingFromText(answer)).toEqual([]);
  });

  it('are what its five zones hold together', async () => {
    const { data } = await read({ areas: 'NO1, NO2, NO3, NO4, NO5', week: '2026-W51' });
    const sum = (field: string) =>
      data.rows.reduce((total: number, row: any) => total + row[field], 0);
    expect(data.rows).toHaveLength(5);
    expect(sum('stored_mwh')).toBe(50_872_845);
    expect(sum('last_year_mwh')).toBe(64_931_039);
  });
});

describe('the same week in earlier years', () => {
  it('is given as lowest, median and highest, with the years', async () => {
    const { data } = await read({ areas: ['Spain'], to_week: '2020-W10' });
    expect(data.rows).toEqual([
      {
        area: 'ES',
        week: '2020-W10',
        week_start: '2020-03-02',
        stored_mwh: 25,
        last_year_mwh: 31,
        // The middle two of 10, 20, 31 and 40.
        earlier: { min: 10, median: 25.5, max: 40, years: [2016, 2017, 2018, 2019] },
      },
    ]);
    const odd = await read({ areas: ['Spain'], to_week: '2019-W10' });
    expect(odd.data.rows[0].earlier).toEqual({
      min: 10,
      median: 20,
      max: 40,
      years: [2016, 2017, 2018],
    });
  });

  it('leaves out a year that has no value, and is absent when none has', async () => {
    const first = await read({ areas: ['Spain'], to_week: '2016-W10' });
    expect(first.data.rows[0]).not.toHaveProperty('earlier');
    expect(first.data.rows[0]).not.toHaveProperty('last_year_mwh');
  });

  it('is a week 53 only for a week 53', async () => {
    const answer = await read({ areas: ['Spain'], from_week: '2020-W52', to_week: '2021-W01' });
    expect(answer.data.rows).toEqual([
      { area: 'ES', week: '2020-W52', week_start: '2020-12-21', stored_mwh: 9_000_000 },
      {
        area: 'ES',
        week: '2020-W53',
        week_start: '2020-12-28',
        stored_mwh: 9_100_000,
        change_mwh: 100_000,
        earlier: { min: 8_000_000, median: 8_000_000, max: 8_000_000, years: [2015] },
      },
      {
        area: 'ES',
        week: '2021-W01',
        week_start: '2021-01-04',
        stored_mwh: 9_300_000,
        change_mwh: 200_000,
        earlier: { min: 1, median: 1, max: 1, years: [2017] },
      },
    ]);
    expect(answer.data.outcome).toBe('complete');
    expect(missingFromText(answer)).toEqual([]);
  });
});

describe('the weeks', () => {
  it('are each area’s newest when none is given, with a note on those that fell behind', async () => {
    const answer = await read({ areas: ['Norway', 'Spain'] });
    expect(weeksOf(answer)).toEqual(['ES 2026-W49', 'NO 2026-W51']);
    expect(answer.data.window).toEqual({ from: '2026-W49', to: '2026-W51' });
    expect(answer.data.outcome).toBe('complete');
    // Week 50 was due on the 18th, week 52 is not over.
    expect(answer.data.notes).toEqual([
      'Newer values are overdue. The newest published week: Spain 2026-W49.',
    ]);
  });

  it.each([['2026-W51'], ['2026W51'], [' 2026-w51 '], ['2026-12-14'], ['2026-12-20']])(
    'can be written as %s',
    async (week) => {
      const { data } = await read({ areas: ['Norway'], to_week: week });
      expect(data.window).toEqual({ from: '2026-W51', to: '2026-W51' });
      expect(data.rows).toHaveLength(1);
    },
  );

  it('run from from_week to the newest, and keep to one week for to_week alone', async () => {
    const open = await read({ areas: ['Norway'], from: '2026-W50' });
    expect(open.data.rows.map(({ week }: any) => week)).toEqual(['2026-W50', '2026-W51']);
    const one = await read({ areas: ['Norway'], to: '2026-W50' });
    expect(one.data.rows.map(({ week }: any) => week)).toEqual(['2026-W50']);
    expect(one.data.coverage[0].newest).toBe('2026-12-14T00:00:00+01:00');
    const same = await read({ areas: ['Norway'], from_week: '2026-W50', to_week: '2026-W50' });
    expect(same.data.rows).toEqual(one.data.rows);
  });

  it.each([
    ['a week that year does not have', { to_week: '2025-W53' }, '2025 has no week 53'],
    ['a week 0', { to_week: '2025-W00' }, '2025 has no week 0'],
    ['a day that does not exist', { to_week: '2026-02-30' }, "isn't an ISO week"],
    ['a word', { from_week: 'last week' }, "isn't an ISO week"],
    ['an end before the start', { from_week: '2026-W51', to_week: '2026-W50' }, 'before it ends'],
  ])('are refused for %s', async (_what, weeks, problem) => {
    const { error, text } = await read({ areas: ['Norway'], ...weeks });
    expect(error?.reason).toBe('invalid_window');
    expect(error?.message).toContain(problem);
    expect(error?.hint).toContain('Pass ISO weeks like 2026-W51');
    expect(text).toContain('Pass ISO weeks like 2026-W51');
  });

  it('that have a week 53 are read as such', async () => {
    const { data } = await read({ areas: ['Norway'], to_week: '2026-W53' });
    expect(data).toMatchObject({ outcome: 'not_yet_published', rows: [] });
    expect(data.coverage[0].gaps).toEqual([
      {
        start: '2026-12-28T00:00:00+01:00',
        end: '2027-01-04T00:00:00+01:00',
        state: 'not_yet_published',
      },
    ]);
  });

  it('begin with 2014', async () => {
    const { data } = await read({ areas: ['Spain'], from_week: '2013-W50', to_week: '2014-W02' });
    const begins = 'The published data begins in 2014.';
    expect(data.window).toEqual({ from: '2014-W01', to: '2014-W02' });
    expect(data.notes).toContain(begins);
    const first = await read({ areas: ['Spain'], from_week: '2014-W01', to_week: '2014-W02' });
    expect(first.data.notes).not.toContain(begins);
    const before = await read({ areas: ['Spain'], from_week: '2013-W40', to_week: '2013-W50' });
    expect(before.data.window).toEqual({ from: '2013-W40', to: '2013-W50' });
    expect(before.data.notes).toContain(begins);
  });

  it('run to the current week when they start after the newest published one', async () => {
    const { data } = await read({ areas: ['Spain'], from_week: '2026-W50' });
    expect(data.window).toEqual({ from: '2026-W50', to: '2026-W52' });
    expect(data.rows).toEqual([]);
    expect(data.coverage[0].newest).toBe('2026-11-30T00:00:00+01:00');
    const coming = await read({ areas: ['Norway'], from_week: '2027-W02' });
    expect(coming.data.window).toEqual({ from: '2027-W02', to: '2027-W02' });
  });
});

describe('areas of several clocks and habits', () => {
  // The newest weeks: Portugal and Romania 50, France 44, Austria 43. Sweden has none.
  const others = useTools(
    {
      storage: [
        ...levels('PT', [2025, 10, 20.25], [2026, 10, 30], [2026, 50, 900]),
        ...levels('RO', [2026, 50, 800]),
        ...levels('FR', [2026, 42, 10], [2026, 44, 30]),
        ...levels('AT', [2026, 43, 5]),
      ],
    },
    { now: '2026-12-24T05:00Z' },
  );
  const readOther = async (args: Record<string, unknown>) =>
    (await others.call(getHydroStorage, args)).data;

  it('are not late before the second Friday after their next week', async () => {
    // Week 51 is due on the 25th, tomorrow.
    expect((await readOther({ areas: ['Portugal'] })).notes).toEqual([]);
    expect((await readOther({ areas: ['France', 'Portugal'] })).notes).toEqual([
      'Newer values are overdue. The newest published week: France 2026-W44.',
    ]);
    // Only a window without an end was meant to reach the newest week.
    expect((await readOther({ areas: ['France'], to_week: '2026-W44' })).notes).toEqual([]);
  });

  it('without a recent week come with the advice to name a window', async () => {
    const { coverage, notes } = await readOther({ areas: ['Sweden'] });
    expect(notes).toEqual(['Nothing recent is published for SE. Ask for an earlier time.']);
    expect(coverage).toMatchObject([{ interval_minutes: null, newest: null }]);
  });

  it('share a week whatever their clocks say, and come in the order asked for', async () => {
    const { data } = await others.call(getHydroStorage, {
      areas: ['Portugal', 'Romania'],
      to_week: '2026-W50',
    });
    expect(weeksOf({ data })).toEqual(['PT 2026-W50', 'RO 2026-W50']);
    expect(data.coverage.map(({ newest }: any) => newest)).toEqual([
      '2026-12-07T00:00:00+00:00',
      '2026-12-07T00:00:00+02:00',
    ]);
  });

  it('have weeks of 10,080 minutes, also when the clocks change', async () => {
    const [week] = (await readOther({ areas: ['Austria'], to_week: '2026-W43' })).coverage;
    expect(week).toMatchObject({ interval_minutes: 10_080, intervals_present: 1 });
    const { coverage } = await readOther({
      areas: ['France'],
      from_week: '2026-W42',
      to_week: '2026-W44',
    });
    expect(coverage[0].gaps).toEqual([
      { start: '2026-10-19T00:00:00+02:00', end: '2026-10-26T00:00:00+01:00', state: 'missing' },
    ]);
  });

  it('have a median of an odd number of years as it was published', async () => {
    const { rows } = await readOther({ areas: ['Portugal'], to_week: '2026-W10' });
    expect(rows[0].earlier).toEqual({ min: 20.25, median: 20.25, max: 20.25, years: [2025] });
  });

  it('that began within a week say so, and not of a week they were there for', async () => {
    // Calabria has been a price zone of its own since 1 January 2021, a Friday.
    const notesOf = async (to_week: string) =>
      (await readOther({ areas: ['IT-Calabria'], to_week })).notes;
    expect(await notesOf('2020-W53')).toContainEqual(expect.stringContaining('from 2021-01-01'));
    expect(await notesOf('2021-W01')).not.toContainEqual(expect.stringContaining('2021-01-01'));
  });

  it('are told to keep both weeks left out for the next page when they were', async () => {
    const { next_offset, notice } = await readOther({ areas: ['France', 'Portugal'], limit: 1 });
    expect(next_offset).toBe(1);
    expect(notice).not.toContain('to_week');
    const next = await readOther({ areas: ['France', 'Portugal'], limit: 1, offset: 1 });
    expect(weeksOf({ data: next })).toEqual(['PT 2026-W50']);
  });

  it('are not called late, nor their weeks missing, before every year is loaded', async () => {
    const YEAR = { dataset: 'hydro_storage', period: '2026' } as const;
    others.setFile(YEAR, 'loading');
    expect((await readOther({ areas: ['France'] })).notes).toEqual([]);
    const cause = 'The platform does not answer.';
    others.setFile(YEAR, { failed: serviceUnavailable(cause) });
    const { coverage, notes } = await readOther({ areas: ['France'], from_week: '2026-W42' });
    expect(notes).toEqual([expect.stringContaining(cause)]);
    expect(coverage[0].gaps.map(({ state }: any) => state)).not.toContain('missing');
  });
});

describe('a week without a value', () => {
  it('is a gap, not a zero, and no change is worked out across it', async () => {
    const answer = await read({ areas: ['Spain'], from_week: '2026-W47', to_week: '2026-W49' });
    const { data } = answer;
    expect(data.outcome).toBe('partial');
    expect(data.rows.map(({ stored_mwh }: any) => stored_mwh)).toEqual([500, 700]);
    expect(data.rows[1]).not.toHaveProperty('change_mwh');
    expect(data.coverage[0].gaps).toEqual([
      { start: '2026-11-23T00:00:00+01:00', end: '2026-11-30T00:00:00+01:00', state: 'missing' },
    ]);
    expect(missingFromText(answer)).toEqual([]);
  });

  it('comes with an announced problem that names this dataset, and only then', async () => {
    const issue = {
      id: 'issue-7',
      title: 'Reservoir | levels 16.1.D missing for Spain',
      category: 'Missing data',
      text: 'The values are late.',
      reported: '2026-11-25',
      updated: '2026-11-26',
      url: 'https://example.test/issues#issue-7',
    };
    tools.setIssues([issue, { ...issue, id: 'issue-8', title: 'Load 6.1.A missing for Spain' }]);
    const answer = await read({ areas: ['Spain'], from_week: '2026-W47', to_week: '2026-W49' });
    const { category: _category, text: _text, ...shown } = issue;
    expect(answer.data.coverage[0].may_explain).toEqual([shown]);
    expect(missingFromText(answer)).toEqual([]);
    const whole = await read({ areas: ['Spain'], to_week: '2026-W49' });
    expect(whole.data.coverage[0]).not.toHaveProperty('may_explain');
  });
});

describe('an answer', () => {
  it('says that an area reports no reservoirs', async () => {
    const { data } = await read({ areas: ['Germany', 'Norway'], to_week: '2026-W51' });
    expect(data.outcome).toBe('partial');
    expect(data.coverage.map(({ area, outcome }: any) => [area, outcome])).toEqual([
      ['DE', 'not_reported'],
      ['NO', 'complete'],
    ]);
  });

  it('covers every country that reports when no area is given', async () => {
    const { data } = await read();
    expect(weeksOf({ data })).toEqual(['ES 2026-W49', 'NO 2026-W51']);
    const areas = data.coverage.map(({ area }: any) => area);
    expect(areas).toContain('SE');
    expect(areas).not.toContain('NO1');
    expect(areas).not.toContain('DE');
  });

  it('comes by week, then by area as asked for, in pages that together are the whole', async () => {
    const args = { areas: ['NO', 'NO1', 'ES'], from_week: '2026-W49', to_week: '2026-W51' };
    const whole = await read(args);
    expect(weeksOf(whole)).toEqual(['ES 2026-W49', 'NO 2026-W50', 'NO 2026-W51', 'NO1 2026-W51']);
    const rows: unknown[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const { data } = await read({ ...args, limit: 3, offset });
      rows.push(...data.rows);
      offset = data.next_offset;
    }
    expect(rows).toEqual(whole.data.rows);
    expect((await read({ ...args, limit: 0 })).data).toMatchObject({ rows: [], total_rows: 4 });
    const past = await read({ ...args, offset: 4 });
    expect(past.data.notice).toBe('offset 4 is past the end: there are 4 rows.');
  });

  it('names the last week to pass for the next page of an open window', async () => {
    const args = { areas: ['Norway'], from_week: '2026-W50', limit: 1 };
    const first = await read(args);
    expect(first.data.notice).toContain('pass offset 1');
    expect(first.data.notice).toContain('Also pass to_week 2026-W51');
    const next = await read({ ...args, to_week: '2026-W51', offset: 1 });
    expect(weeksOf(next)).toEqual(['NO 2026-W51']);
    const closed = await read({ ...args, to_week: '2026-W51' });
    expect(closed.data.notice).not.toContain('Also pass to_week');
  });

  it('has at most 4,000 rows', async () => {
    expect((await read({ limit: 4000 })).data.notice).toBeUndefined();
    expect((await read({ limit: 4001 })).data.notice).toContain('was lowered to 4000');
    vi.stubEnv('EUROGRID_CLAMP_LIMITS', 'false');
    expect((await read({ limit: 4001 })).error?.reason).toBe('invalid_arguments');
  });

  it('is marked as loading while one of the years is, and gives the others', async () => {
    tools.setFile({ dataset: 'hydro_storage', period: '2025' }, 'loading');
    const answer = await read({ areas: ['Norway'], to_week: '2026-W51' });
    expect(answer.data).toMatchObject({
      outcome: 'loading',
      pending_files: ['hydro_storage 2025'],
      rows: [{ stored_mwh: 50_872_845 }],
    });
    expect(answer.data.notice).toContain('Repeat the same call to continue');
    expect(missingFromText(answer)).toEqual([]);
  });

  it('is refused for a name that is no area, and when no year could be loaded', async () => {
    expect((await read({ areas: ['Atlantis'] })).error?.reason).toBe('area_not_found');
    const failed = serviceUnavailable('No answer.', { reason: 'upstream_unavailable' });
    for (const period of ['2025', '2026', '2015', '2016', '2017', '2018', '2019', '2020', '2021']) {
      tools.setFile({ dataset: 'hydro_storage', period }, { failed });
    }
    expect((await read({ areas: ['Norway'] })).error?.reason).toBe('upstream_unavailable');
  });

  it('is given up once the call is cancelled', async () => {
    const call = getHydroStorage.handler(
      getHydroStorage.input.parse({}),
      createMockContext({
        errors: getHydroStorage.errors,
        signal: AbortSignal.abort(new Error('stopped by the caller')),
      }),
    );
    await expect(call).rejects.toThrow('stopped by the caller');
  });
});

describe('published zeros (R8)', () => {
  const zeroTools = useTools(
    {
      storage: [
        // GE: 2026-W01 is 0, 2026-W02 is 16360 (change_mwh uses 2026-W01=0, last_year_mwh uses 2025-W02=0),
        // 2026-W03 is 0; 2024-W02 is 100, 2025-W02 is 0; 2026-W20 is 50000 with non-zero comparisons.
        ...levels(
          'GE',
          [2024, 2, 100],
          [2025, 2, 0],
          [2026, 1, 0],
          [2026, 2, 16360],
          [2026, 3, 0],
          [2025, 20, 48000],
          [2026, 19, 49000],
          [2026, 20, 50000],
        ),
        // SI: isolated 0 week in 2026-W02 for multi-area grouping.
        ...levels('SI', [2026, 1, 2600], [2026, 2, 0], [2026, 3, 2600]),
        // NO: normal non-zero control.
        ...levels('NO', [2025, 2, 60_000_000], [2026, 1, 51_000_000], [2026, 2, 50_000_000]),
      ],
    },
    { now: '2026-12-24T05:00Z' },
  );

  it('keeps published zero values and comparisons unchanged and stays silent on non-zero windows with unrelated zeros elsewhere', async () => {
    const ge = await zeroTools.call(getHydroStorage, {
      areas: ['Georgia'],
      from_week: '2026-W01',
      to_week: '2026-W03',
    });
    expect(ge.data.outcome).toBe('complete');
    expect(ge.data.rows[1]).toMatchObject({
      week: '2026-W02',
      stored_mwh: 16360,
      change_mwh: 16360,
      last_year_mwh: 0,
      earlier: { min: 0, max: 100 },
    });
    expect(missingFromText(ge)).toEqual([]);

    // 2026-W20 and its comparison weeks (2026-W19, 2025-W20) have no zeros despite zeros in W01..W03.
    const clean = await zeroTools.call(getHydroStorage, {
      areas: ['Georgia'],
      to_week: '2026-W20',
    });
    expect(clean.data.notes).toEqual([]);

    const no = await zeroTools.call(getHydroStorage, {
      areas: ['Norway'],
      from_week: '2026-W01',
      to_week: '2026-W02',
    });
    expect(no.data.notes).toEqual([]);
  });

  it('warns on zero weeks in the window and in comparison weeks actually used, grouping multi-area calls', async () => {
    const span = await zeroTools.call(getHydroStorage, {
      areas: ['Georgia'],
      from_week: '2026-W01',
      to_week: '2026-W03',
      limit: 0,
    });
    const spanNote =
      'Energy stored in reservoirs and hydro storage plants, by week: published 0 for GE (2 weeks, first 2026-W01, last 2026-W03), GE (1 comparison week, 2025-W02). A zero here is as published and can stand for a missing value, so means, totals, lows, changes or forecast errors that include it can be wrong.';
    expect(span.data.notes).toContain(spanNote);
    expect(span.text).toContain(spanNote);
    expect(missingFromText(span)).toEqual([]);

    // 2026-W02 itself is 16,360 MWh, but change_mwh uses 2026-W01=0 and last_year_mwh/earlier use 2025-W02=0.
    // 2026-W03 is outside the window and must not be included.
    const compOnly = await zeroTools.call(getHydroStorage, {
      areas: ['Georgia'],
      to_week: '2026-W02',
    });
    const compNote =
      'Energy stored in reservoirs and hydro storage plants, by week: published 0 for GE (2 comparison weeks, first 2025-W02, last 2026-W01). A zero here is as published and can stand for a missing value, so means, totals, lows, changes or forecast errors that include it can be wrong.';
    expect(compOnly.data.notes).toContain(compNote);
    expect(missingFromText(compOnly)).toEqual([]);

    // Single zero week with no zero comparison weeks.
    const single = await zeroTools.call(getHydroStorage, {
      areas: ['Georgia'],
      to_week: '2026-W01',
    });
    expect(single.data.notes).toContain(
      'Energy stored in reservoirs and hydro storage plants, by week: published 0 for GE (1 week, 2026-W01). A zero here is as published and can stand for a missing value, so means, totals, lows, changes or forecast errors that include it can be wrong.',
    );

    // Multi-area grouping (GE and SI both affected; NO clean).
    const multi = await zeroTools.call(getHydroStorage, {
      areas: ['Georgia', 'Norway', 'Slovenia'],
      from_week: '2026-W01',
      to_week: '2026-W03',
    });
    const multiNote =
      'Energy stored in reservoirs and hydro storage plants, by week: published 0 for GE (2 weeks, first 2026-W01, last 2026-W03), GE (1 comparison week, 2025-W02), SI (1 week, 2026-W02). A zero here is as published and can stand for a missing value, so means, totals, lows, changes or forecast errors that include it can be wrong.';
    expect(multi.data.notes).toContain(multiNote);
    expect(multi.text).toContain(multiNote);
    expect(missingFromText(multi)).toEqual([]);
  });
});

describe('gaps_limit wiring', () => {
  const gapTools = useTools(
    {
      storage: levels(
        'NO',
        [2026, 1, 100],
        [2026, 3, 100],
        [2026, 5, 100],
        [2026, 7, 100],
        [2026, 9, 100],
      ),
    },
    { now: '2026-12-24T05:00Z' },
  );

  it('cuts weekly gaps with gaps_limit and composes gapsNotice with open-window paging', async () => {
    const answer = await gapTools.call(getHydroStorage, {
      areas: ['NO'],
      from_week: '2026-W01',
      limit: 2,
      gaps_limit: 1,
    });
    expect(answer.data.coverage[0].gaps).toHaveLength(1);
    expect(answer.data.coverage[0].gaps_total).toBe(4);
    expect(answer.data.notice).toContain('For the next page pass offset 2');
    expect(answer.data.notice).toContain('Also pass to_week 2026-W09');
    expect(answer.data.notice).toContain(
      'Coverage lists 1 of 4 gaps. For all of them, pass gaps_limit 4.',
    );
    expect(missingFromText(answer)).toEqual([]);
  });
});
