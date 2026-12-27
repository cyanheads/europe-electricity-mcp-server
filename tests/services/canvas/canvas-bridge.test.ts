/**
 * @fileoverview Staged tables on a real DuckDB: row limits, which table goes first, how long one stays, and whose it is.
 * @module tests/services/canvas/canvas-bridge.test
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { DuckdbProvider } from '@cyanheads/mcp-ts-core/canvas';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type CanvasBridge,
  droppedNotice,
  type StageJob,
} from '@/services/canvas/canvas-bridge.js';
import { TABLE_NAME } from '@/services/canvas/select.js';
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
  vi.restoreAllMocks();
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
/** Makes a small table count for more: `holds` replaces what was recorded of it when it was made. */
const pretend = async (table: string, holds: { row_count?: number; size_bytes?: number }) => {
  const state = stateOf(ctx.tenantId);
  const record = await state.get<{ row_count: number; size_bytes: number }>(`staged/${table}`);
  expect(record?.row_count).toBeGreaterThan(0);
  expect(record?.size_bytes).toBeGreaterThan(0);
  await state.set(`staged/${table}`, { ...record, ...holds });
};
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
    for (const [table, row_count] of [
      ['df_AAAAA_00001', 2_000_000],
      ['df_AAAAA_00002', 2_000_000],
      ['df_AAAAA_00003', 1_999_999],
    ] as const) {
      await fill(table, 10);
      await pretend(table, { row_count });
    }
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
    for (const [table, row_count] of [
      ['df_BBBBB_00001', 1_000_000],
      ['df_BBBBB_00002', 1_000_000],
      ['df_BBBBB_00003', 2_000_000],
      ['df_BBBBB_00004', 2_000_000],
    ] as const) {
      await fill(table, 10);
      await pretend(table, { row_count });
    }
    // With only the first gone there would be 6,000,001 rows.
    const { registered } = await fill('df_BBBBB_00005', 1_000_001);
    expect(registered?.dropped).toBe(2);
    expect(await names()).toEqual(['df_BBBBB_00003', 'df_BBBBB_00004', 'df_BBBBB_00005']);
    expect(droppedNotice(2)).toBe(
      'To make room, the 2 staged tables used longest ago were dropped.',
    );
    expect(droppedNotice(0)).toBeUndefined();
  });

  it('counts tables that are staged at the same time one after the other', async () => {
    await fill('df_BOTH0_00001', 10);
    await pretend('df_BOTH0_00001', { row_count: 5_999_999 });
    const both = await Promise.all([1, 2].map((n) => bridge.stage(ctx, job([n]))));
    expect(both.map(({ notice }) => notice !== undefined)).toEqual([false, true]);
    expect(await names()).toEqual(both.map(({ staged }) => staged?.table).sort());
  });

  it('holds 100 tables, and then drops the one used longest ago', async () => {
    const made: string[] = [];
    for (let n = 0; n < 100; n++) {
      const { notice, staged } = await bridge.stage(ctx, job([n]));
      expect(notice).toBeUndefined();
      made.push(staged?.table ?? '');
    }
    expect(await names()).toHaveLength(100);
    await bridge.query(ctx, { limit: 1, sql: `FROM ${made[0]}` });
    const over = await bridge.stage(ctx, job([1]));
    expect(over.notice).toBe('To make room, the staged table used longest ago was dropped.');
    const left = await names();
    expect(left).toHaveLength(100);
    expect(left).toContain(made[0]);
    expect(left).not.toContain(made[1]);
  }, 60_000);

  it('holds 3 GB of values, and then drops the table used longest ago', async () => {
    await fill('df_CCCCC_00001', 10);
    await fill('df_CCCCC_00002', 10);
    await pretend('df_CCCCC_00001', { size_bytes: 1.5e9 });
    await pretend('df_CCCCC_00002', { size_bytes: 1.4e9 });
    expect(await bridge.stage(ctx, job([1]))).not.toHaveProperty('notice');
    await pretend('df_CCCCC_00002', { size_bytes: 1.5e9 });
    expect((await bridge.stage(ctx, job([1]))).notice).toContain('was dropped');
    expect(await names()).not.toContain('df_CCCCC_00001');
    expect(await names()).toContain('df_CCCCC_00002');
  });

  it('is only read through when something has to go, and forgets what expired', async () => {
    const describe = vi.spyOn(DuckdbProvider.prototype, 'describe');
    const readThrough = () => describe.mock.calls.filter(([, , only]) => !only?.tableName).length;
    await bridge.stage(ctx, job([1]));
    await fill('df_DDDDD_00001', 10);
    expect(readThrough()).toBe(0);

    // What a table that has expired leaves behind counts until then, and isn't a table that was dropped.
    const state = stateOf(ctx.tenantId);
    const record = await state.get<object>('staged/df_DDDDD_00001');
    await state.set('staged/df_GONE0_00001', { ...record, row_count: 6_000_000 });
    expect(await bridge.stage(ctx, job([1]))).not.toHaveProperty('notice');
    expect(readThrough()).toBe(1);
    expect(await state.get('staged/df_GONE0_00001')).toBeNull();
    expect(await names()).toHaveLength(3);
  });
});

