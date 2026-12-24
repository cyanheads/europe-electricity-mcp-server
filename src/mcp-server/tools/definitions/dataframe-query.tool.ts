/**
 * @fileoverview eurogrid_dataframe_query: SQL over staged tables.
 * @module mcp-server/tools/definitions/dataframe-query
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { countLimit } from '@/mcp-server/tools/count-limit.js';
import { tableInput, withCanvas } from '@/mcp-server/tools/dataframes.js';
import { notify } from '@/mcp-server/tools/envelope.js';
import { noticeFields, noticeTrailer } from '@/mcp-server/tools/output-schemas.js';
import { formatAnswer } from '@/mcp-server/tools/render.js';
import { canvasOrFail } from '@/mcp-server/tools/staging.js';
import { droppedNotice } from '@/services/canvas/canvas-bridge.js';

const LIMIT = countLimit({ default: 1000, cap: 10_000 });

export const dataframeQuery = withCanvas(
  tool('eurogrid_dataframe_query', {
    title: 'eurogrid_dataframe_query',
    description:
      'Run one read-only SELECT in DuckDB SQL over tables staged by calling a eurogrid data tool with stage set to true. See the columns with eurogrid_dataframe_describe first. Joins, aggregates, window functions and CTEs work; writes, file access and system catalogs are refused.',
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    input: z.object({
      sql: z
        .string()
        .trim()
        .min(1)
        .max(20_000, 'At most 20,000 characters.')
        .describe(
          'The SELECT. start_utc and, in an outage table, end_utc are TIMESTAMPs in UTC; start_local is text with the offset, so left(start_local, 10) is the local date. A value that was not published is NULL. Rows are intervals, except in an outage table, where each is a notice. Join interval tables of the same resolution on start_utc and the key columns both have (area, counterpart or code, and fuel or auction): eurogrid_dataframe_describe lists them.',
        ),
      register_as: tableInput(
        'Keep the result as a new table under this name, of the form df_XXXXX_XXXXX with letters or digits for X.',
      ),
      limit: LIMIT.schema,
    }),
    output: z.object({
      columns: z.array(z.string()).describe('Column names, in order.'),
      rows: z
        .array(z.record(z.string(), z.unknown()).describe('One row, by column name.'))
        .describe('The rows. COUNT and other 64-bit integers come back as strings.'),
      row_count: z
        .number()
        .int()
        .describe('Rows returned, or with register_as all rows of the new table.'),
      truncated: z.boolean().describe('True when the result has more rows than are returned.'),
      registered_as: z.string().optional().describe('The new table.'),
      expires_at: z
        .string()
        .optional()
        .describe('When the new table is dropped; each use renews it.'),
    }),
    enrichment: noticeFields,
    enrichmentTrailer: noticeTrailer,
    errors: [
      {
        reason: 'missing_table',
        code: JsonRpcErrorCode.NotFound,
        thrownBy: 'service',
        when: 'The SQL names a table that is not staged.',
        recovery:
          'Use the name in staged.table or registered_as of the call that made the table; if it expired, repeat that call with stage true or register_as.',
      },
      {
        reason: 'invalid_sql',
        code: JsonRpcErrorCode.ValidationError,
        thrownBy: 'service',
        when: 'The SQL has a syntax error, or names a column or function that does not exist.',
        recovery:
          'Check table and column names with eurogrid_dataframe_describe and correct the SQL.',
      },
      {
        reason: 'sql_execution_error',
        code: JsonRpcErrorCode.ValidationError,
        thrownBy: 'service',
        when: 'The SQL failed on a value, such as a cast of text that is not a number.',
        recovery: 'Use TRY_CAST, or filter out the rows with the value the message names.',
      },
      {
        reason: 'non_select_statement',
        code: JsonRpcErrorCode.ValidationError,
        thrownBy: 'service',
        when: 'The statement is not a SELECT.',
        recovery: 'Send a SELECT. To keep a result as a table, pass register_as.',
      },
      {
        reason: 'multi_statement',
        code: JsonRpcErrorCode.ValidationError,
        thrownBy: 'service',
        when: 'The SQL holds more than one statement.',
        recovery: 'Send one SELECT per call, or combine them with WITH or UNION ALL.',
      },
      {
        reason: 'denied_function',
        code: JsonRpcErrorCode.ValidationError,
        thrownBy: 'service',
        when: 'The SQL calls a function that reads files or settings.',
        recovery: 'Remove the function the message names; only staged tables can be read.',
      },
      {
        reason: 'system_catalog_access',
        code: JsonRpcErrorCode.ValidationError,
        thrownBy: 'service',
        when: 'The SQL reads information_schema or another system catalog.',
        recovery: 'Remove the catalog. eurogrid_dataframe_describe gives tables and columns.',
      },
      {
        reason: 'sql_read_only',
        code: JsonRpcErrorCode.ValidationError,
        thrownBy: 'service',
        when: 'The SQL writes, or names a file as a table.',
        recovery: 'Remove the write or the file name; only staged tables can be read.',
      },
      {
        reason: 'plan_operator_not_allowed',
        code: JsonRpcErrorCode.ValidationError,
        thrownBy: 'service',
        when: 'The SQL uses a construct that is not allowed here.',
        recovery: 'Rewrite the construct the message names with joins, aggregates or CTEs.',
      },
      {
        reason: 'register_as_clash',
        code: JsonRpcErrorCode.ValidationError,
        thrownBy: 'service',
        when: 'A table with the name in register_as exists.',
        recovery: 'Pass another name in register_as, or query the table that has it.',
      },
      {
        reason: 'query_timeout',
        code: JsonRpcErrorCode.Timeout,
        thrownBy: 'service',
        when: 'The query took longer than 30 seconds, including the wait while two others ran.',
        recovery:
          'Filter or aggregate before joining, join on start_utc and every key column the two tables share, then run it again.',
      },
      {
        reason: 'result_too_large',
        code: JsonRpcErrorCode.ValidationError,
        thrownBy: 'service',
        when: 'The rows to return are over 50 MB, the result for register_as is more than one table holds, or the query needs too much memory.',
        recovery:
          'Return fewer rows or columns, aggregate, or shorten lists and texts. With register_as a table takes at most 2,000,000 rows, 1,000 columns and 1 GB, and a smaller limit returns fewer of its rows.',
      },
    ],

    async handler(input, ctx) {
      const { limit, notice: lowered } = LIMIT.apply(input.limit);
      const { registered, ...answer } = await canvasOrFail().query(ctx, {
        sql: input.sql,
        limit,
        registerAs: input.register_as,
      });
      notify(
        ctx,
        lowered,
        answer.truncated ? moreRows(answer.rows.length, registered?.table) : undefined,
        registered && droppedNotice(registered.dropped),
      );
      return {
        ...answer,
        ...(registered && { registered_as: registered.table, expires_at: registered.expires_at }),
      };
    },
    format: (result) =>
      formatAnswer({ ...result, rows: result.rows.map((row) => withEmptyLists(row) as object) }),
  }),
);

/** `formatAnswer()` leaves out a list without entries. In a row of SQL it is a value like any other, so it is written `[]`. */
function withEmptyLists(value: unknown): unknown {
  if (Array.isArray(value)) return value.length > 0 ? value.map(withEmptyLists) : '[]';
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, inner]) => [name, withEmptyLists(inner)]),
  );
}

function moreRows(returned: number, table: string | undefined): string {
  return table
    ? `Only the first ${returned} rows are returned here; ${table} holds them all.`
    : `The result has more rows than the ${returned} returned. Aggregate or filter, or page with ORDER BY, LIMIT and OFFSET in the SQL.`;
}
