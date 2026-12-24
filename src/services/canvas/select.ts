/**
 * @fileoverview Runs a caller's SELECT on the canvas, up to a size measured in the engine, and words what goes wrong in terms
 * of the tools and of the tables that the SQL names.
 * @module services/canvas/select
 */

import type { CanvasInstance, QueryOptions, QueryResult } from '@cyanheads/mcp-ts-core/canvas';
import { McpError, notFound, validationError } from '@cyanheads/mcp-ts-core/errors';
import { idGenerator } from '@cyanheads/mcp-ts-core/utils';

/** What a table on the canvas can be called: `df_7K2QX_M04TB`. Read in any case. */
export const TABLE_NAME = /^df_[A-Za-z0-9]{5}_[A-Za-z0-9]{5}$/;
const TABLE_NAMES_IN_TEXT = /\bdf_[a-z0-9]{5}_[a-z0-9]{5}\b/gi;

/** Capitals and digits, for names made at random. */
export const NAME_CHARACTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

/** The most that a SELECT may give, and what is said past it. */
export interface Size {
  bytes: number;
  message: string;
  /** SQL for the size of one row. */
  rowBytes: string;
}

/** A row as `{'area': NO2, 'price': 57.15}`. JSON repeats the names in each row, too. */
const NAMED_ROW = 'struct_pack(*COLUMNS(*))::VARCHAR';

const countIn = (row: string, sign: string) =>
  `(strlen(${row}) - strlen(replace(${row}, '${sign}', '')))`;

/**
 * Rows for the caller. A value counts as its text, with the name of its column, and 16 bytes, and a record as 128 more, for
 * the object it becomes. Commas and braces tell how many there are, so that what is in lists counts as well.
 */
export const ANSWER_SIZE: Size = {
  bytes: 50e6,
  message: 'The answer has more than 50 MB of values, so none of it is returned.',
  rowBytes: `strlen(${NAMED_ROW}) + 16 * (1 + ${countIn(NAMED_ROW, ',')}) + 128 * ${countIn(NAMED_ROW, '{')}`,
};

/** SQL for the size of a table's row. A value counts as its text and the 16 bytes that its place takes in the engine. */
export const TABLE_ROW_BYTES =
  'strlen(row(*COLUMNS(*))::VARCHAR) + 16 * len(struct_keys(struct_pack(*COLUMNS(*))))';

/** Rows that become a table. */
export const TABLE_SIZE: Size = {
  bytes: 1e9,
  message: 'The result has more than 1 GB of values, the most one table holds, so it was not kept.',
  rowBytes: TABLE_ROW_BYTES,
};

/** What the engine says of a result past its size. */
const OVER_SIZE = 'eurogrid: over size';

/** How the calls to the canvas go. The canvas renews the tables it finds in the SQL by their exact names. */
export type SelectOptions = Omit<QueryOptions, 'denySystemCatalogs' | 'signal'> & {
  signal: AbortSignal;
};

/**
 * Runs one SELECT for its first `rows` rows, once. It fails as `result_too_large` as soon as those pass `size`, so that no more
 * than that is ever read into this process or kept. Other failures are worded for the SQL as it was written.
 */
export async function select(
  instance: CanvasInstance,
  sql: string,
  { rows, size, ...options }: SelectOptions & { rows: number; size: Size },
): Promise<QueryResult> {
  const guarded = { ...options, denySystemCatalogs: true };
  await refusePlans(instance, sql, options.signal);
  try {
    return await instance.query(upTo(sql, rows, size), guarded);
  } catch (error) {
    if (options.signal.aborted || !(error instanceof McpError)) throw error;
    if (error.message.includes(OVER_SIZE)) throw tooLarge(size.message);
    throw (await refusalOf(instance, sql, guarded)) ?? error;
  }
}

/**
 * The SQL with a running total of its rows' sizes. The total needs one row after the other, which also keeps their order. As the
 * text of `query()`, the caller's SQL needs no reading here for its quotes, comments and brackets.
 */
function upTo(sql: string, rows: number, { bytes, rowBytes }: Size): string {
  // No column of the result can have this name.
  const total = `bytes_${idGenerator.generateRandomString(10, NAME_CHARACTERS)}`;
  return `SELECT * EXCLUDE (${total}) FROM (SELECT *, sum(${rowBytes}) OVER (ROWS UNBOUNDED PRECEDING) AS ${total} FROM (FROM query(${quoted(sql)}) LIMIT ${rows})) WHERE CASE WHEN ${total} > ${bytes} THEN error('${OVER_SIZE}') ELSE true END`;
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

/** What `json_serialize_plan` can be called through: its name, or the text of `query()`, which can spell it with escapes. */
const MAY_CALL_PLAN = /json_serialize_plan|\bquery\b/i;

/** Refuses `json_serialize_plan`, going by the engine's own parse of the SQL and of the texts in it. */
async function refusePlans(
  instance: CanvasInstance,
  sql: string,
  signal: AbortSignal,
): Promise<void> {
  if (!MAY_CALL_PLAN.test(sql)) return;
  const { rows } = await instance.query(`SELECT json_serialize_sql(${quoted(sql)}) AS tree`, {
    signal,
  });
  const texts: string[] = [];
  JSON.parse(String(rows[0]?.tree), (key, value: unknown) => {
    if (typeof value !== 'string') return value;
    if (key === 'function_name' && value === 'json_serialize_plan') {
      throw validationError('The SQL calls json_serialize_plan, which is not available.', {
        reason: 'denied_function',
      });
    }
    if (key === 'text' && MAY_CALL_PLAN.test(value)) texts.push(value);
    return value;
  });
  for (const text of texts) await refusePlans(instance, text, signal);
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
  if (error.message.startsWith('Out of Memory Error')) {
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
  return TABLE_NAME.test(name) ? `df${name.slice(2).toUpperCase()}` : name;
}

/** SQL with its tables in the spelling they are kept under. */
export function withCanonicalNames(sql: string): string {
  return sql.replace(TABLE_NAMES_IN_TEXT, canonicalName);
}

function tableNamesIn(text: string): string[] {
  return (text.match(TABLE_NAMES_IN_TEXT) ?? []).map(canonicalName);
}

const quoted = (text: string): string => `'${text.replaceAll("'", "''")}'`;
