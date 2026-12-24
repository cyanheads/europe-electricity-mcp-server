/**
 * @fileoverview Staged tables on a real DuckDB: row limits, which table goes first, how long one stays, and whose it is.
 * @module tests/services/canvas/canvas-bridge.test
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type CanvasBridge,
  droppedNotice,
  type StageJob,
  TABLE_NAME,
} from '@/services/canvas/canvas-bridge.js';
import { openCanvas } from '../../helpers/real-canvas.js';
import { useTempDir } from '../../helpers/temp-dir.js';

const HOUR_MS = 3_600_000;
const dir = useTempDir();
let bridge: CanvasBridge;
let close: () => Promise<void>;
let stateOf: ReturnType<typeof openCanvas>['stateOf'];
let ctx: Context;

// The canvas loads its native module on first use, which is no part of what a test here waits for.
beforeAll(async () => {
  await import('@duckdb/node-api');
});
beforeEach(() => {
  ({ bridge, close, stateOf } = openCanvas(dir()));
  ctx = createMockContext();
});
afterEach(async () => {
  vi.useRealTimers();
  await close();
});

/** A table of one column. `rowCount` is what the caller says it will be. */
const job = (values: readonly number[], more: Partial<StageJob> = {}): StageJob => ({
  arguments: {},
  columns: [{ name: 'n', type: 'INTEGER' }],
  rowCount: values.length,
  rows: values.map((n) => ({ n })),
  tool: 'eurogrid_get_prices',
  ...more,
});
/** Leaves a canvas without tables. Queries need one, and only staging opens it. */
const openEmpty = async () => {
  const { staged } = await bridge.stage(ctx, job([1]));
  await bridge.drop(ctx, staged?.table ?? '');
};
/** Makes a table of so many rows under that name, inside the engine. */
const fill = (registerAs: string, rows: number) =>
  bridge.query(ctx, {
    limit: 0,
    registerAs,
    sql: `SELECT range::INTEGER AS n FROM range(${rows})`,
  });
const names = async () => (await bridge.describe(ctx)).map(({ table }) => table).sort();
const reasonOf = (call: Promise<unknown>) =>
  call.then(
    () => undefined,
    (error) => error.data?.reason ?? error.message,
  );

describe('stage', () => {
  it('keeps the rows under a new name each time, with the call that made them', async () => {
    const first = await bridge.stage(
      ctx,
      job([], {
        arguments: { areas: ['NO2'], from: '2026-07-01' },
        columns: [
          { name: 'hour', type: 'TIMESTAMP' },
          { name: 'price', type: 'DOUBLE' },
          { name: 'note', type: 'VARCHAR' },
        ],
        rowCount: 2,
        rows: [
          { hour: Date.UTC(2026, 6, 1, 12), price: -0.01, note: 'a|b' },
          { hour: Date.UTC(2026, 6, 1, 13) },
        ],
      }),
    );
    const { table, row_count } = first.staged ?? { table: '', row_count: 0 };
    expect(table).toMatch(/^df_[A-Z0-9]{5}_[A-Z0-9]{5}$/);
    expect(row_count).toBe(2);
    expect(first).not.toHaveProperty('notice');
    const second = await bridge.stage(ctx, job([1]));
    expect(second.staged?.table).not.toBe(table);

    const { rows } = await bridge.query(ctx, { limit: 9, sql: `FROM ${table} ORDER BY hour` });
    expect(rows).toEqual([
      { hour: '2026-07-01 12:00:00', price: -0.01, note: 'a|b' },
      { hour: '2026-07-01 13:00:00', price: null, note: null },
    ]);
    expect(await bridge.describe(ctx, table)).toMatchObject([
      { arguments: { areas: ['NO2'], from: '2026-07-01' }, source_tool: 'eurogrid_get_prices' },
    ]);
  });

  it('takes 2,000,000 rows and reads none of one more', async () => {
    const rows = {
      *[Symbol.iterator](): Generator<Record<string, unknown>> {
        yield* [];
        throw new Error('read');
      },
    };
    const window = { from: '2026-01-01', to: '2026-12-31' };
    const over = await bridge.stage(ctx, job([], { arguments: window, rowCount: 2_000_001, rows }));
    // 365 days, of which 2,000,000 of 2,000,001 rows are 364.99.
    expect(over).toEqual({
      notice:
        'No table was made: the window has 2,000,001 rows, and a table holds at most 2,000,000. Stage about 364 days at a time, or fewer areas.',
    });
    const unbounded = await bridge.stage(ctx, job([], { rowCount: 5_000_000, rows }));
    expect(unbounded.notice).toContain('5,000,000 rows');
    expect(unbounded.notice).toContain('Stage fewer areas at a time.');
    expect(await names()).toEqual([]);

    expect((await bridge.stage(ctx, job([1], { rowCount: 2_000_000 }))).staged).toBeDefined();
  });

  it('works through one table at a time, also after one that failed', async () => {
    const log: string[] = [];
    const told = (name: string, fails: boolean): Iterable<Record<string, unknown>> => ({
      *[Symbol.iterator]() {
        log.push(`${name} starts`);
        for (let n = 0; n < 6000; n++) yield { n };
        log.push(`${name} ends`);
        if (fails) throw new Error('no more rows');
      },
    });
    const calls = await Promise.allSettled([
      bridge.stage(ctx, job([], { rowCount: 6000, rows: told('first', true) })),
      bridge.stage(ctx, job([], { rowCount: 6000, rows: told('second', false) })),
    ]);
    expect(calls.map(({ status }) => status)).toEqual(['rejected', 'fulfilled']);
    expect(log).toEqual(['first starts', 'first ends', 'second starts', 'second ends']);
    expect(await names()).toHaveLength(1);
  });

  it('leaves no table when it is cancelled half-way', async () => {
    const stop = new AbortController();
    const cancelled = createMockContext({ signal: stop.signal });
    const rows = {
      *[Symbol.iterator]() {
        for (let n = 0; n < 20_000; n++) {
          if (n === 6000) stop.abort();
          yield { n };
        }
      },
    };
    await expect(bridge.stage(cancelled, job([], { rowCount: 20_000, rows }))).rejects.toThrow();
    expect(await names()).toEqual([]);
  });
});

