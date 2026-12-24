/**
 * @fileoverview Staged tables: one shared SQL canvas per tenant, with limits on rows per table and per canvas.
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
import {
  forbidden,
  McpError,
  notFound,
  timeout,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import { idGenerator } from '@cyanheads/mcp-ts-core/utils';
import { parseWindow } from '@/services/time/window.js';

const MAX_TABLE_ROWS = 2_000_000;
const MAX_CANVAS_ROWS = 6_000_000;
const TABLE_TTL_MS = 24 * 60 * 60 * 1000;
const QUERY_TIMEOUT_MS = 30_000;
/** Rows written before other work gets a turn. */
const ROWS_PER_TURN = 5000;

const NAME_CHARACTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
/** What a staged table can be called: `df_7K2QX_M04TB`. Read in any case. */
export const TABLE_NAME = /^df_[A-Za-z0-9]{5}_[A-Za-z0-9]{5}$/;
const TABLE_NAMES_IN_SQL = /\bdf_[a-z0-9]{5}_[a-z0-9]{5}\b/gi;

/** SQL in parts: quoted text and names, comments, and single characters. */
const SQL_PARTS =
  /'(?:[^']|'')*(?:'|$)|"[^"]*(?:"|$)|\$(\w*)\$(?:.*?\$\1\$|.*$)|--[^\n]*|\/\*(?:.*?\*\/|.*$)|./gs;

/** `ctx.state` keys under which the call that made each table is kept. */
const RECORD_PREFIX = 'staged/';
const RecordSchema = z.object({
  arguments: z.record(z.string(), z.unknown()),
  created_at: z.string(),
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
export interface StagedTable extends TableRecord {
  columns: { name: string; type: string }[];
  expires_at: string;
  row_count: number;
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
   * Runs one SELECT for at most 30 seconds. Fails with the reasons of the framework's SQL gate, as `query_timeout`, or as
   * `result_too_large` when a result to keep has more rows than a table holds.
   */
  query(
    ctx: Context,
    request: { limit: number; registerAs?: string | undefined; sql: string },
  ): Promise<QueryAnswer>;
  /** Without `staged`, `notice` says why the rows didn't fit and what would. */
  stage(ctx: Context, job: StageJob): Promise<{ notice?: string; staged?: Staged }>;
}

export function createCanvasBridge(canvas: DataCanvas): CanvasBridge {
  const inTurn = createTurns();

  /** The tenant's canvas, or undefined when nothing is staged. */
  const liveCanvas = (ctx: Context) =>
    canvas.acquireShared(ctx, { create: false, onReplace: () => forgetTables(ctx) });

  /** Records the call that made a table, which is what makes it known. Returns when it expires. */
  async function record(ctx: Context, instance: CanvasInstance, table: string, made: TableRecord) {
    await ctx.state.set(RECORD_PREFIX + table, made);
    const [info] = await instance.describe({ tableName: table, signal: ctx.signal });
    if (!info) throw missingTable(table);
    return expiryOf(info, instance);
  }

  return {
    async stage(ctx, { arguments: args, columns, rowCount, rows, tool }) {
      if (rowCount > MAX_TABLE_ROWS) return { notice: tooManyRows(rowCount, args) };
      return await inTurn(ctx, async () => {
        const instance = await canvas.acquireShared(ctx, { onReplace: () => forgetTables(ctx) });
        const dropped = await makeRoom(ctx, instance, rowCount);
        const table = newTableName();
        const { rowCount: written } = await instance.registerTable(table, inBatches(rows), {
          schema: columns,
          signal: ctx.signal,
          ttlMs: TABLE_TTL_MS,
        });
        const expires_at = await record(ctx, instance, table, {
          arguments: args,
          created_at: new Date().toISOString(),
          source_tool: tool,
        });
        const notice = droppedNotice(dropped);
        return {
          staged: {
            table,
            row_count: written,
            expires_at,
            next: 'Columns: eurogrid_dataframe_describe. SQL: eurogrid_dataframe_query.',
          },
          ...(notice && { notice }),
        };
      });
    },

    async query(ctx, { limit, registerAs, sql: written }) {
      const instance = await liveCanvas(ctx);
      if (!instance) throw missingTable();
      // The canvas renews the tables it finds in the SQL by their exact names.
      const sql = written.replace(TABLE_NAMES_IN_SQL, canonicalName);
      const options = {
        denySystemCatalogs: true,
        preview: limit,
        // At least one row, to see whether there are any when the caller asked for none.
        rowLimit: Math.max(limit, 1),
      };
      if (registerAs === undefined) {
        const { columns, rowCount, rows, truncated } = await run(ctx, (signal) =>
          instance.query(sql, { ...options, signal }),
        );
        // Of two columns with one name, the second is called something else in the rows.
        const isAmbiguous = new Set(columns).size < columns.length;
        return {
          columns: isAmbiguous && rows[0] ? Object.keys(rows[0]) : columns,
          rows,
          row_count: rows.length,
          truncated: truncated === true || rowCount > rows.length,
        };
      }

      const table = canonicalName(registerAs);
      // One row more than fits shows that a result is too large. The SQL keeps its line numbers, for the errors.
      const bounded = `SELECT * FROM (${withoutEnd(sql)}) LIMIT ${MAX_TABLE_ROWS + 1}`;
      const { columns, rowCount, rows } = await run(ctx, (signal) =>
        instance.query(bounded, { ...options, registerAs: table, signal, ttlMs: TABLE_TTL_MS }),
      );
      if (rowCount > MAX_TABLE_ROWS) {
        await instance.drop(table);
        throw validationError(
          `The result has more than ${count(MAX_TABLE_ROWS)} rows, the most one table holds, so it was not kept.`,
          { reason: 'result_too_large' },
        );
      }
      return await inTurn(ctx, async () => {
        const dropped = await makeRoom(ctx, instance, 0, table);
        const expires_at = await record(ctx, instance, table, {
          arguments: { sql },
          created_at: new Date().toISOString(),
          source_tool: 'eurogrid_dataframe_query',
        });
        return {
          columns,
          rows,
          row_count: rowCount,
          truncated: rowCount > rows.length,
          registered: { table, expires_at, dropped },
        };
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

/** Runs one task at a time for each tenant, so that tables staged together can't pass the canvas limit between them. */
function createTurns(): <T>(ctx: Context, task: () => Promise<T>) => Promise<T> {
  const last = new Map<string, Promise<unknown>>();
  return async (ctx, task) => {
    const tenant = ctx.tenantId ?? '';
    const before = last.get(tenant);
    const mine = (async () => {
      await before?.catch(() => {});
      ctx.signal.throwIfAborted();
      return task();
    })();
    last.set(tenant, mine);
    try {
      return await mine;
    } finally {
      if (last.get(tenant) === mine) last.delete(tenant);
    }
  };
}

/** Drops the tables used longest ago until `rows` more fit, but never `except`. Returns how many went. */
async function makeRoom(
  ctx: Context,
  instance: CanvasInstance,
  rows: number,
  except?: string,
): Promise<number> {
  const tables = await instance.describe({ signal: ctx.signal });
  let total = tables.reduce((sum, { rowCount }) => sum + rowCount, rows);
  // Every table has the same lifetime and each use renews it, so the first to expire was used longest ago.
  const oldestFirst = tables
    .filter(({ name }) => name !== except)
    .sort((a, b) => (a.expiresAt ?? '').localeCompare(b.expiresAt ?? ''));
  let dropped = 0;
  for (const { name, rowCount } of oldestFirst) {
    if (total <= MAX_CANVAS_ROWS) break;
    await instance.drop(name);
    await ctx.state.delete(RECORD_PREFIX + name);
    total -= rowCount;
    dropped++;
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
      return {
        table: info.name,
        ...RecordSchema.parse(records.get(key)),
        expires_at: expiryOf(info, instance),
        row_count: info.rowCount,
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

/** Runs a query within the time limit, and puts its errors in terms of the tools. */
async function run<T>(ctx: Context, query: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const limit = AbortSignal.timeout(QUERY_TIMEOUT_MS);
  try {
    return await query(AbortSignal.any([ctx.signal, limit]));
  } catch (error) {
    if (limit.aborted && !ctx.signal.aborted) {
      throw timeout(
        `The query was stopped after ${QUERY_TIMEOUT_MS / 1000} seconds.`,
        { reason: 'query_timeout' },
        { cause: error },
      );
    }
    if (!(error instanceof McpError)) throw error;
    // The framework's own wording for these two sends the caller to tools that can be off or refuse.
    const table = String(error.data?.tableName);
    if (error.data?.reason === 'missing_table') throw missingTable(table, error);
    if (error.data?.reason === 'register_as_clash') {
      throw validationError(
        `A table named ${table} is already staged.`,
        { reason: 'register_as_clash', tableName: table },
        { cause: error, literals: [table] },
      );
    }
    throw error;
  }
}

function missingTable(table?: string, cause?: unknown): McpError {
  return notFound(
    table ? `No table ${table} is staged.` : 'No table is staged.',
    { reason: 'missing_table', ...(table && { tableName: table }) },
    { cause, ...(table && { literals: [table] }) },
  );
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

/** SQL up to its last part that is more than a semicolon, a space or a comment. */
function withoutEnd(sql: string): string {
  let end = 0;
  for (const { 0: part, index } of sql.matchAll(SQL_PARTS)) {
    if (!/^(?:;|\s|--|\/\*)/.test(part)) end = index + part.length;
  }
  return sql.slice(0, end);
}

/** The spelling a table is kept under. SQL ignores case, but the canvas looks names up as they are written. */
function canonicalName(name: string): string {
  return TABLE_NAME.test(name) ? `df${name.slice(2).toUpperCase()}` : name;
}

function count(rows: number): string {
  return rows.toLocaleString('en-US');
}
