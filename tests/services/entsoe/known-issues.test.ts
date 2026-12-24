/**
 * @fileoverview The list of open data problems, read from the help-centre page.
 * @module tests/services/entsoe/known-issues.test
 */

import { readFileSync } from 'node:fs';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createKnownIssues, type KnownIssues } from '@/services/entsoe/known-issues.js';
import { runClock, until, useFakeClock } from '../../helpers/clock.js';
import { useFakePlatform } from '../../helpers/use-fake-platform.js';

const platform = useFakePlatform();
useFakeClock('2026-12-24T06:00:00Z');

/** The page as published in December 2026, cut to two issues, the second with texts of its own. */
const PAGE = readFileSync(
  new URL('../../fixtures/upstream/known-issues.html.txt', import.meta.url),
  'utf8',
);
const URL_OF_PAGE = 'https://transparencyplatform.zendesk.com/hc/en-us/articles/52667143477777';

let issues: KnownIssues;
beforeEach(() => {
  issues = createKnownIssues(() => Math.floor(Date.now() / 1000));
});
const signal = new AbortController().signal;
const list = () => issues.list(signal);
const serve = (body: string) =>
  platform().answer('issues', () => Response.json({ article: { body, html_url: URL_OF_PAGE } }));

describe('the page', () => {
  it('becomes one entry for each open issue', async () => {
    serve(PAGE);
    expect(await list()).toEqual([
      {
        id: '9480270',
        title:
          'Missing Day-ahead Prices [12.1.D] for multiple bidding zones starting from 20/11/2026',
        category: 'Missing data',
        text: 'The publications of Day-ahead Prices [12.1.D] are currently missing for several bidding zones from 20/11/2026. The affected data provider(s) have been contacted to investigate.\n[image]',
        reported: '2026-11-19',
        updated: '2026-11-20',
        url: `${URL_OF_PAGE}#issue-9480270`,
      },
      {
        id: '9483010',
        title: 'Generation < 100 MW & "other" units',
        category: 'Incorrect data',
        text: 'First line — naïve\nSecond line',
        reported: '2026-12-01',
        updated: '2026-12-21',
        url: `${URL_OF_PAGE}#issue-9483010`,
      },
    ]);
  });

  it('loses its styles, and keeps a character it has no name for as written', async () => {
    serve(PAGE.replace('Second line', '<style>p { color: red }</style>5 &euro; &#x110000;'));
    expect((await list())[1]?.text).toBe('First line — naïve\n5 &euro; &#x110000;');
  });

  // Read again from every one of them to the end, this many would take longer than a test may.
  it.each(['<div', '<', '<img', '<h2 '])('can hold 100 KB of unclosed %s', async (unclosed) => {
    const many = unclosed.repeat(100_000 / unclosed.length);
    serve(PAGE.replace('Second line', `${many}<p>Second line`));
    const [, second] = await list();
    expect(second?.id).toBe('9483010');
    expect(second?.text.endsWith('\nSecond line')).toBe(true);
  });

  it('hides what follows a comment that never ends, so an issue without its dates is not guessed at', async () => {
    serve(PAGE.replace('Second line', '<!-- Second line'));
    await expect(list()).rejects.toMatchObject({ data: { reason: 'issues_unavailable' } });
  });

  it('can have no open issue, and its resolved ones are left out', async () => {
    const [open = '', resolved = ''] = PAGE.split(/(?=<h2[^>]*>Resolved)/);
    const noneOpen = open.slice(0, open.indexOf('<div id=')).replace('(2)', '(0)');
    const issue = open.slice(open.indexOf('<div id='), open.lastIndexOf('<div id='));
    serve(`${noneOpen}${resolved}${issue}`);
    expect(await list()).toEqual([]);
  });

  it.each<[string, (page: string) => string]>([
    ['has no heading of open issues', (page) => page.replace('Open issues', 'Issues')],
    ['states more issues than can be found', (page) => page.replace('(2)', '(3)')],
    ['states fewer', (page) => page.replace('(2)', '(1)')],
    ['has an issue without its dates', (page) => page.replace('Last updated:', 'Changed:')],
    ['has an issue without its category', (page) => page.replace(/>Missing data</, '><')],
    [
      'has an issue under another number',
      (page) => page.replace('Issue ID: 9480270', 'Issue ID: 1'),
    ],
  ])('is not guessed at when it %s', async (_name, change) => {
    const changed = change(PAGE);
    expect(changed).not.toBe(PAGE);
    serve(changed);
    await expect(list()).rejects.toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message:
        "The list of data problems in the ENTSO-E Transparency Platform's help centre no longer has the form this version reads.",
      data: { reason: 'issues_unavailable', retryable: true },
    });
  });

  it.each<[string, () => Response]>([
    ['an error', () => new Response('down', { status: 503 })],
    ['no JSON', () => new Response('<html></html>')],
    ['JSON without an article', () => Response.json({ error: 'RecordNotFound' })],
  ])('that comes back as %s is unavailable', async (_name, answer) => {
    platform().answer('issues', answer);
    await expect(list()).rejects.toMatchObject({ data: { reason: 'issues_unavailable' } });
  });

  it('is waited for 10 seconds', async () => {
    platform().hold('issues');
    const { ms, result } = await runClock(list());
    expect(ms).toBe(10_000);
    expect(result).toMatchObject({ reason: { data: { reason: 'issues_unavailable' } } });
  });
});

describe('the list', () => {
  it('is kept for an hour and shared by all who ask meanwhile', async () => {
    serve(PAGE);
    const [first, second] = await Promise.all([list(), list()]);
    expect(second).toEqual(first);
    await vi.advanceTimersByTimeAsync(3_599_000);
    await list();
    expect(platform().count('issues')).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    await list();
    expect(platform().count('issues')).toBe(2);
  });

  it('is asked for again a minute after it failed', async () => {
    await expect(list()).rejects.toThrow();
    serve(PAGE);
    await vi.advanceTimersByTimeAsync(59_000);
    await expect(list()).rejects.toThrow();
    expect(platform().count('issues')).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await list()).toHaveLength(2);
  });

  it('still comes for the others when one caller gives up', async () => {
    serve(PAGE);
    const release = platform().hold('issues');
    const caller = new AbortController();
    const leaving = issues.list(caller.signal);
    const staying = list();
    await until(() => platform().count('issues') === 1);
    const reason = new Error('no longer needed');
    caller.abort(reason);
    await expect(leaving).rejects.toBe(reason);
    release();
    expect(await staying).toHaveLength(2);
    await expect(issues.list(caller.signal)).rejects.toBe(reason);
    expect(platform().count('issues')).toBe(1);
  });
});
