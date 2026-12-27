/**
 * @fileoverview Announced data problems beside the gaps they may explain, and none beside the others.
 * @module tests/mcp-server/tools/explain-gaps
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import { getGeneration } from '@/mcp-server/tools/definitions/get-generation.tool.js';
import { getPrices } from '@/mcp-server/tools/definitions/get-prices.tool.js';
import type { KnownIssue } from '@/services/types.js';
import { eicOf, publishedPrices } from '../../fixtures/published/read-published.js';
import { missingFromText } from '../../helpers/surfaces.js';
import { useTools } from '../../helpers/use-tools.js';

const DK_CTY = '10Y1001A1001A65H';
const IT_CTY = '10YIT-GRTN-----B';
const IE_SEM = eicOf('IE_SEM');
const ARTICLE_URL =
  'https://transparencyplatform.zendesk.com/hc/en-us/articles/52667143477777-List-of-reported-Transparency-Platform-data-issues';

/** The five live open issues captured from the ENTSO-E help centre on 2026-12-24. */
const CAPTURED_ISSUES: readonly KnownIssue[] = [
  {
    id: '9480270',
    title: 'Missing Day-ahead Prices [12.1.D] for multiple bidding zones starting from 20/11/2026',
    category: 'Missing data',
    text: 'The publications of Day-ahead Prices [12.1.D] are currently missing for several bidding zones from 20/11/2026. The affected data provider(s) have been contacted to investigate.\n[image]',
    reported: '2026-11-19',
    updated: '2026-11-20',
    url: `${ARTICLE_URL}#issue-9480270`,
  },
  {
    id: '9483010',
    title: 'Missing Aggregated Generation per Type [16.1.B&C] publication for Denmark',
    category: 'Missing data',
    text: 'Dear Transparency Platform users,\nEnerginet is aware of the missing publication of Aggregated Generation per Type [16.1.B&C] data on the ENTSO-E Transparency Platform and is working to resolve the issue and restore data publication.\nKind regards,\nTransparency Platform team on behalf of Energinet',
    reported: '2026-12-08',
    updated: '2026-12-21',
    url: `${ARTICLE_URL}#issue-9483010`,
  },
  {
    id: '9485128',
    title: '[19.12.2026] Missing Day-ahead Prices [12.1.D] for multiple bidding zones',
    category: 'Missing data',
    text: 'The publications of Day-ahead Prices [12.1.D] are currently missing for several bidding zones for delivery date 19.12.2026.\nThe affected data provider(s) have been contacted to investigate and close the gaps.\n[image]',
    reported: '2026-12-21',
    updated: '2026-12-21',
    url: `${ARTICLE_URL}#issue-9485128`,
  },
  {
    id: '9476694',
    title:
      '[Italy] Missing Aggregated Generation per Type [16.1.B&C] for Production Type Energy Storage',
    category: 'Missing data',
    text: 'Data for production type Energy Storage is missing.\nImpacted time period: 15.09.2026 to 15.10.2026.\nActual Generation per Production Type\nThe relevant data provider has been informed and the closing of gaps is expected soon.\n[image]',
    reported: '2026-10-29',
    updated: '2026-10-29',
    url: `${ARTICLE_URL}#issue-9476694`,
  },
  {
    id: '9485144',
    title: '[BZN|IE(SEM)] Missing Day-ahead Prices [12.1.D] since 17.12.2026',
    category: 'Missing data',
    text: 'The publications of Day-ahead Prices [12.1.D] for BZN|IE(SEM is currently missing on the Transparency Platform since 17.12.2026.\nThe affected data provider(s) have been contacted to investigate and close the gaps.\n[image]',
    reported: '2026-12-21',
    updated: '2026-12-21',
    url: `${ARTICLE_URL}#issue-9485144`,
  },
];

const idsOf = (entry: { may_explain?: { id: string }[] }): string[] =>
  entry.may_explain?.map(({ id }) => id) ?? [];

