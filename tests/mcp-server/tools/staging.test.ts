/**
 * @fileoverview How a tool's rows become a table: its columns, their values, and when no table is made.
 * @module tests/mcp-server/tools/staging.test
 */

import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it, vi } from 'vitest';
import type { Envelope } from '@/mcp-server/tools/output-schemas.js';
import type { RowSource } from '@/mcp-server/tools/page.js';
import { canvasOrFail, checkStaging, stageWindow } from '@/mcp-server/tools/staging.js';
import type { Outcome } from '@/services/types.js';
import { useTools } from '../../helpers/use-tools.js';
import { sec } from '../../services/series/series-of.js';

interface Row {
  area: string;
  earlier?: { max: number; years: number };
  end?: string;
  gaps?: number;
  price?: number;
  start: string;
  zones?: string[];
}

/** Hours from noon, one for each row; null is an hour with nothing to report. */
function source(rows: readonly (Omit<Row, 'start'> | null)[]): RowSource<Row> {
  const noon = sec('2026-07-01T12:00Z');
  return {
    start: Float64Array.from(rows, (_, i) => noon + i * 3600),
    has: (i) => rows[i] !== null,
    row: (i) => ({ start: `${14 + i}:00 local`, ...(rows[i] as Omit<Row, 'start'>) }),
  };
}
const envelope = (outcome: Outcome = 'complete') => ({
  ...({ outcome, areas: [], notes: [], pending_files: [], unresolved: [] } as Pick<
    Envelope,
    'areas' | 'notes' | 'outcome' | 'pending_files' | 'unresolved'
  >),
  source: { credit: '', datasets: [] },
  window: { from: '2026-07-01', to: '2026-07-02' },
});
const input = {
  stage: true,
  areas: ['NO2'],
  from: 'today',
  limit: 5,
  offset: 2,
  resolution: 'day',
};
const columns = {
  area: 'VARCHAR',
  price: 'DOUBLE',
  zones: 'VARCHAR',
  gaps: 'INTEGER',
  earlier_max: 'DOUBLE',
} as const;
const request = (sources: readonly RowSource<Row>[], outcome?: Outcome) => ({
  columns,
  envelope: envelope(outcome),
  input,
  sources,
  tool: 'eurogrid_get_prices',
});

