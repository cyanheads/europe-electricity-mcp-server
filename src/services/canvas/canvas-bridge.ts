/**
 * @fileoverview Staged tables: one shared SQL canvas per tenant, with limits on each table, on the canvas and on each answer.
 *
 * The canvas id gives access to every table on it, so it never leaves this module. Callers know tables by name.
 *
 * @module services/canvas/canvas-bridge
 */

import { setImmediate } from 'node:timers/promises';
import type { Context } from '@cyanheads/mcp-ts-core';
import { z } from '@cyanheads/mcp-ts-core';
import type {
  CanvasInstance,
  ColumnSchema,
  DataCanvas,
  TableInfo,
} from '@cyanheads/mcp-ts-core/canvas';
import { config } from '@cyanheads/mcp-ts-core/config';
import { forbidden, timeout } from '@cyanheads/mcp-ts-core/errors';
import { idGenerator } from '@cyanheads/mcp-ts-core/utils';
import {
  ANSWER_SIZE,
  canonicalName,
  inTerms,
  missingTable,
  NAME_CHARACTERS,
  select,
  TABLE_ROW_BYTES,
  TABLE_SIZE,
  tooLarge,
  withCanonicalNames,
} from '@/services/canvas/select.js';
import { createTurns } from '@/services/canvas/turns.js';
import { parseWindow } from '@/services/time/window.js';

const MAX_TABLE_ROWS = 2_000_000;
const MAX_TABLE_COLUMNS = 1000;
/** What all tables of one canvas may hold together. */
const MAX_ON_CANVAS = { bytes: 3 * TABLE_SIZE.bytes, rows: 6_000_000, tables: 100 };
const TABLE_TTL_MS = 24 * 60 * 60 * 1000;
const QUERY_TIMEOUT_MS = 30_000;
const QUERIES_AT_ONCE = 2;
/** Rows written before other work gets a turn. */
const ROWS_PER_TURN = 5000;

/** `ctx.state` keys under which the call that made each table is kept. */
const RECORD_PREFIX = 'staged/';
const RecordSchema = z.object({
  arguments: z.record(z.string(), z.unknown()),
  created_at: z.string(),
  row_count: z.number(),
  size_bytes: z.number(),
  source_tool: z.string(),
});
type TableRecord = z.infer<typeof RecordSchema>;

/** The rows of a window as one table. */
export interface StageJob {
  /** The call's arguments, shown by `eurogrid_dataframe_describe`. With `from` and `to`, a refusal can say how many days fit. */
  arguments: Record<string, unknown>;
  columns: ColumnSchema[];
  /** Rows `rows` will yield, checked against the limits before any is read. */
  rowCount: number;
  /** Keys are column names; a missing one is NULL. A TIMESTAMP takes epoch milliseconds. */
  rows: Iterable<Record<string, unknown>>;
  /** Name of the tool that stages. */
  tool: string;
}

/** Where the rows went. */
export interface Staged {
  expires_at: string;
  next: string;
  row_count: number;
  table: string;
}

/** One staged table as `eurogrid_dataframe_describe` returns it. */
export interface StagedTable extends Omit<TableRecord, 'size_bytes'> {
  columns: { name: string; type: string }[];
  expires_at: string;
  table: string;
}

/** A query's rows, or the first rows of the table it made. */
export interface QueryAnswer {
  columns: string[];
  /** The new table, when `registerAs` was given. */
  registered?: { dropped: number; expires_at: string; table: string };
  /** Rows of the new table, otherwise of `rows`. */
  row_count: number;
  rows: Record<string, unknown>[];
  /** Whether the result has more rows than `rows`. */
  truncated: boolean;
}

/** The SQL canvas as the tools use it. The data tools stage through `stageWindow()`. */
export interface CanvasBridge {
  /**
   * The staged tables, or the one named. Fails as `missing_table`, and as `listing_unavailable` when no name is given and
   * callers who don't know each other share the canvas.
   */
  describe(ctx: Context, table?: string): Promise<StagedTable[]>;
  /** False when there was no such table. */
  drop(ctx: Context, table: string): Promise<boolean>;
  /**
   * Runs one SELECT, two at a time for each tenant, for at most 30 seconds with the wait. Fails with the reasons of the
   * framework's SQL gate, as `query_timeout`, or as `result_too_large` when the rows to return pass 50 MB or a result to keep
   * is more than a table holds.
   */
  query(
    ctx: Context,
    request: { limit: number; registerAs?: string | undefined; sql: string },
  ): Promise<QueryAnswer>;
  /** Without `staged`, `notice` says why the rows didn't fit and what would. */
  stage(ctx: Context, job: StageJob): Promise<{ notice?: string; staged?: Staged }>;
}