const tools = useTools(
  { series: publishedPrices('prices-2026-12-19') },
  { now: '2026-12-24T05:00Z' },
);
const call = { areas: ['DE-LU', 'AT'], from: '2026-12-19', to: '2026-12-19', limit: 0 };
const issue = (id: string, title: string, text = '', reported = '2026-12-19'): KnownIssue => ({
  category: 'Data',
  id,
  reported,
  text,
  title,
  updated: '2026-12-20',
  url: `https://example.org/known-issues#${id}`,
});

describe('intraday coverage', () => {
  const intraday = useTools(
    {
      series: [
        {
          area: eicOf('CZ'),
          column: 'price',
          currency: 'EUR',
          dataset: 'prices',
          item: 'intraday:1',
          minutes: 15,
          start: '2026-12-01T23:00Z',
          values: [233.37],
        },
      ],
    },
    { now: '2026-12-24T05:00Z' },
  );

  it.each([0, 1])('excludes day-ahead-only notices with gaps_limit %i', async (limit) => {
    intraday.setIssues([
      ...CAPTURED_ISSUES,
      issue('ida', 'Intra-day prices 12.1.D', '', '2026-12-02'),
      issue('both', 'Intraday and day ahead 12.1.D', '', '2026-12-02'),
    ]);
    const answer = await intraday.call(getPrices, {
      areas: ['CZ'],
      market: 'intraday',
      from: '2026-12-01',
      to: '2026-12-01',
      gaps_limit: limit,
    });
    expect(idsOf(answer.data.coverage[0])).toEqual(['ida', 'both']);
    expect(answer.text).not.toContain('9480270');
    expect(missingFromText(answer)).toEqual([]);
  });
});

it('matches only the relevant market even for a hidden gap', async () => {
  tools.setIssues([
    issue('day', 'DAY–AHEAD Prices 12.1.D'),
    issue('other', 'Prices 12.1.D', 'INTRA DAY'),
    issue('both', 'Intraday and day ahead prices 12.1.D'),
    issue('generic', 'Prices 12.1.D'),
  ]);
  const answer = await tools.call(getPrices, { ...call, gaps_limit: 0 });
  expect(idsOf(answer.data.coverage[0])).toEqual(['day', 'both', 'generic']);
  expect(answer.text).not.toContain('#other');
  expect(missingFromText(answer)).toEqual([]);
});

it('sets an announcement beside the gap with its title, dates and link', async () => {
  tools.setIssues([
    issue('7', '[19.12.2026] Prices 12.1.D missing | `auction` *failed*'),
    issue('1', '[19.12.2026] Load 6.1.A missing'),
    issue('2', '[19.12.2026] Prices 12.1.D missing for France'),
    issue('3', '[17.12.2026] Prices 12.1.D missing'),
  ]);
  const answer = await tools.call(getPrices, call);
  const [germany, austria] = answer.data.coverage;
  // Not the one on another dataset, on another country or on another day.
  expect(germany.may_explain).toEqual([
    {
      id: '7',
      title: '[19.12.2026] Prices 12.1.D missing | `auction` *failed*',
      reported: '2026-12-19',
      updated: '2026-12-20',
      url: 'https://example.org/known-issues#7',
    },
  ]);
  // A complete series has nothing to explain.
  expect(austria).not.toHaveProperty('may_explain');
  expect(answer.text).toContain('\\[19.12.2026\\] Prices 12.1.D missing \\| \\`auction\\`');
  expect(answer.text).toContain('<https://example.org/known-issues#7>');
  expect(missingFromText(answer)).toEqual([]);
});

it('puts an announcement that names the day before one that only came soon after', async () => {
  tools.setIssues([
    issue('9', 'Prices 12.1.D delayed', '', '2026-12-26'),
    issue('8', 'Prices 12.1.D missing since 19.12.2026'),
    issue('10', 'Prices 12.1.D delayed', '', '2026-12-27'),
  ]);
  const { data } = await tools.call(getPrices, call);
  // The tenth was reported more than a week after the gap.
  expect(data.coverage[0].may_explain.map(({ id }: { id: string }) => id)).toEqual(['8', '9']);
});

