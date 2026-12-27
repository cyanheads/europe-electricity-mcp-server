/**
 * @fileoverview Pages a SELECT or limits the size of a stored table in DuckDB. Reports errors in terms of the caller's SQL.
 * @module services/canvas/select
 */

import {
  type CanvasInstance,
  DUCKDB_ERROR_REASONS,
  type QueryOptions,
  type QueryResult,
} from '@cyanheads/mcp-ts-core/canvas';
import { McpError, notFound, validationError } from '@cyanheads/mcp-ts-core/errors';
import { idGenerator } from '@cyanheads/mcp-ts-core/utils';

/** A table input starts with `df_`. Inside SQL the prefix too can have either case. */
export const TABLE_NAME = /^df_[A-Za-z0-9]{5}_[A-Za-z0-9]{5}$/;
const TABLE_NAMES_IN_TEXT = /\bdf_[a-z0-9]{5}_[a-z0-9]{5}\b/gi;

/** Capitals and digits, for names made at random. */
export const NAME_CHARACTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

/** SQL for the size of a table's row, including the 16 bytes for each place in the engine. */
export const TABLE_ROW_BYTES =
  'strlen(row(*COLUMNS(*))::VARCHAR) + 16 * len(struct_keys(struct_pack(*COLUMNS(*))))';

/** The size limit applies only to stored tables. */
export const TABLE_BYTES = 1e9;
const OVER_SIZE = 'eurogrid: over size';

type Selection = { limit: number; signal: AbortSignal } & (
  | { registerAs: string; ttlMs: number }
  | { registerAs?: never }
);

/** DuckDB runs the caller's SQL once. The canvas gates the wrapper and every nested query() literal. */
export async function select(
  instance: CanvasInstance,
  sql: string,
  options: Selection,
): Promise<QueryResult> {
  const { limit, signal } = options;
  const guarded = { denySystemCatalogs: true, signal };
  // CanvasRegistry matches exact names in the SQL text. Supply those spellings outside the caller's statement.
  const names = new Set(tableNamesIn(sql));
  const renew = names.size ? `\n-- ${[...names].join(' ')}` : '';
  const source = `FROM query('${sql.replaceAll("'", "''")}') LIMIT ${limit + 1}`;
  try {
    if (options.registerAs) {
      return await instance.query(`${forStorage(source)}${renew}`, {
        ...guarded,
        registerAs: options.registerAs,
        ttlMs: options.ttlMs,
        preview: 0,
      });
    }
    // The provider converts the lookahead row before discarding it. Only its existence matters, even at limit 0.
    const page = `SELECT CASE WHEN row_number() OVER () <= ${limit} THEN COLUMNS(*) END AS "\\0" FROM (${source})`;
    return await instance.query(`${page}${renew}`, {
      ...guarded,
      preview: limit,
      rowLimit: Math.max(1, limit),
    });
  } catch (error) {
    if (
      signal.aborted ||
      !(error instanceof McpError) ||
      error.data?.reason === DUCKDB_ERROR_REASONS.queryOutOfMemory
    )
      throw error;
    if (options.registerAs && error.message.includes(OVER_SIZE)) {
      throw tooLarge(
        'The result has more than 1 GB of values, the most one table holds, so it was not kept.',
      );
    }
    throw (await refusalOf(instance, sql, guarded)) ?? error;
  }
}

/** Stop storing rows as soon as their cumulative size exceeds the table limit. */
function forStorage(source: string): string {
  const total = `bytes_${idGenerator.generateRandomString(10, NAME_CHARACTERS)}`;
  return `SELECT * EXCLUDE (${total}) FROM (SELECT *, sum(${TABLE_ROW_BYTES}) OVER (ROWS UNBOUNDED PRECEDING) AS ${total} FROM (${source})) WHERE CASE WHEN ${total} > ${TABLE_BYTES} THEN error('${OVER_SIZE}') ELSE true END`;
}

/**
 * What the canvas has against the SQL as it was written, with its own lines and the reason that fits. None of it runs: the
 * canvas reads the SQL first and then the name to keep the result under, and this can't be one.
 */
async function refusalOf(
  instance: CanvasInstance,
  sql: string,
  options: QueryOptions,
): Promise<unknown> {
  try {
    await instance.query(sql, { ...options, registerAs: '-' });
  } catch (error) {
    if (!(error instanceof McpError) || error.data?.reason !== 'identifier_shape') return error;
  }
  return;
}

/**
 * An error of the canvas in terms of the tools. `named` is the text that the caller sent: an error names no table that isn't in
 * it, since the name of a table is what gives access to it.
 */
export function inTerms(error: unknown, named: string): unknown {
  if (!(error instanceof McpError)) return error;
  const reason = error.data?.reason;
  // The framework's own wording for these two sends the caller to tools that can be off or refuse.
  const table = String(error.data?.tableName);
  if (reason === 'missing_table') return missingTable(table, error);
  if (reason === 'register_as_clash') {
    return validationError(
      `A table named ${table} is already staged.`,
      { reason, tableName: table },
      { cause: error, literals: [table] },
    );
  }
  if (reason === DUCKDB_ERROR_REASONS.queryOutOfMemory) {
    return tooLarge('The query, or its result, needs more memory than there is for one.');
  }
  const own = new Set(tableNamesIn(named));
  if (tableNamesIn(error.message).some((name) => !own.has(name))) {
    const message =
      reason === 'invalid_sql'
        ? 'The SQL has a syntax error, or names a table, column or function that does not exist.'
        : 'The query failed.';
    return new McpError(error.code, message, reason === undefined ? undefined : { reason });
  }
  // The lines that an error of a running query quotes are not those the caller wrote.
  const [message = ''] = error.message.split('\n\nLINE ');
  return reason === 'sql_execution_error'
    ? new McpError(error.code, message, error.data, { cause: error })
    : error;
}

export function missingTable(table?: string, cause?: unknown): McpError {
  return notFound(
    table ? `No table ${table} is staged.` : 'No table is staged.',
    { reason: 'missing_table', ...(table && { tableName: table }) },
    { cause, ...(table && { literals: [table] }) },
  );
}

export function tooLarge(message: string): McpError {
  return validationError(message, { reason: 'result_too_large' });
}

/** The spelling a table is kept under. SQL ignores case, but the canvas looks names up as they are written. */
export function canonicalName(name: string): string {
  return TABLE_NAME.test(name.toLowerCase()) ? `df${name.slice(2).toUpperCase()}` : name;
}

function tableNamesIn(text: string): string[] {
  return (text.match(TABLE_NAMES_IN_TEXT) ?? []).map(canonicalName);
}