describe('a table that was just made', () => {
  beforeEach(openEmpty);
  const isThere = async (table: string) =>
    (await reasonOf(bridge.query(ctx, { limit: 1, sql: `SELECT 1 FROM ${table}` }))) === undefined;

  it('goes again when the call is cancelled before the table is known', async () => {
    const { promise: gate, resolve: open } = Promise.withResolvers<void>();
    const { promise: isStaging, resolve: staging } = Promise.withResolvers<void>();
    const write = DuckdbProvider.prototype.registerTable;
    vi.spyOn(DuckdbProvider.prototype, 'registerTable').mockImplementationOnce(async function (
      this: DuckdbProvider,
      ...args
    ) {
      staging();
      await gate;
      return await write.apply(this, args);
    });
    const other = bridge.stage(ctx, job([1]));
    await isStaging;
    // The query is done, but another table is being added.
    const stop = new AbortController();
    const made = Promise.withResolvers<void>();
    const run = DuckdbProvider.prototype.query;
    vi.spyOn(DuckdbProvider.prototype, 'query').mockImplementation(async function (
      this: DuckdbProvider,
      ...args
    ) {
      const answer = await run.apply(this, args);
      if (args[3]?.registerAs === 'df_EEEEE_00001') made.resolve();
      return answer;
    });
    const cancelled = bridge.query(createMockContext({ signal: stop.signal }), {
      limit: 0,
      registerAs: 'df_EEEEE_00001',
      sql: 'SELECT 1 AS n',
    });
    const failed = expect(cancelled).rejects.toThrow();
    await made.promise;
    stop.abort();
    await failed;
    open();
    await other;
    expect(await isThere('df_EEEEE_00001')).toBe(false);
  });

  it('goes again when the call that made it cannot be recorded', async () => {
    const set = vi.spyOn(stateOf(ctx.tenantId), 'set').mockRejectedValue(new Error('disk full'));
    await expect(fill('df_EEEEE_00002', 1)).rejects.toThrow('disk full');
    set.mockRestore();
    expect(await isThere('df_EEEEE_00002')).toBe(false);
    await fill('df_EEEEE_00002', 1);
    expect(await isThere('df_EEEEE_00002')).toBe(true);
  });
});

