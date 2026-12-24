/**
 * @fileoverview Paging over one list and over several sources, and what a page says about the next one.
 * @module tests/mcp-server/tools/page.test
 */

import { describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  countRows,
  type Page,
  pageNotice,
  pageOf,
  pageOfSources,
  type RowSource,
  reported,
} from '@/mcp-server/tools/page.js';

const signal = new AbortController().signal;

/** Rows named after their source and start. A start in `blank` has nothing to report. */
function source(name: string, starts: number[], blank: number[] = []): RowSource<string> {
  return {
    start: Float64Array.from(starts),
    has: (i) => !blank.includes(starts[i] ?? -1),
    row: (i) => `${name}${starts[i]}`,
  };
}

describe('a page of a list', () => {
  it.each([
    [0, 2, { rows: ['a', 'b'], total_rows: 5, next_offset: 2 }],
    [3, 2, { rows: ['d', 'e'], total_rows: 5 }],
    [4, 2, { rows: ['e'], total_rows: 5 }],
    [0, 5, { rows: ['a', 'b', 'c', 'd', 'e'], total_rows: 5 }],
    [5, 2, { rows: [], total_rows: 5 }],
    [9, 2, { rows: [], total_rows: 5 }],
    // No rows were asked for, so there is no next page to go to.
    [0, 0, { rows: [], total_rows: 5 }],
  ])('from offset %i with limit %i', (offset, limit, page) => {
    expect(pageOf(['a', 'b', 'c', 'd', 'e'], offset, limit)).toEqual(page);
  });
});

describe('a page of several sources', () => {
  // The second starts earlier, has no row at 20 and stops earlier; the third is empty.
  const sources = [
    source('a', [10, 20, 30, 40]),
    source('b', [0, 10, 20, 30], [20]),
    source('c', []),
  ];
  const whole = ['b0', 'a10', 'b10', 'a20', 'a30', 'b30', 'a40'];

  it('is ordered by start, then by source', async () => {
    expect(await pageOfSources(sources, 0, 100, signal)).toEqual({ rows: whole, total_rows: 7 });
  });

  it.each([1, 2, 3, 6, 7])('of %i rows leads to the whole, each row once', async (limit) => {
    const rows: string[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const page: Page<string> = await pageOfSources(sources, offset, limit, signal);
      expect(page.total_rows).toBe(7);
      rows.push(...page.rows);
      offset = page.next_offset;
    }
    expect(rows).toEqual(whole);
  });

  it('builds only the rows it returns', async () => {
    const row = vi.fn((i: number) => i);
    const many = {
      start: Float64Array.from({ length: 10_000 }, (_, i) => i),
      has: () => true,
      row,
    };
    const page = await pageOfSources([many], 9000, 3, signal);
    expect(page).toEqual({ rows: [9000, 9001, 9002], total_rows: 10_000, next_offset: 9003 });
    expect(row).toHaveBeenCalledTimes(3);
  });

  it('counts without rows for a limit of 0, past the end and without sources', async () => {
    expect(await pageOfSources(sources, 0, 0, signal)).toEqual({ rows: [], total_rows: 7 });
    expect(await pageOfSources(sources, 7, 5, signal)).toEqual({ rows: [], total_rows: 7 });
    expect(await pageOfSources([], 0, 5, signal)).toEqual({ rows: [], total_rows: 0 });
    expect(await countRows(sources, signal)).toBe(7);
  });

  it('takes several rows of one source with the same start', async () => {
    const page = await pageOfSources([source('a', [10, 10, 20]), source('b', [10])], 0, 9, signal);
    expect(page.rows).toEqual(['a10', 'a10', 'b10', 'a20']);
  });

  it('stops at its next pause when the call is cancelled', async () => {
    // Each look at the clock finds a second gone, so every step is due for a pause.
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 1000));
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const cancelled = AbortSignal.abort(new Error('stopped by the caller'));
    await expect(pageOfSources(sources, 0, 5, cancelled)).rejects.toThrow('stopped by the caller');
    await expect(countRows(sources, cancelled)).rejects.toThrow('stopped by the caller');
  });
});

describe('the notice', () => {
  it('gives the next offset, and the window where there is one', () => {
    const page = pageOf(['a', 'b', 'c'], 1, 1);
    expect(pageNotice(page, 1)).toBe(
      'Rows 2 to 2 of 3. For the next page pass offset 2, and keep the other arguments.',
    );
    expect(pageNotice(page, 1, { from: '2026-07-01', to: '2026-07-31' })).toBe(
      'Rows 2 to 2 of 3. For the next page pass offset 2, from 2026-07-01 and to 2026-07-31, and keep the other arguments.',
    );
  });

  it('says that an offset is past the end, and nothing when all is there', () => {
    const rows = ['a', 'b', 'c'];
    expect(pageNotice(pageOf(rows, 2, 1), 2)).toBeUndefined();
    expect(pageNotice(pageOf(rows, 3, 1), 3)).toBe('offset 3 is past the end: there are 3 rows.');
    expect(pageNotice(pageOf([], 0, 1), 0)).toBeUndefined();
    expect(pageNotice(pageOf([], 1, 1), 1)).toBe('offset 1 is past the end: there are 0 rows.');
    expect(pageNotice(pageOf(['a'], 1, 1), 1)).toBe('offset 1 is past the end: there is 1 row.');
  });
});

it('a row leaves out what was not reported, and keeps 0, false and null', () => {
  const row = { a: 0, b: Number.NaN, c: undefined, d: false, e: '', f: null, g: -0.01 };
  expect(Object.entries(reported(row))).toEqual([
    ['a', 0],
    ['d', false],
    ['e', ''],
    ['f', null],
    ['g', -0.01],
  ]);
});
