/**
 * @fileoverview eurogrid_dataframe_describe: which tables are staged, and their columns.
 * @module mcp-server/tools/definitions/dataframe-describe
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { tableInput, withCanvas } from '@/mcp-server/tools/dataframes.js';
import { notify } from '@/mcp-server/tools/envelope.js';
import { noticeFields, noticeTrailer } from '@/mcp-server/tools/output-schemas.js';
import { formatAnswer } from '@/mcp-server/tools/render.js';
import { canvasOrFail } from '@/mcp-server/tools/staging.js';

export const dataframeDescribe = withCanvas(
  tool('eurogrid_dataframe_describe', {
    title: 'eurogrid_dataframe_describe',
    description:
      'List staged tables with their columns, types, row count, the call that staged them and when they expire. Pass a table name to see one.',
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    input: z.object({
      table: tableInput('A table name from a staged field. Default: every table you staged.'),
    }),
    output: z.object({
      tables: z
        .array(
          z
            .object({
              table: z.string().describe('Table name for SQL.'),
              source_tool: z.string().describe('Tool that made it.'),
              arguments: z
                .record(z.string(), z.unknown())
                .describe(
                  'Arguments of that call, to repeat it if the table expires. A table always holds the published intervals.',
                ),
              created_at: z.string().describe('When it was made.'),
              expires_at: z.string().describe('When it is dropped; each query over it renews it.'),
              row_count: z.number().int().describe('Rows.'),
              columns: z
                .array(
                  z
                    .object({
                      name: z.string().describe('Column name.'),
                      type: z.string().describe('DuckDB type.'),
                    })
                    .describe('One column.'),
                )
                .describe('Columns, in order.'),
            })
            .describe('One table.'),
        )
        .describe('The tables, the newest first.'),
    }),
    enrichment: noticeFields,
    enrichmentTrailer: noticeTrailer,
    errors: [
      {
        reason: 'missing_table',
        code: JsonRpcErrorCode.NotFound,
        thrownBy: 'service',
        when: 'No table with that name is staged.',
        recovery:
          'Use the name in staged.table or registered_as of the call that made the table; if it expired, repeat that call with stage true or register_as.',
      },
      {
        reason: 'listing_unavailable',
        code: JsonRpcErrorCode.Forbidden,
        thrownBy: 'service',
        when: 'No name was given, and all callers of this server share one canvas.',
        recovery: 'Pass the table name that the staging call returned in its staged field.',
      },
    ],

    async handler({ table }, ctx) {
      const tables = await canvasOrFail().describe(ctx, table);
      if (tables.length === 0) {
        notify(ctx, 'No table is staged. Call a eurogrid data tool with stage set to true.');
      }
      return { tables };
    },
    format: (result) => formatAnswer(result, { records: ['tables'] }),
  }),
);
