/**
 * @fileoverview eurogrid_dataframe_drop: deletes a staged table. Off unless the operator turns it on.
 * @module mcp-server/tools/definitions/dataframe-drop
 */

import { disabledTool, tool, z } from '@cyanheads/mcp-ts-core';
import { readSwitches } from '@/config/server-config.js';
import { requiredTableInput, withCanvas } from '@/mcp-server/tools/dataframes.js';
import { formatAnswer } from '@/mcp-server/tools/render.js';
import { canvasOrFail } from '@/mcp-server/tools/staging.js';

const definition = tool('eurogrid_dataframe_drop', {
  title: 'eurogrid_dataframe_drop',
  description: 'Delete a staged table before it expires.',
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },
  input: z.object({
    table: requiredTableInput('The table name from a staged field.'),
  }),
  output: z.object({
    table: z.string().describe('The table name as given.'),
    dropped: z.boolean().describe('True when it was deleted, false when there was none.'),
  }),

  async handler({ table }, ctx) {
    return { table, dropped: await canvasOrFail().drop(ctx, table) };
  },
  format: (result) => formatAnswer(result),
});

export const dataframeDrop = readSwitches().dataframeDrop
  ? withCanvas(definition)
  : disabledTool(definition, {
      reason: 'Dropping staged tables is turned off in this deployment.',
      hint: 'EUROGRID_DATAFRAME_DROP_ENABLED=true',
    });