export function createCanvasBridge(canvas: DataCanvas): CanvasBridge {
  /** One table at a time is added, so that tables staged together can't pass the limits of the canvas between them. */
  const toAdd = createTurns(1);
  const toQuery = createTurns(QUERIES_AT_ONCE);

  /** The tenant's canvas, or undefined when nothing is staged. */
  const liveCanvas = (ctx: Context) =>
    canvas.acquireShared(ctx, { create: false, onReplace: () => forgetTables(ctx) });

  /** Runs a query within the time limit, waiting included, and words its errors. `named` is all the text the caller sent. */
  async function timed<T>(
    ctx: Context,
    named: string,
    query: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const limit = AbortSignal.timeout(QUERY_TIMEOUT_MS);
    const signal = AbortSignal.any([ctx.signal, limit]);
    try {
      return await toQuery(ctx, signal, () => query(signal));
    } catch (error) {
      if (limit.aborted && !ctx.signal.aborted) {
        throw timeout(
          `The query was stopped after ${QUERY_TIMEOUT_MS / 1000} seconds.`,
          { reason: 'query_timeout' },
          { cause: error },
        );
      }
      throw inTerms(error, named);
    }
  }

  return {
    async stage(ctx, { arguments: args, columns, rowCount, rows, tool }) {
      if (rowCount > MAX_TABLE_ROWS) return { notice: tooManyRows(rowCount, args) };
      return await toAdd(ctx, ctx.signal, async () => {
        const instance = await canvas.acquireShared(ctx, { onReplace: () => forgetTables(ctx) });
        const table = newTableName();
        await instance.registerTable(table, inBatches(rows), {
          schema: columns,
          signal: ctx.signal,
          ttlMs: TABLE_TTL_MS,
        });
        const { dropped, expires_at, row_count } = await orDrop(instance, table, () =>
          admit(ctx, instance, table, { arguments: args, source_tool: tool }),
        );
        const notice = droppedNotice(dropped);
        return {
          staged: {
            table,
            row_count,
            expires_at,
            next: 'Columns: eurogrid_dataframe_describe. SQL: eurogrid_dataframe_query.',
          },
          ...(notice && { notice }),
        };
      });
    },

    async query(ctx, { limit, registerAs = '', sql: written }) {
      const instance = await liveCanvas(ctx);
      if (!instance) throw missingTable();
      const sql = withCanonicalNames(written);
      const table = canonicalName(registerAs);
      return await timed(ctx, `${sql} ${table}`, async (signal) => {
        /** The first rows of some SQL. For none, one is read all the same, to see whether there are any. */
        const read = async (from: string) => {
          const rowLimit = Math.max(limit, 1);
          return await select(instance, from, {
            preview: limit,
            rowLimit,
            rows: rowLimit + 1,
            signal,
            size: ANSWER_SIZE,
          });
        };
        if (table === '') {
          const { columns, rowCount, rows, truncated } = await read(sql);
          return {
            columns,
            rows,
            row_count: rows.length,
            truncated: truncated === true || rowCount > rows.length,
          };
        }

        const { columns, rowCount } = await select(instance, sql, {
          preview: 0,
          registerAs: table,
          // One more than fits shows that there are too many.
          rows: MAX_TABLE_ROWS + 1,
          signal,
          size: TABLE_SIZE,
          ttlMs: TABLE_TTL_MS,
        });
        return await orDrop(instance, table, async () => {
          if (rowCount > MAX_TABLE_ROWS) {
            throw tooLarge(
              `The result has more than ${count(MAX_TABLE_ROWS)} rows, the most one table holds, so it was not kept.`,
            );
          }
          if (columns.length > MAX_TABLE_COLUMNS) {
            throw tooLarge(
              `The result has ${count(columns.length)} columns, and one table holds at most ${count(MAX_TABLE_COLUMNS)}, so it was not kept.`,
            );
          }
          const { rows } = await read(`FROM ${table}`);
          // The query is done, so what is left isn't held to its time. It keeps its turn, though: until a table is admitted,
          // nothing counts it.
          const { dropped, expires_at } = await toAdd(ctx, ctx.signal, () =>
            admit(ctx, instance, table, {
              arguments: { sql },
              source_tool: 'eurogrid_dataframe_query',
            }),
          );
          return {
            columns,
            rows,
            row_count: rowCount,
            truncated: rowCount > rows.length,
            registered: { table, expires_at, dropped },
          };
        });
      });
    },

    async describe(ctx, name) {
      if (name === undefined && isSharedByStrangers()) {
        throw forbidden(
          'Callers of this server share one canvas, so it does not list its tables.',
          {
            reason: 'listing_unavailable',
          },
        );
      }
      const instance = await liveCanvas(ctx);
      const table = name && canonicalName(name);
      const tables = instance ? await tablesOn(ctx, instance, table) : [];
      if (table && tables.length === 0) throw missingTable(table);
      return tables;
    },

    async drop(ctx, name) {
      const table = canonicalName(name);
      const instance = await liveCanvas(ctx);
      const dropped = (await instance?.drop(table)) ?? false;
      await ctx.state.delete(RECORD_PREFIX + table);
      return dropped;
    },
  };
}

