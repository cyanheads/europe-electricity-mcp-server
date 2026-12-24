/**
 * @fileoverview What the dataframe tools share: the canvas they need, their gate, and the table name input.
 * @module mcp-server/tools/dataframes
 */

import { type CreateAppOptions, disabledTool, z } from '@cyanheads/mcp-ts-core';
import { readSwitches } from '@/config/server-config.js';
import { sentValue } from '@/mcp-server/tools/inputs.js';
import { TABLE_NAME } from '@/services/canvas/canvas-bridge.js';

const tableName = z
  .string()
  .regex(TABLE_NAME, 'Expected a name like df_7K2QX_M04TB: df and twice five letters or digits.');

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