describe('a canvas', () => {
  beforeEach(openEmpty);

  it('holds 6,000,000 rows, and then drops the table used longest ago', async () => {
    await fill('df_AAAAA_00001', 2_000_000);
    await fill('df_AAAAA_00002', 2_000_000);
    await fill('df_AAAAA_00003', 1_999_999);
    const full = await bridge.stage(ctx, job([1]));
    expect(full).not.toHaveProperty('notice');
    expect(await names()).toHaveLength(4);

    // Used again, in another spelling, so the second table is now the one used longest ago.
    await bridge.query(ctx, { limit: 1, sql: 'SELECT count(*) FROM df_aaaaa_00001' });
    const over = await bridge.stage(ctx, job([1]));
    expect(over.notice).toBe('To make room, the staged table used longest ago was dropped.');
    expect((await stateOf(ctx.tenantId).list('staged/')).items).toHaveLength(4);
    expect(await names()).toEqual(
      ['df_AAAAA_00001', 'df_AAAAA_00003', full.staged?.table, over.staged?.table].sort(),
    );
    expect(await reasonOf(bridge.describe(ctx, 'df_AAAAA_00002'))).toBe('missing_table');
  });

  it('drops as many as it takes, and never the result that is being kept', async () => {
    await fill('df_BBBBB_00001', 1_000_000);
    await fill('df_BBBBB_00002', 1_000_000);
    await fill('df_BBBBB_00003', 2_000_000);
    await fill('df_BBBBB_00004', 2_000_000);
    const { registered } = await fill('df_BBBBB_00005', 1_500_000);
    expect(registered?.dropped).toBe(2);
    expect(await names()).toEqual(['df_BBBBB_00003', 'df_BBBBB_00004', 'df_BBBBB_00005']);
    expect(droppedNotice(2)).toBe(
      'To make room, the 2 staged tables used longest ago were dropped.',
    );
    expect(droppedNotice(0)).toBeUndefined();
  });
});

