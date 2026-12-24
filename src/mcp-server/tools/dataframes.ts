/**
 * @fileoverview What the dataframe tools share: the canvas they need, their gate, the table name input and the error for a
 * table that isn't there.
 * @module mcp-server/tools/dataframes
 */

import { type CreateAppOptions, disabledTool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { readSwitches } from '@/config/server-config.js';
import { sentValue } from '@/mcp-server/tools/inputs.js';
import { TABLE_NAME } from '@/services/canvas/select.js';

const tableName = z
  .string()
  .regex(TABLE_NAME, 'Expected a name like df_7K2QX_M04TB: df and twice five letters or digits.');

/** The `missing_table` declaration of a tool; `when` says how that tool is asked for the table. */
export function missingTableError<const W extends string>(when: W) {
  return {
    reason: 'missing_table',
    code: JsonRpcErrorCode.NotFound,
    thrownBy: 'service',
    when,
    recovery:
      'Use the name in staged.table or registered_as of the call that made the table; if it expired, repeat that call with stage true or register_as.',
  } as const;
}

/** A table name that has to be there. */
export function requiredTableInput(description: string) {
  return z.preprocess((value) => sentValue(value), tableName).describe(description);
}

/** A table name, or undefined when it is left out or blank. */
export function tableInput(description: string) {
  return z.preprocess((value) => sentValue(value), tableName.optional()).describe(description);
}

type Definition = NonNullable<CreateAppOptions['tools']>[number];

/** A data tool as it is while the operator has the canvas on, otherwise without `stage`: nothing could read the table. */
export function stagingWithCanvas(definition: Definition): Definition {
  const { input } = definition;
  if (readSwitches().canvas || !(input instanceof z.ZodObject) || !('stage' in input.shape)) {
    return definition;
  }
  return {
    ...definition,
    input: input.omit({ stage: true }),
    output: definition.output.omit({ staged: true }),
  };
}

/** The tool as it is while the operator has the canvas on, otherwise listed for the operator but not callable. */
export function withCanvas<T extends Parameters<typeof disabledTool>[0]>(definition: T): T {
  if (readSwitches().canvas) return definition;
  return disabledTool(definition, {
    reason: 'The SQL canvas is turned off in this deployment.',
    hint: 'CANVAS_PROVIDER_TYPE=duckdb',
  });
}