/** Drops a table just made when `task` fails, since the caller will never know of it. */
async function orDrop<T>(
  instance: CanvasInstance,
  table: string,
  task: () => Promise<T>,
): Promise<T> {
  try {
    return await task();
  } catch (error) {
    await instance.drop(table);
    throw error;
  }
}

/**
 * Makes room for a new table and records the call that made it, which is what makes it known. `dropped` is how many others
 * went for it.
 */
async function admit(
  ctx: Context,
  instance: CanvasInstance,
  table: string,
  made: Pick<TableRecord, 'arguments' | 'source_tool'>,
): Promise<{ dropped: number; expires_at: string; row_count: number }> {
  const { signal } = ctx;
  const [info] = await instance.describe({ tableName: table, signal });
  if (!info) throw missingTable(table);
  const { rows } = await instance.query(
    `SELECT coalesce(sum(${TABLE_ROW_BYTES}), 0)::DOUBLE AS bytes FROM ${table}`,
    { signal },
  );
  const record: TableRecord = {
    ...made,
    created_at: new Date().toISOString(),
    row_count: info.rowCount,
    size_bytes: Number(rows[0]?.bytes),
  };
  const dropped = await makeRoom(ctx, instance, record);
  await ctx.state.set(RECORD_PREFIX + table, record);
  return { dropped, expires_at: expiryOf(info, instance), row_count: info.rowCount };
}

/** Drops the tables used longest ago until one more fits on the canvas. Returns how many went. */
async function makeRoom(
  ctx: Context,
  instance: CanvasInstance,
  added: TableRecord,
): Promise<number> {
  const records = new Map(
    [...(await allRecords(ctx))].map(([key, value]) => [key, RecordSchema.parse(value)]),
  );
  let tables = records.size + 1;
  let rows = added.row_count;
  let bytes = added.size_bytes;
  for (const { row_count, size_bytes } of records.values()) {
    rows += row_count;
    bytes += size_bytes;
  }
  const isOver = () =>
    tables > MAX_ON_CANVAS.tables || rows > MAX_ON_CANVAS.rows || bytes > MAX_ON_CANVAS.bytes;
  if (!isOver()) return 0;

  // Every table has the same lifetime and each use renews it, so the first to expire was used longest ago.
  const live = await instance.describe({ signal: ctx.signal });
  const expiry = new Map(live.map(({ expiresAt, name }) => [RECORD_PREFIX + name, expiresAt]));
  const expiresAt = (key: string) => expiry.get(key) ?? '';
  let dropped = 0;
  for (const [key, { row_count, size_bytes }] of [...records].sort(([a], [b]) =>
    expiresAt(a).localeCompare(expiresAt(b)),
  )) {
    if (!isOver()) break;
    // One that has expired only leaves its record behind.
    if (await instance.drop(key.slice(RECORD_PREFIX.length))) dropped++;
    await ctx.state.delete(key);
    tables--;
    rows -= row_count;
    bytes -= size_bytes;
  }
  return dropped;
}