it.each([
  ['an everyday word that is also a code', 'Our IT team is looking into it since 10 AM CET.', true],
  ['the area by its code', 'Affected: BZN|DE-LU.', true],
  ['the country by its code', 'Affected: CTY|DE and BZN|IT-North.', true],
  ['another country by its code', 'Affected: BZN|FR.', false],
  ['another country by its code in brackets', 'Affected: Energinet (DK).', false],
  ['another country by name', 'The data of Italy is affected.', false],
])('reads %s in the text of an announcement', async (_what, text, applies) => {
  tools.setIssues([issue('5', '[19.12.2026] Prices 12.1.D missing', text)]);
  const { data } = await tools.call(getPrices, call);
  expect(data.coverage[0].may_explain?.length ?? 0).toBe(applies ? 1 : 0);
});

it('answers without an explanation when the list cannot be read, and says so', async () => {
  tools.setIssues(
    new McpError(JsonRpcErrorCode.ServiceUnavailable, 'No answer.', {
      reason: 'issues_unavailable',
    }),
  );
  const { data, error } = await tools.call(getPrices, call);
  expect(error).toBeUndefined();
  expect(data.summary).toMatchObject([{ area: 'AT', intervals: 96 }]);
  const note =
    "The platform's list of known problems could not be read, so the gaps come without an explanation.";
  expect(data.notes).toContain(note);
  // The list isn't read for an answer without a gap.
  const whole = await tools.call(getPrices, { ...call, areas: ['AT'] });
  expect(whole.data.notes).not.toContain(note);
});

describe('title dates, non-missing gaps and old windows (characterization)', () => {
  const env = useTools(
    {
      files: [
        { dataset: 'prices', period: '2019-06' },
        { dataset: 'prices', period: '2026-12' },
      ],
      series: [
        ...publishedPrices('prices-2026-12-19'),
        {
          area: IE_SEM,
          column: 'price',
          currency: 'EUR',
          dataset: 'prices',
          item: 'day_ahead:1',
          minutes: 60,
          start: '2026-12-16T00:00Z',
          values: Array.from({ length: 24 }, () => 100),
        },
        {
          area: eicOf('DE_LU'),
          column: 'price',
          currency: 'EUR',
          dataset: 'prices',
          item: 'day_ahead:1',
          minutes: 60,
          start: '2019-06-10T00:00Z',
          values: [40, ...Array.from({ length: 23 }, () => null), 42],
        },
      ],
    },
    { now: '2026-12-24T05:00Z' },
  );

  it('matches captured title dates: single day (9485128), starting from (9480270) and since (9485144)', async () => {
    env.setIssues(CAPTURED_ISSUES);
    const de = await env.call(getPrices, {
      areas: ['DE-LU'],
      from: '2026-12-19',
      to: '2026-12-19',
      limit: 0,
    });
    expect(idsOf(de.data.coverage[0])).toEqual(['9485128', '9480270']);
    expect(missingFromText(de)).toEqual([]);

    const ie = await env.call(getPrices, {
      areas: ['IE-SEM'],
      from: '2026-12-17',
      to: '2026-12-17',
      limit: 0,
    });
    expect(idsOf(ie.data.coverage[0])).toEqual(['9485144', '9480270']);
    expect(missingFromText(ie)).toEqual([]);
  });

  it('never attaches issues to a not_yet_published gap or reads the list for it', async () => {
    env.setIssues(
      new McpError(JsonRpcErrorCode.ServiceUnavailable, 'No answer.', {
        reason: 'issues_unavailable',
      }),
    );
    const future = await env.call(getPrices, {
      areas: ['DE-LU'],
      from: '2026-12-26',
      to: '2026-12-26',
      limit: 0,
    });
    expect(future.data.coverage[0].outcome).toBe('not_yet_published');
    expect(future.data.coverage[0]).not.toHaveProperty('may_explain');
    expect(future.data.notes).not.toContain(
      "The platform's list of known problems could not be read, so the gaps come without an explanation.",
    );
  });

  it('leaves a 2019 gap without a recent undated issue', async () => {
    env.setIssues([issue('recent', 'Prices 12.1.D delayed', '', '2026-12-08')]);
    const old = await env.call(getPrices, {
      areas: ['DE-LU'],
      from: '2019-06-10',
      to: '2019-06-10',
      limit: 0,
    });
    expect(old.data.coverage[0].outcome).toBe('partial');
    expect(old.data.coverage[0]).not.toHaveProperty('may_explain');
  });
});

