/**
 * @fileoverview Which tables are staged, what they hold and where they came from.
 * @module tests/mcp-server/tools/definitions/dataframe-describe.tool.test
 */

import { resetConfig } from '@cyanheads/mcp-ts-core/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dataframeDescribe } from '@/mcp-server/tools/definitions/dataframe-describe.tool.js';
import { dataframeQuery } from '@/mcp-server/tools/definitions/dataframe-query.tool.js';
import { getUnitGeneration } from '@/mcp-server/tools/definitions/get-unit-generation.tool.js';
import { eicOf } from '../../../fixtures/published/read-published.js';
import { missingFromText } from '../../../helpers/surfaces.js';
import { useTools } from '../../../helpers/use-tools.js';

const DE = eicOf('DE_LU');
const tools = useTools(
  {
    series: [
      {
        area: DE,
        column: 'output',
        dataset: 'unit_generation',
        item: 'U-A',
        minutes: 60,
        start: '2026-12-17T23:00Z',
        values: [10, 20],
      },
    ],
    units: [{ area: DE, fuel: 'gas', status: 'COMMISSIONED', unitCode: 'U-A', unitName: 'Anna' }],
  },
  { canvas: true, now: '2026-12-24T05:00Z' },
);
const describeTables = (args: Record<string, unknown> = {}) => tools.call(dataframeDescribe, args);
const stage = async (): Promise<{ expires_at: string; table: string }> => {
  const { data } = await tools.call(getUnitGeneration, {
    unit: 'Anna',
    from: '2026-12-18',
    to: '2026-12-18',
    limit: 1,
    resolution: 'day',
    stage: true,
  });
  return data.staged;
};

afterEach(() => {
  vi.unstubAllEnvs();
  resetConfig();
});

it('says how to stage a table when there is none', async () => {
  const { data, error } = await describeTables();
  expect(error).toBeUndefined();
  expect(data).toEqual({
    tables: [],
    notice: 'No table is staged. Call a eurogrid data tool with stage set to true.',
  });
});

describe('a staged table', () => {
  it('is listed with its columns and the call that repeats it', async () => {
    const staged = await stage();
    const answer = await describeTables({ table: staged.table });
    expect(answer.data.tables).toEqual([
      {
        table: staged.table,
        source_tool: 'eurogrid_get_unit_generation',
        // Neither limit nor resolution: the table holds every published interval.
        arguments: { units: ['Anna'], from: '2026-12-18', to: '2026-12-18' },
        created_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/),
        expires_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/),
        row_count: 2,
        columns: [
          { name: 'start_utc', type: 'TIMESTAMP' },
          { name: 'start_local', type: 'VARCHAR' },
          { name: 'duration_minutes', type: 'INTEGER' },
          { name: 'unit', type: 'VARCHAR' },
          { name: 'code', type: 'VARCHAR' },
          { name: 'output_mw', type: 'DOUBLE' },
          { name: 'consumption_mw', type: 'DOUBLE' },
        ],
      },
    ]);
    const [{ created_at, expires_at }] = answer.data.tables;
    expect(Date.parse(expires_at) - Date.parse(created_at)).toBeLessThanOrEqual(24 * 3_600_000);
    // Under a heading of its own, with its columns in a table.
    expect(answer.text).toMatch(/^### table: df/m);
    expect(answer.text).toContain('**arguments.units:** Anna ·');
    expect(missingFromText(answer)).toEqual([]);
  });

  it('preserves a comma inside a name in the arguments for replay', async () => {
    const units = ['Anna', 'Anna, 1'];
    const { data } = await tools.call(getUnitGeneration, {
      units,
      from: '2026-12-18',
      to: '2026-12-18',
      stage: true,
    });
    const answer = await describeTables({ table: data.staged.table });
    expect(answer.data.tables[0].arguments.units).toEqual(units);
    expect(answer.text).toContain('**arguments.units:** \\["Anna","Anna, 1"\\]');
  });

  it('is found by its name in any case', async () => {
    const { table } = await stage();
    const { data } = await describeTables({ table: ` ${table.toLowerCase()} ` });
    expect(data.tables).toMatchObject([{ table }]);
  });

  it('is one of all when no name is given', async () => {
    const { table } = await stage();
    await tools.call(dataframeQuery, { sql: 'SELECT 1 AS n', register_as: 'df_MINE0_00001' });
    const { data } = await describeTables({ table: '' });
    const names = data.tables.map((each: any) => each.table);
    expect(names).toEqual(expect.arrayContaining([table, 'df_MINE0_00001']));
    const made = data.tables.map(({ created_at }: any) => created_at);
    expect(made).toEqual([...made].sort().reverse());
  });
});

it('refuses a name that is not staged, and one of another form', async () => {
  const { error, text } = await describeTables({ table: 'df_ZZZZZ_ZZZZZ' });
  expect(error?.reason).toBe('missing_table');
  expect(error?.message).toContain('df_ZZZZZ_ZZZZZ');
  expect(error?.hint).toContain('repeat that call with stage true');
  expect(text).toContain('repeat that call with stage true');
  expect((await describeTables({ table: 'units' })).error?.reason).toBe('invalid_arguments');
});

describe('where callers who don’t know each other share the server', () => {
  const serve = (auth: 'jwt' | 'none', transport: 'http' | 'stdio' = 'http') => {
    vi.stubEnv('MCP_TRANSPORT_TYPE', transport);
    vi.stubEnv('MCP_AUTH_MODE', auth);
    vi.stubEnv('MCP_AUTH_SECRET_KEY', 'test-only-secret-of-32-characters-or-more');
    resetConfig();
  };

  it('no table is listed without its name', async () => {
    const { table } = await stage();
    serve('none');
    const { error } = await describeTables();
    expect(error?.reason).toBe('listing_unavailable');
    expect(error?.message).not.toContain(table);
    expect(error?.hint).toContain('Pass the table name');
    expect((await describeTables({ table })).data.tables).toMatchObject([{ table }]);
  });

  it('but tables are listed to a caller who logged in, and over stdio', async () => {
    const { table } = await stage();
    for (const [auth, transport] of [
      ['jwt', 'http'],
      ['none', 'stdio'],
    ] as const) {
      serve(auth, transport);
      const { data } = await describeTables();
      expect(data.tables.map((each: any) => each.table)).toContain(table);
    }
  });
});