describe('queries at one time', () => {
  beforeEach(openEmpty);

  it('are two, the time others wait counts as theirs, and staging does not wait', async () => {
    const { promise: gate, resolve: open } = Promise.withResolvers<void>();
    const { promise: areTwo, resolve: two } = Promise.withResolvers<void>();
    const running: string[] = [];
    const run = DuckdbProvider.prototype.query;
    vi.spyOn(DuckdbProvider.prototype, 'query').mockImplementation(async function (
      this: DuckdbProvider,
      ...args
    ) {
      const [, name] = /held ([a-d])/.exec(args[1]) ?? [];
      if (name) {
        running.push(name);
        if (running.length === 2) two();
        await gate;
      }
      return await run.apply(this, args);
    });
    const ask = (name: string) =>
      bridge.query(ctx, { limit: 1, sql: `SELECT 'held ${name}' AS n` });
    const first = [ask('a'), ask('b')];
    await areTwo;
    const limit = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(limit.signal);
    const late = ask('c');
    const last = ask('d');

    expect((await bridge.stage(ctx, job([1]))).staged).toBeDefined();
    limit.abort();
    expect(await reasonOf(late)).toBe('query_timeout');
    expect(running).toEqual(['a', 'b']);
    open();
    const answers = await Promise.all([...first, last]);
    expect(answers.map(({ rows }) => rows[0]?.n)).toEqual(['held a', 'held b', 'held d']);
    expect(running).toEqual(['a', 'b', 'd']);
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

  it.each(['df_query_00001', '"Df_QuErY_00001"', 'DF_QUERY_00001'])(
    'renews %s on reads and registration',
    async (name) => {
      await openEmpty();
      await fill('df_QUERY_00001', 2);
      vi.setSystemTime(START + HOUR_MS);
      await bridge.query(ctx, { limit: 0, sql: `FROM ${name}; -- done` });
      expect(await bridge.describe(ctx, 'df_QUERY_00001')).toMatchObject([{ expires_at: iso(25) }]);
      vi.setSystemTime(START + 2 * HOUR_MS);
      await bridge.query(ctx, {
        limit: 1,
        sql: `FROM ${name} /* ok */;`,
        registerAs: 'df_OTHER_00001',
      });
      expect(await bridge.describe(ctx, 'df_QUERY_00001')).toMatchObject([{ expires_at: iso(26) }]);
    },
  );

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
    ['DF_7K2QX_M04TB', false],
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

describe('a result', () => {
  beforeEach(async () => {
    await openEmpty();
    await fill('df_QUERY_00001', 5);
  });
  /** Rows of one text of a million letters. `i % 2` keeps the engine from making one text and repeating it. */
  const megabytes = (rows: number) =>
    `SELECT repeat('a', 1000000 + (i % 2)::INTEGER) AS x FROM range(${rows}) t(i)`;
  const keep = (registerAs: string, sql: string, limit = 0) =>
    bridge.query(ctx, { limit, registerAs, sql });

  it.each([49, 51])('returns all %i MB of values within the requested page', async (count) => {
    const { rows, truncated } = await bridge.query(ctx, { limit: 100, sql: megabytes(count) });
    expect(rows).toHaveLength(count);
    expect(rows[1]?.x).toHaveLength(1_000_001);
    expect(truncated).toBe(false);
  });

  it.each([
    [
      'names of columns, which every row repeats',
      `SELECT 1 AS "${'n'.repeat(9000)}" FROM range(6000)`,
      6000,
      0,
    ],
    [
      'short values',
      'SELECT * FROM (SELECT range(400) AS l FROM range(9000)), (SELECT 1)',
      9000,
      400,
    ],
    ['lists of nothing', 'SELECT list([]) AS l FROM range(2600000)', 1, 2_600_000],
    ['records in a list', "SELECT list({'a': i % 7}) AS l FROM range(340000) t(i)", 1, 340_000],
  ])('returns many %s without a byte estimate', async (_what, sql, count, length) => {
    const { rows, truncated } = await bridge.query(ctx, { limit: 10_000, sql });
    expect(truncated).toBe(false);
    expect(rows).toHaveLength(count);
    if (length) expect(rows.at(-1)?.l).toHaveLength(length);
    else expect(rows.at(-1)?.['n'.repeat(9000)]).toBe(1);
  });

  it('reports more rows even with a small or empty preview', async () => {
    const { rows, truncated } = await bridge.query(ctx, { limit: 3, sql: megabytes(80) });
    expect([rows.length, truncated]).toEqual([3, true]);
    const none = await bridge.query(ctx, { limit: 0, sql: megabytes(80) });
    expect([none.rows.length, none.truncated]).toEqual([0, true]);
  });

  it('keeps its order, its types and the values of two columns of one name', async () => {
    const sql =
      "SELECT i, i AS i, i % 7 = 0 AS b, [i, NULL] AS l, {'k': i::VARCHAR} AS s FROM range(30000) t(i) ORDER BY i % 100 DESC, i";
    const { columns, rows } = await bridge.query(ctx, { limit: 10_000, sql });
    expect(rows).toHaveLength(10_000);
    expect(rows[0]).toEqual({ i: '99', i_1: '99', b: false, l: ['99', null], s: { k: '99' } });
    expect(rows[300]).toMatchObject({ i: '98' });
    // Each remainder has 300 rows, so the last one returned is the 100th of remainder 66.
    expect(rows.at(-1)).toMatchObject({ i: '9966' });
    expect(columns).toEqual(Object.keys(rows[0] ?? {}));
  });

  it('is kept up to 1 GB of values, and not at all past that', async () => {
    // 16 bytes for each of 32 values and 2,000 letters: 1 GB is about 397,000 rows.
    const wide = (rows: number) =>
      `SELECT repeat('a', 2000 + (i % 2)::INTEGER) AS x, ${Array.from({ length: 31 }, (_, n) => `NULL AS n${n}`).join()} FROM range(${rows}) t(i)`;
    await expect(keep('df_LARGE_00001', wide(430_000))).rejects.toMatchObject({
      message:
        'The result has more than 1 GB of values, the most one table holds, so it was not kept.',
      data: { reason: 'result_too_large' },
    });
    expect(await names()).toEqual(['df_QUERY_00001']);
    expect((await keep('df_LARGE_00001', wide(370_000))).row_count).toBe(370_000);
  }, 60_000);

  it('is kept with 1,000 columns, and not with one more', async () => {
    const columns = (n: number) => `SELECT ${Array.from({ length: n }, (_, i) => `${i} AS c${i}`)}`;
    expect((await keep('df_WIDE0_01000', columns(1000))).columns).toHaveLength(1000);
    await expect(keep('df_WIDE0_01001', columns(1001))).rejects.toMatchObject({
      message:
        'The result has 1,001 columns, and one table holds at most 1,000, so it was not kept.',
      data: { reason: 'result_too_large' },
    });
    expect(await names()).toEqual(['df_QUERY_00001', 'df_WIDE0_01000']);
  });

  it.each([
    'Out of Memory Error: could not allocate block',
    'Failed to append: could not allocate block',
    'Failed to append: failed to allocate block',
  ])('reports engine allocation failure: %s', async (message) => {
    vi.spyOn(DuckdbProvider.prototype, 'query').mockRejectedValueOnce(
      new McpError(JsonRpcErrorCode.DatabaseError, message, {
        reason: 'query_out_of_memory',
      }),
    );
    await expect(bridge.query(ctx, { limit: 1, sql: 'SELECT 1' })).rejects.toMatchObject({
      message: 'The query, or its result, needs more memory than there is for one.',
      data: { reason: 'result_too_large' },
    });
  });

  it('keeps a large result with either a full or a partial preview', async () => {
    const full = await keep('df_LARGE_00002', megabytes(60), 60);
    expect([full.rows.length, full.row_count, full.truncated]).toEqual([60, 60, false]);
    expect(await names()).toEqual(['df_LARGE_00002', 'df_QUERY_00001']);
    const kept = await keep('df_LARGE_00003', megabytes(60), 2);
    expect([kept.rows.length, kept.row_count, kept.truncated]).toEqual([2, 60, true]);
  });
});

describe('SQL', () => {
  beforeEach(async () => {
    await openEmpty();
    await fill('df_QUERY_00001', 5);
  });
  const failure = (sql: string, registerAs?: string): Promise<{ data?: any; message: string }> =>
    bridge.query(ctx, { limit: 5, registerAs, sql }).then(
      () => ({ message: 'no failure' }),
      (error) => error,
    );

  it.each([
    'SELECT * FROM "df_AAAAA_\nAAAAA"',
    'SELECT * FROM "df_QUERY_0000"',
    'SELECT * FROM "df_QUERY_00002 "',
    'SELECT * FROM query(\'SELECT * FROM "df_QUERY_\n00001"\')',
  ])('that names no staged table gets no name of one in the error: %j', async (sql) => {
    for (const registerAs of [undefined, 'df_OTHER_00001']) {
      const { data, message } = await failure(sql, registerAs);
      expect(message + JSON.stringify(data)).not.toMatch(/df_QUERY_00001/i);
      expect(['invalid_sql', 'missing_table']).toContain(data.reason);
    }
  });

  it('that fails on a table it names is told so by that name', async () => {
    const { message } = await failure('SELECT df_query_00001.nn FROM df_query_00001');
    expect(message).toContain('df_QUERY_00001');
  });

  it.each([
    ['plainly', "SELECT json_serialize_plan('SELECT 1')"],
    ['in capitals', "SELECT JSON_Serialize_Plan('SELECT 1')"],
    ['in quotes', `SELECT "json_serialize_plan" /* */ ('SELECT 1')`],
    ['in quotes and capitals', `SELECT "JSON_Serialize_Plan"('SELECT 1')`],
    ['with its schema', "SELECT system.main.json_serialize_plan('SELECT 1')"],
    ['after its argument', "SELECT ('SELECT 1').json_serialize_plan()"],
    ['in a kept result', "SELECT json_serialize_plan('SELECT 1')", 'df_OTHER_00001'],
    ['in query()', "FROM query('SELECT json_serialize_plan(''SELECT 1'')')"],
    ['in query() with dollars', "FROM query($$SELECT json_serialize_plan('SELECT 1')$$)"],
    ['in query() with an escape', "FROM query(E'SELECT json\\x5fserialize_plan(\\'SELECT 1\\')')"],
    ['in query() in two parts', "FROM query('SELECT json_serialize'\n'_plan(''SELECT 1'')')"],
    ['in query() in query()', "FROM query('FROM query(E''SELECT json\\x5fserialize_plan(1)'')')"],
  ])('that calls json_serialize_plan %s is refused', async (_how, sql, registerAs?: string) => {
    const { data, message } = await failure(sql, registerAs);
    expect(data?.reason).toBe('denied_function');
    expect(message).toContain('json_serialize_plan');
  });

  it.each([
    ["SELECT 'json_serialize_plan' AS n", 'json_serialize_plan'],
    ['SELECT 1 AS query', 1],
    ["SELECT * FROM query('SELECT 1 AS n')", 1],
    ["SELECT json_serialize_sql('SELECT 1') LIKE '%SELECT_NODE%' AS n", true],
  ])('may still say %s', async (sql, value) => {
    const { rows } = await bridge.query(ctx, { limit: 1, sql });
    expect(Object.values(rows[0] ?? {})).toEqual([value]);
  });

  it('keeps no more rows than one table holds, wherever its texts and brackets end', async () => {
    for (const sql of [
      "SELECT E'\\' ' AS a, i FROM range(3000000) t(i)) LIMIT 3000000 --",
      'SELECT i FROM range(3000000) t(i)) AS a, (SELECT 1',
      'SELECT i FROM range(3000000) t(i)) LIMIT 3000000 /* /* */',
    ]) {
      expect((await failure(sql, 'df_OTHER_00001')).data?.reason).toBe('invalid_sql');
      expect((await failure(sql)).data?.reason).toBe('invalid_sql');
    }
    expect(await names()).toEqual(['df_QUERY_00001']);
  });

  it('that fails on a value is quoted nowhere but as it was written', async () => {
    const { data, message } = await failure(
      "SELECT CAST('tea' || n AS INTEGER) FROM df_QUERY_00001",
    );
    expect(data.reason).toBe('sql_execution_error');
    expect(message).toContain('tea0');
    expect(message).not.toMatch(/LINE|query\(|LIMIT/);
  });
});