describe('unended gaps and per-gap termination for undated issues', () => {
  // Denmark generation stops at 2026-11-04T08:45+01:00 (2026-11-04T07:45Z); 2026-12 has no DK values.
  const dkNovValues = Array.from({ length: 3 * 96 + 36 }, () => 1200);
  const dkEnv = useTools(
    {
      files: [
        { dataset: 'generation', period: '2019-06' },
        { dataset: 'generation', period: '2026-10' },
        { dataset: 'generation', period: '2026-11' },
        { dataset: 'generation', period: '2026-12' },
      ],
      series: [
        {
          area: DK_CTY,
          column: 'output',
          dataset: 'generation',
          item: 'wind_onshore',
          minutes: 15,
          start: '2026-10-31T23:00Z',
          values: dkNovValues,
        },
        {
          area: DK_CTY,
          column: 'output',
          dataset: 'generation',
          item: 'wind_onshore',
          minutes: 60,
          start: '2019-06-01T00:00Z',
          values: [500],
        },
      ],
    },
    { now: '2026-12-24T12:00Z' },
  );

  it.each([
    ['2026-11-10', '2026-11-30'],
    ['2026-11-20', '2026-11-20'],
    ['2026-11-10', '2026-12-01'],
    ['2026-11-01', '2026-12-24'],
  ])('attaches undated issue 9483010 to Denmark unended gap %s..%s', async (from, to) => {
    dkEnv.setIssues(CAPTURED_ISSUES);
    const answer = await dkEnv.call(getGeneration, { areas: ['Denmark'], from, to, limit: 0 });
    expect(answer.data.coverage[0].newest).toBe('2026-11-04T08:45:00+01:00');
    expect(idsOf(answer.data.coverage[0])).toEqual(['9483010']);
    expect(missingFromText(answer)).toEqual([]);
  });

  it('keeps an earlier window unchanged when an unrelated later file is cached', async () => {
    dkEnv.setIssues(CAPTURED_ISSUES);
    const before = await dkEnv.call(getGeneration, {
      areas: ['Denmark'],
      from: '2026-11-10',
      to: '2026-11-30',
      limit: 0,
    });
    // Storing a newer value in an unrelated later month must not affect a call that only reads 2026-11.
    dkEnv.store({
      series: [
        {
          area: DK_CTY,
          column: 'output',
          dataset: 'generation',
          item: 'wind_onshore',
          minutes: 15,
          start: '2027-01-02T00:00Z',
          values: [900],
        },
      ],
    });
    const after = await dkEnv.call(getGeneration, {
      areas: ['Denmark'],
      from: '2026-11-10',
      to: '2026-11-30',
      limit: 0,
    });
    expect(idsOf(before.data.coverage[0])).toEqual(['9483010']);
    expect(idsOf(after.data.coverage[0])).toEqual(['9483010']);
    expect(after.data.coverage[0].newest).toBe('2026-11-04T08:45:00+01:00');
  });

  it('omits recent undated issue 9483010 on an unended 2019 gap', async () => {
    dkEnv.setIssues(CAPTURED_ISSUES);
    const answer = await dkEnv.call(getGeneration, {
      areas: ['Denmark'],
      from: '2019-06-15',
      to: '2019-06-15',
      limit: 0,
    });
    expect(answer.data.coverage[0].outcome).toBe('missing_upstream');
    expect(answer.data.coverage[0]).not.toHaveProperty('may_explain');
  });
});

