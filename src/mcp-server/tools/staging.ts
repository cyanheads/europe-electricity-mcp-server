/**
 * @fileoverview Puts the rows of a window in a table for SQL, from the same sources that page them.
 * @module mcp-server/tools/staging
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import type { ColumnSchema, ColumnType } from '@cyanheads/mcp-ts-core/canvas';
import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import type { Envelope } from '@/mcp-server/tools/output-schemas.js';
import { countRows, type RowSource } from '@/mcp-server/tools/page.js';
import { getServices } from '@/services/app-services.js';
import type { CanvasBridge, Staged } from '@/services/canvas/canvas-bridge.js';

/** Every staged table starts with its rows' `start`, as an instant and as local time with its offset. */
const START_COLUMNS: ColumnSchema[] = [
  { name: 'start_utc', type: 'TIMESTAMP' },
  { name: 'start_local', type: 'VARCHAR' },
];
/** Follows them where the sources have an `end`. */
const END_COLUMN: ColumnSchema = { name: 'end_utc', type: 'TIMESTAMP' };

/** The columns a row can fill besides `start`: its fields, with `end` as `end_local`, and those of a nested object as `parent_child`. */
export type StagedColumn<R> = {
  [K in keyof R & string]: K extends 'start'
    ? never
    : K extends 'end'
      ? 'end_local'
      : NonNullable<R[K]> extends readonly unknown[]
        ? K
        : NonNullable<R[K]> extends object
          ? `${K}_${keyof NonNullable<R[K]> & string}`
          : K;
}[keyof R & string];

/** What to stage: the tool's row sources at published resolution, and the type of each column to keep. */
export interface StageRequest<R> {
  /** Row fields that aren't listed don't reach the table. Counts are INTEGER, lists are VARCHAR and hold JSON. */
  columns: Partial<Record<StagedColumn<R>, ColumnType>>;
  envelope: Envelope & { window: { from: string; to: string } };
  /** The call's arguments. */
  input: Record<string, unknown> & { stage: boolean };
  sources: readonly RowSource<R>[];
  tool: string;
}

/**
 * Fails as `staging_unavailable` when `stage` is set and the operator turned the canvas off. Call it first in the handler,
 * so that the caller doesn't wait for files only to learn that.
 */
export function checkStaging(stage: boolean): void {
  if (stage) canvasOrFail();
}

/**
 * Stages the rows when the call asked for it. Without `staged`, `notice` says why there is no table. Spread `staged` into
 * the output and give `notice` to `notify()`.
 */
export async function stageWindow<R extends { start: string }>(
  ctx: Context,
  { columns, envelope, input, sources, tool }: StageRequest<R>,
): Promise<{ notice?: string; staged?: Staged }> {
  if (!input.stage) return {};
  const canvas = canvasOrFail();
  if (envelope.outcome === 'loading') {
    return {
      notice: 'No table was made, because it would be incomplete until every file is loaded.',
    };
  }
  const rowCount = await countRows(sources, ctx.signal);
  if (rowCount === 0) return { notice: 'No table was made, because there are no rows.' };

  // Those that shape the page, coverage or totals list say nothing about the table, which always holds the published intervals.
  const {
    candidates_limit: _c,
    gaps_limit: _g,
    limit: _l,
    offset: _o,
    resolution: _r,
    stage: _s,
    units_limit: _u,
    ...asked
  } = input;
  const schema = Object.entries<ColumnType | undefined>(columns).flatMap(([name, type]) =>
    type ? { name, type } : [],
  );
  return await canvas.stage(ctx, {
    tool,
    arguments: { ...asked, ...envelope.window },
    columns: [
      ...START_COLUMNS,
      ...(sources.some(({ end }) => end !== undefined) ? [END_COLUMN] : []),
      ...schema,
    ],
    rowCount,
    rows: tableRows(
      sources,
      schema.map(({ name }) => name),
    ),
  });
}

/** The canvas, or `staging_unavailable`. The dataframe tools aren't offered without one, so there it never fails. */
export function canvasOrFail(): CanvasBridge {
  const { canvas } = getServices();
  if (canvas) return canvas;
  throw serviceUnavailable('Staging is turned off on this server.', {
    reason: 'staging_unavailable',
    retryable: false,
  });
}

function* tableRows<R extends { start: string }>(
  sources: readonly RowSource<R>[],
  names: readonly string[],
): Generator<Record<string, unknown>> {
  for (const source of sources) {
    for (const [i, start] of source.start.entries()) {
      if (!source.has(i)) continue;
      const { start: local, ...fields } = source.row(i);
      const cells = new Map(Object.entries(fields).flatMap(flatten));
      const row: Record<string, unknown> = { start_utc: start * 1000, start_local: local };
      const end = source.end?.[i];
      if (end !== undefined) row[END_COLUMN.name] = end * 1000;
      for (const name of names) row[name] = cells.get(name);
      yield row;
    }
  }
}

/** One field as cells: a list as JSON text, an object as one cell per field. `end` alone is a word of SQL. */
function flatten([name, value]: [string, unknown]): [string, unknown][] {
  if (name === 'end') return [['end_local', value]];
  if (Array.isArray(value)) return [[name, JSON.stringify(value)]];
  if (typeof value !== 'object' || value === null) return [[name, value]];
  return Object.entries(value).map(([key, inner]) => [`${name}_${key}`, inner]);
}