describe('a table', () => {
  const START = Date.UTC(2026, 11, 24);
  beforeEach(() => {
    // The canvas takes its clock when it is made.
    vi.useFakeTimers({ now: START, toFake: ['Date'] });
    ({ bridge, close, stateOf } = openCanvas(dir()));
  });
  const iso = (hours: number) => new Date(START + hours * HOUR_MS).toISOString();

  it('stays for 24 hours after it was last used', async () => {
    const { staged } = await bridge.stage(ctx, job([1]));
    const table = staged?.table ?? '';
    expect(staged?.expires_at).toBe(iso(24));
    vi.setSystemTime(START + 10 * HOUR_MS);
    await bridge.query(ctx, { limit: 1, sql: `FROM ${table}` });
    expect(await bridge.describe(ctx, table)).toMatchObject([
      { created_at: iso(0), expires_at: iso(34) },
    ]);
  });

  it('is unknown, like all the others, once the canvas has gone unused for longer', async () => {
    const { staged } = await bridge.stage(ctx, job([1]));
    vi.setSystemTime(START + 25 * HOUR_MS);
    expect(await reasonOf(bridge.describe(ctx, staged?.table))).toBe('missing_table');
    expect(await reasonOf(bridge.query(ctx, { limit: 1, sql: `FROM ${staged?.table}` }))).toBe(
      'missing_table',
    );
    expect(await bridge.describe(ctx)).toEqual([]);
    await stateOf(ctx.tenantId).set('staged/left_over', {});
    vi.setSystemTime(START + 50 * HOUR_MS);
    const next = await bridge.stage(ctx, job([2]));
    expect((await stateOf(ctx.tenantId).list('staged/')).items).toHaveLength(1);
    expect(await names()).toEqual([next.staged?.table]);
  });

  it('goes with its canvas, whose last day comes a week after its first', async () => {
    await bridge.stage(ctx, job([1]));
    for (let hours = 20; hours <= 160; hours += 20) {
      vi.setSystemTime(START + hours * HOUR_MS);
      await bridge.stage(ctx, job([hours]));
    }
    // Eight hours before the end, not a day.
    const { staged } = await bridge.stage(ctx, job([1]));
    expect(staged?.expires_at).toBe(iso(168));
  });
});

describe('the tables', () => {
  it('are listed the newest first, and a dropped one no more', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 24), toFake: ['Date'] });
    const made: string[] = [];
    for (let n = 0; n < 3; n++) {
      vi.advanceTimersByTime(1000);
      made.push((await bridge.stage(ctx, job([n]))).staged?.table ?? '');
    }
    const listed = async () => (await bridge.describe(ctx)).map(({ table }) => table);
    expect(await listed()).toEqual(made.toReversed());
    expect(await bridge.drop(ctx, made[1]?.toLowerCase() ?? '')).toBe(true);
    expect(await bridge.drop(ctx, made[1] ?? '')).toBe(false);
    expect(await listed()).toEqual([made[2], made[0]]);
  });

  it('leave no record behind when they go, and are not listed without one', async () => {
    const state = stateOf(ctx.tenantId);
    const recorded = async () => (await state.list('staged/')).items.map(({ key }) => key);
    const { staged } = await bridge.stage(ctx, job([1]));
    const [record = ''] = await recorded();
    expect(record).toContain(staged?.table);
    await bridge.drop(ctx, staged?.table ?? '');
    expect(await recorded()).toEqual([]);

    // A record left over from a table that is gone goes once the tables are listed.
    const next = await bridge.stage(ctx, job([2]));
    await state.set(record, {});
    expect(await names()).toEqual([next.staged?.table]);
    expect(await recorded()).toHaveLength(1);
    // A table whose record isn't written yet is not listed.
    await state.deleteMany(await recorded());
    expect(await names()).toEqual([]);
  });

  it('are all found, however many there are', async () => {
    const { staged } = await bridge.stage(ctx, job([1]));
    const state = stateOf(ctx.tenantId);
    // A page of records holds 1,000. These come before the table's own.
    const left = Array.from({ length: 1001 }, (_, i) => `staged/a${i}`);
    await Promise.all(left.map((key) => state.set(key, {})));
    expect(await names()).toEqual([staged?.table]);
  });

  it('are nobody’s when nothing was ever staged', async () => {
    expect(await bridge.describe(ctx)).toEqual([]);
    expect(await bridge.drop(ctx, 'df_AAAAA_AAAAA')).toBe(false);
    expect(await reasonOf(bridge.describe(ctx, 'df_AAAAA_AAAAA'))).toBe('missing_table');
  });

  it.each([
    ['df_7K2QX_M04TB', true],
    ['df_7k2qx_m04tb', true],
    ['df_7K2QX_M04T', false],
    ['df_7K2QX_M04TBX', false],
    ['df_7K2QX-M04TB', false],
    ['x df_7K2QX_M04TB', false],
  ])('can be called %s: %s', (name, valid) => {
    expect(TABLE_NAME.test(name)).toBe(valid);
  });
});