describe('calendar-month boundary, January rollover, newest null and multi-gap windows', () => {
  /**
   * Three series:
   * - DK: values on 2026-10-25 (stops there -> Oct 31 and Nov 1 are unended)
   * - IT: values on Nov 1, missing Nov 2, values Nov 3..4 (newest Nov 4), missing Nov 5 (unended)
   * - DE (prices): values on Nov 1, missing Nov 2, values Nov 3..14, missing Nov 15, values Nov 16..20 (two ended gaps)
   */
  const env = useTools(
    {
      files: [
        { dataset: 'generation', period: '2026-10' },
        { dataset: 'generation', period: '2026-11' },
        { dataset: 'generation', period: '2026-12' },
        { dataset: 'prices', period: '2026-11' },
      ],
      series: [
        {
          area: DK_CTY,
          column: 'output',
          dataset: 'generation',
          item: 'wind_onshore',
          minutes: 60,
          start: '2026-10-25T00:00Z',
          values: Array.from({ length: 24 }, () => 800),
        },
        {
          area: IT_CTY,
          column: 'output',
          dataset: 'generation',
          item: 'solar',
          minutes: 60,
          start: '2026-10-31T23:00Z',
          values: [
            ...Array.from({ length: 24 }, () => 500), // Nov 1
            ...Array.from({ length: 24 }, () => null), // Nov 2 (ended gap)
            ...Array.from({ length: 48 }, () => 500), // Nov 3..4
          ],
        },
        {
          area: eicOf('DE_LU'),
          column: 'price',
          currency: 'EUR',
          dataset: 'prices',
          item: 'day_ahead:1',
          minutes: 60,
          start: '2026-10-31T23:00Z',
          values: [
            ...Array.from({ length: 24 }, () => 80), // Nov 1
            ...Array.from({ length: 24 }, () => null), // Nov 2 (ended gap 1)
            ...Array.from({ length: 12 * 24 }, () => 80), // Nov 3..14
            ...Array.from({ length: 24 }, () => null), // Nov 15 (ended gap 2)
            ...Array.from({ length: 5 * 24 }, () => 80), // Nov 16..20
          ],
        },
      ],
    },
    { now: '2026-12-05T12:00Z' },
  );

  it('matches an unended gap from YYYY-MM-01 of the month before reported and rejects the day before', async () => {
    env.setIssues([
      issue('dk-undated', 'Generation 16.1.B&C missing for Denmark', '', '2026-12-08'),
    ]);
    const onFirst = await env.call(getGeneration, {
      areas: ['Denmark'],
      from: '2026-11-01',
      to: '2026-11-01',
      limit: 0,
    });
    expect(idsOf(onFirst.data.coverage[0])).toEqual(['dk-undated']);

    const dayBefore = await env.call(getGeneration, {
      areas: ['Denmark'],
      from: '2026-10-31',
      to: '2026-10-31',
      limit: 0,
    });
    expect(dayBefore.data.coverage[0]).not.toHaveProperty('may_explain');
  });

  it('rolls January reports back to prior-year December 1, including when newest is null', async () => {
    env.setIssues([
      issue('jan-rollover', 'Generation 16.1.B&C missing for Denmark', '', '2027-01-15'),
    ]);
    // 2026-12-02..2026-12-02 reads only 2026-12, which has no DK rows (newest === null) and isn't old enough to be never-filed.
    const decUnendedNull = await env.call(getGeneration, {
      areas: ['Denmark'],
      from: '2026-12-02',
      to: '2026-12-02',
      limit: 0,
    });
    expect(decUnendedNull.data.coverage[0].newest).toBeNull();
    expect(idsOf(decUnendedNull.data.coverage[0])).toEqual(['jan-rollover']);

    const decFirst = await env.call(getGeneration, {
      areas: ['Denmark'],
      from: '2026-12-01',
      to: '2026-12-01',
      limit: 0,
    });
    expect(idsOf(decFirst.data.coverage[0])).toEqual(['jan-rollover']);

    const novLast = await env.call(getGeneration, {
      areas: ['Denmark'],
      from: '2026-11-30',
      to: '2026-11-30',
      limit: 0,
    });
    expect(novLast.data.coverage[0]).not.toHaveProperty('may_explain');
  });

  it('evaluates ended vs unended per gap in multi-gap windows', async () => {
    // Only the ended Nov 2 gap: keeps the 7-day rule even though reported is in the same month.
    env.setIssues([
      issue('within-7d', 'Generation 16.1.B&C delayed for Italy', '', '2026-11-09'),
      issue('past-7d', 'Generation 16.1.B&C delayed for Italy', '', '2026-11-10'),
    ]);
    const endedOnly = await env.call(getGeneration, {
      areas: ['Italy'],
      from: '2026-11-01',
      to: '2026-11-04',
      limit: 0,
    });
    expect(idsOf(endedOnly.data.coverage[0])).toEqual(['within-7d']);

    // Same window extended to Nov 5 adds an unended gap after newest (Nov 4): undated Dec report matches via gap 2.
    env.setIssues([issue('dec-open', 'Generation 16.1.B&C delayed for Italy', '', '2026-12-08')]);
    const mixed = await env.call(getGeneration, {
      areas: ['Italy'],
      from: '2026-11-01',
      to: '2026-11-05',
      limit: 0,
    });
    expect(mixed.data.coverage[0].gaps).toHaveLength(2);
    expect(idsOf(mixed.data.coverage[0])).toEqual(['dec-open']);

    // Two ended gaps (Nov 2 and Nov 15, newest Nov 20): both follow the 7-day rule.
    env.setIssues([
      issue('too-late', 'Prices 12.1.D delayed for Germany', '', '2026-11-25'),
      issue('within-second', 'Prices 12.1.D delayed for Germany', '', '2026-11-22'),
    ]);
    const twoEnded = await env.call(getPrices, {
      areas: ['DE-LU'],
      from: '2026-11-01',
      to: '2026-11-20',
      limit: 0,
    });
    expect(twoEnded.data.coverage[0].gaps).toHaveLength(2);
    expect(idsOf(twoEnded.data.coverage[0])).toEqual(['within-second']);
  });
});