describe('with a canvas', () => {
  useTools({}, { canvas: true, now: '2026-12-24T05:00Z' });
  const ctx = createMockContext();

  it('stages the rows of every source with the columns named', async () => {
    const { staged, notice } = await stageWindow(
      ctx,
      request([
        source([
          { area: 'NO2', price: -0.01, zones: ['a', 'b "c"'], earlier: { max: 9.5, years: 3 } },
          null,
          { area: 'NO2', gaps: 2 },
        ]),
        source([{ area: 'DK1', price: 1 }]),
      ]),
    );
    expect(notice).toBeUndefined();
    expect(staged?.row_count).toBe(3);
    const table = staged?.table ?? '';
    const { rows } = await canvasOrFail().query(ctx, {
      limit: 9,
      sql: `FROM ${table} ORDER BY area DESC, start_utc`,
    });
    const blank = { price: null, zones: null, gaps: null, earlier_max: null };
    expect(rows).toEqual([
      {
        ...blank,
        start_utc: '2026-07-01 12:00:00',
        start_local: '14:00 local',
        area: 'NO2',
        price: -0.01,
        zones: '["a","b \\"c\\""]',
        earlier_max: 9.5,
      },
      {
        ...blank,
        start_utc: '2026-07-01 14:00:00',
        start_local: '16:00 local',
        area: 'NO2',
        gaps: 2,
      },
      {
        ...blank,
        start_utc: '2026-07-01 12:00:00',
        start_local: '14:00 local',
        area: 'DK1',
        price: 1,
      },
    ]);

    // The call to repeat, without what only shapes a page, and with the window as it was read.
    const [described] = await canvasOrFail().describe(ctx, table);
    expect(described).toMatchObject({ source_tool: 'eurogrid_get_prices' });
    expect(described?.arguments).toEqual({ areas: ['NO2'], from: '2026-07-01', to: '2026-07-02' });
    expect(described?.columns.map(({ name, type }) => `${name} ${type}`)).toEqual([
      'start_utc TIMESTAMP',
      'start_local VARCHAR',
      'area VARCHAR',
      'price DOUBLE',
      'zones VARCHAR',
      'gaps INTEGER',
      'earlier_max DOUBLE',
    ]);
  });

  it('stages the end of a row under a name that SQL takes without quotes', async () => {
    const { staged } = await stageWindow(ctx, {
      ...request([source([{ area: 'NO2', end: '18:00 local' }])]),
      columns: { end_local: 'VARCHAR' },
    });
    const { rows } = await canvasOrFail().query(ctx, {
      limit: 9,
      sql: `SELECT start_local, end_local FROM ${staged?.table}`,
    });
    expect(rows).toEqual([{ start_local: '14:00 local', end_local: '18:00 local' }]);
  });

  it('gives the end as an instant too, right after the start, where rows bring one', async () => {
    const rows = source([{ area: 'NO2' }, null, { area: 'DK1' }]);
    // 90 minutes after each start.
    const { staged } = await stageWindow(ctx, {
      ...request([{ ...rows, end: rows.start.map((start) => start + 5400) }]),
      columns: { area: 'VARCHAR' },
    });
    const { columns: names, rows: stored } = await canvasOrFail().query(ctx, {
      limit: 9,
      sql: `FROM ${staged?.table} ORDER BY start_utc`,
    });
    expect(names).toEqual(['start_utc', 'start_local', 'end_utc', 'area']);
    expect(stored).toMatchObject([
      { start_utc: '2026-07-01 12:00:00', end_utc: '2026-07-01 13:30:00', area: 'NO2' },
      { start_utc: '2026-07-01 14:00:00', end_utc: '2026-07-01 15:30:00', area: 'DK1' },
    ]);
  });

  it('makes no table when none was asked for', async () => {
    const sources = [source([{ area: 'NO2' }])];
    expect(
      await stageWindow(ctx, { ...request(sources), input: { ...input, stage: false } }),
    ).toEqual({});
  });

  it('keeps filter arguments in staged metadata while omitting paging options', async () => {
    const { staged } = await stageWindow(ctx, {
      ...request([source([{ area: 'NO2', price: 10 }])]),
      input: {
        ...input,
        fuels: ['nuclear'],
        candidates_limit: 5,
        gaps_limit: 5,
        include_segments: true,
        units_limit: 100,
      },
    });
    const [described] = await canvasOrFail().describe(ctx, staged?.table ?? '');
    expect(described?.arguments).toEqual({
      areas: ['NO2'],
      fuels: ['nuclear'],
      include_segments: true,
      from: '2026-07-01',
      to: '2026-07-02',
    });
  });

  it('makes none before every file is loaded, or without rows, and says why', async () => {
    const some = [source([{ area: 'NO2' }])];
    expect(await stageWindow(ctx, request(some, 'loading'))).toEqual({
      notice: 'No table was made, because it would be incomplete until every file is loaded.',
    });
    expect(await stageWindow(ctx, request([source([null])]))).toEqual({
      notice: 'No table was made, because there are no rows.',
    });
    // An answer with gaps is as whole as it will be.
    expect((await stageWindow(ctx, request(some, 'partial'))).staged).toBeDefined();
  });

  it('makes none of more than 2,000,000 rows, builds none of them, and says how many days fit', async () => {
    const row = vi.fn(() => ({ area: 'FR', start: '' }));
    // Eight areas with eight fuels each, in quarter-hours over 366 days.
    const sources = Array.from({ length: 64 }, () => ({
      start: new Float64Array(366 * 96),
      has: () => true,
      row,
    }));
    const { staged, notice } = await stageWindow(ctx, {
      ...request(sources),
      envelope: { ...envelope(), window: { from: '2025-01-01', to: '2026-01-01' } },
    });
    expect(staged).toBeUndefined();
    expect(row).not.toHaveBeenCalled();
    // 2,000,000 rows are 325.5 of the 366 days.
    expect(notice).toBe(
      'No table was made: the window has 2,248,704 rows, and a table holds at most 2,000,000. Stage about 325 days at a time, or fewer areas.',
    );
  });
});

describe('without a canvas', () => {
  useTools({}, { now: '2026-12-24T05:00Z' });

  it('fails only when a table is asked for', () => {
    expect(() => checkStaging(false)).not.toThrow();
    expect(() => checkStaging(true)).toThrow(
      expect.objectContaining({
        message: 'Staging is turned off on this server.',
        data: expect.objectContaining({ reason: 'staging_unavailable' }),
      }),
    );
  });
});