describe('query', () => {
  beforeEach(async () => {
    await openEmpty();
    await fill('df_QUERY_00001', 5);
  });

  it('says whether the result has more rows than it returns, and how many a kept one has', async () => {
    const sql = 'FROM df_QUERY_00001 ORDER BY n DESC';
    expect(await bridge.query(ctx, { limit: 5, sql })).toMatchObject({
      row_count: 5,
      truncated: false,
    });
    expect(await bridge.query(ctx, { limit: 4, sql })).toMatchObject({
      row_count: 4,
      truncated: true,
      rows: [{ n: 4 }, { n: 3 }, { n: 2 }, { n: 1 }],
    });
    const kept = await bridge.query(ctx, { limit: 5, registerAs: 'df_QUERY_00002', sql });
    expect(kept).toMatchObject({ row_count: 5, truncated: false, registered: { dropped: 0 } });
    const cut = await bridge.query(ctx, { limit: 0, registerAs: 'df_QUERY_00003', sql });
    expect(cut).toMatchObject({ row_count: 5, truncated: true, rows: [] });
  });

  it.each([
    ['a semicolon', 'SELECT 1 AS n;', 1],
    ['a semicolon and comments', 'SELECT 1 AS n; -- done; really\n/* yes; */ ;', 1],
    ['a comment', 'SELECT 1 AS n -- done;', 1],
    ['text that looks like a comment', "SELECT '; -- it''s' AS n", "; -- it's"],
    ['a name that looks like a comment', 'SELECT 1 AS "n", 2 AS "; --"', 1],
    ['text in dollars', 'SELECT $a$; -- $$ /*$a$ AS n', '; -- $$ /*'],
    ['a sign and a comment', 'SELECT 3 - 2 /* / */ AS n --', 1],
  ])('keeps a result of SQL that ends in %s', async (_what, sql, n) => {
    const kept = await bridge.query(ctx, { limit: 1, registerAs: 'df_QUERY_00002', sql });
    expect(kept.rows).toMatchObject([{ n }]);
  });

  it('keeps nothing of two statements', async () => {
    const twice = { limit: 1, registerAs: 'df_QUERY_00002', sql: 'SELECT 1 AS n; SELECT 2 AS n' };
    expect(await reasonOf(bridge.query(ctx, twice))).toBeDefined();
    expect(await names()).toEqual(['df_QUERY_00001']);
  });

  it('counts the lines of an error as the caller wrote them, also for a result to keep', async () => {
    const call = { limit: 1, sql: 'SELECT n\nFROM df_QUERY_00001\nWHERE nn = 1' };
    const lineOf = (more = {}) =>
      bridge.query(ctx, { ...call, ...more }).then(
        () => undefined,
        (error) => /LINE (\d+)/.exec(JSON.stringify([error.message, error.data]))?.[1],
      );
    expect(await lineOf()).toBe('3');
    expect(await lineOf({ registerAs: 'df_QUERY_00002' })).toBe('3');
  });

  it('that the caller cancels is not one that ran into the time limit', async () => {
    const cancelled = createMockContext({ signal: AbortSignal.abort() });
    const reason = await reasonOf(bridge.query(cancelled, { limit: 1, sql: 'SELECT 1' }));
    expect(reason).not.toBe('query_timeout');
    expect(reason).toBeDefined();
    // Not even when the time runs out at the same moment.
    const stop = new AbortController();
    const limit = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      stop.abort();
      return AbortSignal.abort();
    });
    const leaving = createMockContext({ signal: stop.signal });
    const both = await reasonOf(bridge.query(leaving, { limit: 1, sql: 'SELECT 1' }));
    limit.mockRestore();
    expect(both).not.toBe('query_timeout');
    expect(both).toBeDefined();
  });

  it('for no rows says whether there are any', async () => {
    const none = { limit: 0, sql: 'FROM df_QUERY_00001 WHERE n = 3' };
    expect(await bridge.query(ctx, none)).toMatchObject({ rows: [], truncated: true });
    const empty = { limit: 0, sql: 'FROM df_QUERY_00001 WHERE n = 9' };
    expect(await bridge.query(ctx, empty)).toMatchObject({ rows: [], truncated: false });
  });
});