describe('Impacted time period line in issue text', () => {
  // Italy generation with gaps on 2026-09-14, 2026-09-15, 2026-10-15, 2026-10-16, and 2026-11-19 (ended by 2026-12-01T00:45+01:00).
  const itEnv = useTools(
    {
      files: [
        { dataset: 'generation', period: '2026-09' },
        { dataset: 'generation', period: '2026-10' },
        { dataset: 'generation', period: '2026-11' },
        { dataset: 'generation', period: '2026-12' },
      ],
      series: [
        {
          area: IT_CTY,
          column: 'output',
          dataset: 'generation',
          item: 'solar',
          minutes: 60,
          start: '2026-09-12T22:00Z',
          values: [
            ...Array.from({ length: 24 }, () => 400), // Sep 13
            ...Array.from({ length: 48 }, () => null), // Sep 14..15
            ...Array.from({ length: 24 }, () => 400), // Sep 16
          ],
        },
        {
          area: IT_CTY,
          column: 'output',
          dataset: 'generation',
          item: 'solar',
          minutes: 60,
          start: '2026-10-13T22:00Z',
          values: [
            ...Array.from({ length: 24 }, () => 400), // Oct 14
            ...Array.from({ length: 48 }, () => null), // Oct 15..16
            ...Array.from({ length: 24 }, () => 400), // Oct 17
          ],
        },
        {
          area: IT_CTY,
          column: 'output',
          dataset: 'generation',
          item: 'solar',
          minutes: 15,
          start: '2026-11-18T23:00Z',
          values: Array.from({ length: 43 }, () => 400), // 2026-11-19 00:00..10:30+01:00, missing from 10:45+01:00
        },
        {
          area: IT_CTY,
          column: 'output',
          dataset: 'generation',
          item: 'solar',
          minutes: 15,
          start: '2026-11-30T23:00Z',
          values: [400, 400, 400, 400], // up to 2026-12-01T00:45+01:00
        },
      ],
    },
    { now: '2026-12-24T12:00Z' },
  );

  it('omits 9476694 on Italy 2026-11-19 and attaches it only inside 2026-09-15..2026-10-15', async () => {
    itEnv.setIssues(CAPTURED_ISSUES);

    const nov19 = await itEnv.call(getGeneration, {
      areas: ['Italy'],
      from: '2026-11-19',
      to: '2026-11-19',
      limit: 0,
    });
    expect(nov19.data.coverage[0].outcome).toBe('partial');
    expect(nov19.data.coverage[0]).not.toHaveProperty('may_explain');

    for (const date of ['2026-09-15', '2026-10-15']) {
      const inside = await itEnv.call(getGeneration, {
        areas: ['Italy'],
        from: date,
        to: date,
        limit: 0,
      });
      expect(idsOf(inside.data.coverage[0])).toEqual(['9476694']);
      expect(missingFromText(inside)).toEqual([]);
    }

    for (const date of ['2026-09-14', '2026-10-16']) {
      const outside = await itEnv.call(getGeneration, {
        areas: ['Italy'],
        from: date,
        to: date,
        limit: 0,
      });
      expect(outside.data.coverage[0]).not.toHaveProperty('may_explain');
    }
  });

  it('sorts an issue dated via Impacted time period ahead of a newer undated issue', async () => {
    itEnv.setIssues([
      issue('undated-newer', '[Italy] Generation 16.1.B&C delayed', '', '2026-10-20'),
      CAPTURED_ISSUES.find(({ id }) => id === '9476694') as KnownIssue,
    ]);
    const answer = await itEnv.call(getGeneration, {
      areas: ['Italy'],
      from: '2026-10-15',
      to: '2026-10-15',
      limit: 0,
    });
    expect(idsOf(answer.data.coverage[0])).toEqual(['9476694', 'undated-newer']);
  });

  it.each([
    ['single day with dots', 'Impacted time period: 15.09.2026.', '2026-09-15', '2026-09-14'],
    ['single day with slashes', 'Impacted time period: 15/09/2026', '2026-09-15', '2026-10-15'],
    ['slash range', 'Impacted time period: 15/09/2026 - 15/10/2026', '2026-10-15', '2026-11-19'],
    ['open-ended since', 'Impacted time period: since 15.09.2026', '2026-11-19', '2026-09-14'],
    ['open-ended from', 'Impacted time period: from 15/10/2026', '2026-11-19', '2026-09-15'],
    [
      'case-insensitive label with spaces and CRLF',
      'Note.\r\n  IMPACTED TIME PERIOD : 15.09.2026 to 15.10.2026\r\n',
      '2026-09-15',
      '2026-11-19',
    ],
  ])(
    'parses %s on the Impacted time period line',
    async (_label, text, matchingDate, excludedDate) => {
      itEnv.setIssues([
        issue('body-dated', '[Italy] Generation 16.1.B&C missing', text, '2026-12-01'),
      ]);
      const hit = await itEnv.call(getGeneration, {
        areas: ['Italy'],
        from: matchingDate,
        to: matchingDate,
        limit: 0,
      });
      expect(idsOf(hit.data.coverage[0])).toEqual(['body-dated']);

      const miss = await itEnv.call(getGeneration, {
        areas: ['Italy'],
        from: excludedDate,
        to: excludedDate,
        limit: 0,
      });
      expect(miss.data.coverage[0]).not.toHaveProperty('may_explain');
    },
  );

  it('falls back to the undated rule when the Impacted time period line has no dates', async () => {
    itEnv.setIssues([
      issue(
        'no-date-within',
        '[Italy] Generation 16.1.B&C missing',
        'Impacted time period: under investigation.',
        '2026-11-26',
      ),
      issue(
        'no-date-late',
        '[Italy] Generation 16.1.B&C missing',
        'Impacted time period: under investigation.',
        '2026-11-27',
      ),
    ]);
    const answer = await itEnv.call(getGeneration, {
      areas: ['Italy'],
      from: '2026-11-19',
      to: '2026-11-19',
      limit: 0,
    });
    expect(idsOf(answer.data.coverage[0])).toEqual(['no-date-within']);
  });

  it('ignores non-labelled dates in issue text (updates, resolutions, mid-line prose)', async () => {
    const proseText = [
      'Update 15.09.2026: operator notified.',
      'Expected resolution: 15.10.2026.',
      'The impacted time period: 15.09.2026 to 15.10.2026 was discussed.',
    ].join('\n');
    itEnv.setIssues([
      issue('prose-only', '[Italy] Generation 16.1.B&C missing', proseText, '2026-11-20'),
    ]);

    // Treated as undated (not narrowed to Sep-Oct): matches Nov 19 (reported 1 day after), omits Sep 15.
    const nov19 = await itEnv.call(getGeneration, {
      areas: ['Italy'],
      from: '2026-11-19',
      to: '2026-11-19',
      limit: 0,
    });
    expect(idsOf(nov19.data.coverage[0])).toEqual(['prose-only']);

    const sep15 = await itEnv.call(getGeneration, {
      areas: ['Italy'],
      from: '2026-09-15',
      to: '2026-09-15',
      limit: 0,
    });
    expect(sep15.data.coverage[0]).not.toHaveProperty('may_explain');
  });

  it('gives title dates precedence over an Impacted time period line in text', async () => {
    itEnv.setIssues([
      issue(
        'title-wins',
        '[19.11.2026] [Italy] Generation 16.1.B&C missing',
        'Impacted time period: 15.09.2026 to 15.10.2026.',
        '2026-11-20',
      ),
    ]);
    const nov19 = await itEnv.call(getGeneration, {
      areas: ['Italy'],
      from: '2026-11-19',
      to: '2026-11-19',
      limit: 0,
    });
    expect(idsOf(nov19.data.coverage[0])).toEqual(['title-wins']);

    const sep15 = await itEnv.call(getGeneration, {
      areas: ['Italy'],
      from: '2026-09-15',
      to: '2026-09-15',
      limit: 0,
    });
    expect(sep15.data.coverage[0]).not.toHaveProperty('may_explain');
  });

  it('scans very long pathological issue text linearly without backtracking', async () => {
    const pathological = [
      `Impacted time period${' '.repeat(120_000)}`,
      'Impacted time period '.repeat(8_000),
      'Impacted time period: 15.09.2026 to 15.10.2026.',
    ].join('\n');
    itEnv.setIssues([
      issue('long-text', '[Italy] Generation 16.1.B&C missing', pathological, '2026-10-29'),
    ]);
    const hit = await itEnv.call(getGeneration, {
      areas: ['Italy'],
      from: '2026-09-15',
      to: '2026-09-15',
      limit: 0,
    });
    expect(idsOf(hit.data.coverage[0])).toEqual(['long-text']);

    const miss = await itEnv.call(getGeneration, {
      areas: ['Italy'],
      from: '2026-11-19',
      to: '2026-11-19',
      limit: 0,
    });
    expect(miss.data.coverage[0]).not.toHaveProperty('may_explain');
  });
});