/** The staged tables, or one of them, with the calls that made them. Clears the records of tables that have expired. */
async function tablesOn(
  ctx: Context,
  instance: CanvasInstance,
  tableName?: string,
): Promise<StagedTable[]> {
  // Records first: a table staged in between then has no record here, instead of a record that looks left over.
  const records = tableName
    ? await ctx.state.getMany([RECORD_PREFIX + tableName])
    : await allRecords(ctx);
  const tables = await instance.describe({ signal: ctx.signal, ...(tableName && { tableName }) });
  const live = new Map(tables.map((info) => [RECORD_PREFIX + info.name, info]));
  const expired = [...records.keys()].filter((key) => !live.has(key));
  if (expired.length > 0) await ctx.state.deleteMany(expired);

  return [...live]
    .flatMap(([key, info]) => {
      if (!records.has(key)) return [];
      const { size_bytes: _, ...record } = RecordSchema.parse(records.get(key));
      return {
        table: info.name,
        ...record,
        expires_at: expiryOf(info, instance),
        columns: info.columns.map(({ engineType, name, type }) => ({
          name,
          type: engineType ?? type,
        })),
      };
    })
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

async function allRecords(ctx: Context): Promise<Map<string, unknown>> {
  const records = new Map<string, unknown>();
  let cursor: string | undefined;
  do {
    const page = await ctx.state.list(RECORD_PREFIX, cursor ? { cursor } : {});
    for (const { key, value } of page.items) records.set(key, value);
    cursor = page.cursor;
  } while (cursor);
  return records;
}

/** Forgets the tables of a canvas that is gone. */
async function forgetTables(ctx: Context): Promise<void> {
  const keys = [...(await allRecords(ctx)).keys()];
  if (keys.length > 0) await ctx.state.deleteMany(keys);
}

/** A table goes with its canvas, which has a last day of its own. */
function expiryOf({ expiresAt }: TableInfo, instance: CanvasInstance): string {
  return expiresAt && expiresAt < instance.expiresAt ? expiresAt : instance.expiresAt;
}

/** Over HTTP without a login every caller is the same tenant, and a table's name is what keeps it to those who staged it. */
function isSharedByStrangers(): boolean {
  return config.mcpTransportType === 'http' && config.mcpAuthMode === 'none';
}

/** Why a window wasn't staged. Rows are spread evenly enough over a window to say how much of it fits. */
function tooManyRows(rowCount: number, { from, to }: Record<string, unknown>): string {
  const problem = `No table was made: the window has ${count(rowCount)} rows, and a table holds at most ${count(MAX_TABLE_ROWS)}.`;
  const window =
    typeof from === 'string' && typeof to === 'string'
      ? parseWindow({ from, to }, { zone: 'UTC', maxDays: Infinity, newestEnd: null, now: 0 })
      : null;
  if (!window) return `${problem} Stage fewer areas at a time.`;
  const days = Math.floor((((window.to - window.from) / 86_400) * MAX_TABLE_ROWS) / rowCount);
  return `${problem} Stage about ${days} days at a time, or fewer areas.`;
}

/** Says that tables were dropped to make room, or undefined when none was. */
export function droppedNotice(dropped: number): string | undefined {
  if (dropped === 0) return;
  return `To make room, ${dropped === 1 ? 'the staged table' : `the ${dropped} staged tables`} used longest ago ${dropped === 1 ? 'was' : 'were'} dropped.`;
}

async function* inBatches<T>(rows: Iterable<T>): AsyncGenerator<T> {
  let written = 0;
  for (const row of rows) {
    yield row;
    if (++written % ROWS_PER_TURN === 0) await setImmediate();
  }
}

/** Random enough that nobody finds another caller's table by trying names. */
function newTableName(): string {
  const part = () => idGenerator.generateRandomString(5, NAME_CHARACTERS);
  return `df_${part()}_${part()}`;
}

function count(rows: number): string {
  return rows.toLocaleString('en-US');
}
