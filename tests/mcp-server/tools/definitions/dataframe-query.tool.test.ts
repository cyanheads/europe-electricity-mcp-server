/**
 * @fileoverview SQL over tables that a data tool staged: answers, kept results, and what is refused with what to do instead.
 * @module tests/mcp-server/tools/definitions/dataframe-query.tool.test
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dataframeDescribe } from '@/mcp-server/tools/definitions/dataframe-describe.tool.js';
import { dataframeQuery } from '@/mcp-server/tools/definitions/dataframe-query.tool.js';
import { getUnitGeneration } from '@/mcp-server/tools/definitions/get-unit-generation.tool.js';
import { searchOutages } from '@/mcp-server/tools/definitions/search-outages.tool.js';
import { getServices } from '@/services/app-services.js';
import type { CanvasBridge } from '@/services/canvas/canvas-bridge.js';
import { eicOf } from '../../../fixtures/published/read-published.js';
import { missingFromText } from '../../../helpers/surfaces.js';
import { useTools } from '../../../helpers/use-tools.js';
import { sec } from '../../../services/series/series-of.js';

const DE = eicOf('DE_LU');
const DAY = { from: '2026-12-18', to: '2026-12-18' };
const unit = (unitCode: string, unitName: string) => ({
  area: DE,
  fuel: 'gas',
  plantCode: `P-${unitCode}`,
  plantName: unitName,
  status: 'COMMISSIONED',
  unitCode,
  unitMw: 100,
  unitName,
});

const tools = useTools(
  {
    notices: [
      {
        dataset: 'generation_outages',
        month: '2026-12',
        area: DE,
        assetCodes: 'U-A',
        assetNames: 'Anna',
        fuel: 'gas',
        instance: 'N-1',
        type: 'Forced',
        segments: [[sec('2026-12-18T01:00Z'), sec('2026-12-18T04:00Z'), 30]],
      },
    ],
    series: [
      {
        area: DE,
        column: 'output',
        dataset: 'unit_generation',
        item: 'U-A',
        minutes: 60,
        start: '2026-12-17T23:00Z',
        values: [10, 20, 30, 40],
      },
      {
        area: DE,
        column: 'output',
        dataset: 'unit_generation',
        item: 'U-B',
        minutes: 60,
        start: '2026-12-17T23:00Z',
        values: [5, 6, 7],
      },
    ],
    units: [unit('U-A', 'Anna'), unit('U-B', 'Bert')],
  },
  { canvas: true, now: '2026-12-24T05:00Z' },
);
const query = (sql: string, more: Record<string, unknown> = {}) =>
  tools.call(dataframeQuery, { sql, ...more });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('before anything is staged', () => {
  it('there is no table, and the error says how to make one', async () => {
    const { error, text } = await query('SELECT 1');
    expect(error?.reason).toBe('missing_table');
    expect(error?.message).toBe('No table is staged.');
    expect(error?.hint).toContain('stage true');
    expect(text).toContain('stage true');
  });
});

describe('a query', () => {
  let output = '';
  let outages = '';
  beforeEach(async () => {
    if (output) return;
    const units = await tools.call(getUnitGeneration, {
      units: ['Anna', 'Bert'],
      ...DAY,
      stage: true,
    });
    output = units.data.staged.table;
    const notices = await tools.call(searchOutages, { ...DAY, stage: true });
    outages = notices.data.staged.table;
  });

  it('adds up a staged table', async () => {
    const answer = await query(
      `SELECT unit, sum(output_mw) AS mwh, count(*) AS hours, max(start_local) AS last FROM ${output} GROUP BY unit ORDER BY unit`,
    );
    expect(answer.data).toEqual({
      columns: ['unit', 'mwh', 'hours', 'last'],
      rows: [
        // 64-bit integers such as a count are text.
        { unit: 'Anna', mwh: 100, hours: '4', last: '2026-12-18T03:00:00+01:00' },
        { unit: 'Bert', mwh: 18, hours: '3', last: '2026-12-18T02:00:00+01:00' },
      ],
      row_count: 2,
      truncated: false,
    });
    expect(missingFromText(answer)).toEqual([]);
  });

  it('joins two staged tables', async () => {
    const { data } = await query(
      `SELECT o.notice_id, o.available_mw, sum(u.output_mw) AS mwh
       FROM ${outages} o JOIN ${output} u ON u.code = o.asset_code AND u.start_utc >= o.start_utc
       GROUP BY ALL`,
    );
    // Anna's outage begins with her third hour.
    expect(data.rows).toEqual([{ notice_id: 'N-1', available_mw: 30, mwh: 70 }]);
  });

  it('keeps its result as a table that the next one can use', async () => {
    const kept = await query(
      `SELECT unit, start_utc, output_mw * 2 AS doubled FROM ${output} ORDER BY doubled DESC -- twice`,
      { register_as: 'df_aaaaa_0000b', limit: 2 },
    );
    expect(kept.data).toMatchObject({
      registered_as: 'df_AAAAA_0000B',
      expires_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/),
      row_count: 7,
      truncated: true,
      rows: [{ doubled: 80 }, { doubled: 60 }],
    });
    expect(kept.data.notice).toBe(
      'Only the first 2 rows are returned here; df_AAAAA_0000B holds them all.',
    );
    expect(missingFromText(kept)).toEqual([]);

    const { data } = await query('SELECT sum(doubled) AS total FROM df_AAAAA_0000B');
    expect(data.rows).toEqual([{ total: 236 }]);
    const { data: described } = await tools.call(dataframeDescribe, { table: 'df_AAAAA_0000B' });
    expect(described.tables).toMatchObject([
      {
        table: 'df_AAAAA_0000B',
        source_tool: 'eurogrid_dataframe_query',
        arguments: { sql: expect.stringContaining('AS doubled') },
        row_count: 7,
        columns: [
          { name: 'unit', type: 'VARCHAR' },
          { name: 'start_utc', type: 'TIMESTAMP' },
          { name: 'doubled', type: 'DOUBLE' },
        ],
      },
    ]);

    const again = await query('SELECT 1 AS one', { register_as: 'df_AAAAA_0000B' });
    expect(again.error?.reason).toBe('register_as_clash');
    expect(again.error?.message).toBe('A table named df_AAAAA_0000B is already staged.');
    expect(again.error?.hint).toContain('another name');
    const unknown = await query('SELECT * FROM df_ZZZZZ_ZZZZZ');
    expect(unknown.error?.message).toBe('No table df_ZZZZZ_ZZZZZ is staged.');
    expect(
      (await query('SELECT 1 AS one', { register_as: 'df_AAAAA_0000C' })).error,
    ).toBeUndefined();
  });

  it.each([
    ['ends with a semicolon', '1', 'SELECT 1 AS n;'],
    ['ends with a semicolon and a blank', '2', 'SELECT 1 AS n; \n'],
    ['ends with a comment', '3', 'SELECT 1 AS n -- one;'],
    ['begins with WITH', '4', 'WITH x AS (SELECT 1 AS n) SELECT n FROM x'],
    ['begins with FROM', '5', 'FROM (SELECT 1 AS n)'],
  ])('may be kept when it %s', async (_what, id, sql) => {
    const plain = await query(sql);
    expect(plain.data.rows).toEqual([{ n: 1 }]);
    const kept = await query(sql, { register_as: `df_KEEP0_0000${id}` });
    expect(kept.data.rows).toEqual([{ n: 1 }]);
  });

  it('returns each kind of value so that nothing is lost or read as Markdown', async () => {
    const answer = await query(
      `SELECT NULL AS nothing, DATE '2026-12-24' AS day, start_utc, 1.50::DECIMAL(5,2) AS price,
         9007199254740993 AS big, 0.1::DOUBLE AS small, true AS yes, [1, 2] AS list,
         '| \`a\` <b> [x](y) ' || chr(10) || '# no' AS words
       FROM ${output} ORDER BY start_utc, unit LIMIT 1`,
    );
    expect(answer.data.rows).toEqual([
      {
        nothing: null,
        day: '2026-12-24',
        start_utc: '2026-12-17 23:00:00',
        price: '1.50',
        big: '9007199254740993',
        small: 0.1,
        yes: true,
        list: [1, 2],
        words: '| `a` <b> [x](y) \n# no',
      },
    ]);
    expect(answer.text).not.toMatch(/(?<!\\)(?:<b>|`a|\[x)/);
    expect(answer.text).not.toMatch(/^# no/m);
    expect(answer.text).toContain('null');
  });

  it('writes out lists that hold nothing', async () => {
    const answer = await query(
      `SELECT 1 AS n, []::INTEGER[] AS list, {'a': []::INTEGER[], 'b': 2} AS struct,
         [{'c': []::INTEGER[]}] AS structs, [[]::INTEGER[], [3]] AS lists`,
    );
    expect(answer.data.rows).toEqual([
      { n: 1, list: [], struct: { a: [], b: 2 }, structs: [{ c: [] }], lists: [[], [3]] },
    ]);
    const rendered = answer.text.replaceAll('\\', '');
    expect(rendered).toContain('| n | list | struct.a | struct.b | lists |');
    expect(rendered).toContain('| 1 | [] | [] | 2 | [], 3 |');
    expect(rendered).toContain('### rows.structs\n\n| n | c |\n| --- | --- |\n| 1 | [] |');
  });

  it('names a second column of the same name as its rows do', async () => {
    const { data } = await query('SELECT 1 AS a, 2 AS a');
    expect(data.columns).toHaveLength(2);
    expect(new Set(data.columns).size).toBe(2);
    expect(Object.keys(data.rows[0])).toEqual(data.columns);
    expect(Object.values(data.rows[0])).toEqual([1, 2]);
  });

  it('without a match has columns and no rows', async () => {
    const answer = await query(`SELECT unit, output_mw FROM ${output} WHERE output_mw > 1000`);
    expect(answer.data).toEqual({
      columns: ['unit', 'output_mw'],
      rows: [],
      row_count: 0,
      truncated: false,
    });
    expect(missingFromText(answer)).toEqual([]);
  });

  describe('with a limit', () => {
    it.each([
      [6, 6, true],
      [7, 7, false],
      [8, 7, false],
      [0, 0, true],
    ])('of %i returns %i of seven rows and says whether there are more', async (limit, n, more) => {
      const { data } = await query(`SELECT * FROM ${output}`, { limit });
      expect(data.rows).toHaveLength(n);
      expect(data).toMatchObject({ row_count: n, truncated: more });
      expect(data.notice).toBe(
        more
          ? `The result has more rows than the ${n} returned. Aggregate or filter, or page with ORDER BY, LIMIT and OFFSET in the SQL.`
          : undefined,
      );
    });

    it('returns 1,000 rows unless told otherwise, and at most 10,000', async () => {
      const many = 'SELECT * FROM range(10001)';
      expect((await query(many)).data).toMatchObject({ row_count: 1000, truncated: true });
      const most = await query(many, { limit: '10001' });
      expect(most.data).toMatchObject({ row_count: 10_000, truncated: true });
      expect(most.data.notice).toContain('was lowered to 10000');
      vi.stubEnv('EUROGRID_CLAMP_LIMITS', 'false');
      expect((await query(many, { limit: 10_001 })).error?.reason).toBe('invalid_arguments');
      expect((await query(many, { limit: 10_000 })).error).toBeUndefined();
    });
  });

  describe('is refused', () => {
    it.each<[reason: string, sql: string, named: string]>([
      ['missing_table', 'SELECT * FROM df_ZZZZZ_ZZZZZ', 'df_ZZZZZ_ZZZZZ'],
      ['invalid_sql', 'SELECT price FROM {t}', 'price'],
      ['invalid_sql', 'SELECT (unit FROM {t}', 'syntax error'],
      ['invalid_sql', 'SELECT nosuch(1)', 'nosuch'],
      ['sql_execution_error', 'SELECT CAST(unit AS INTEGER) AS n FROM {t}', 'Anna'],
      ['non_select_statement', 'DROP TABLE {t}', ''],
      ['non_select_statement', 'CREATE TABLE x AS SELECT 1', ''],
      ['non_select_statement', "INSERT INTO {t} (unit) VALUES ('x')", ''],
      ['non_select_statement', 'UPDATE {t} SET output_mw = 0', ''],
      ['non_select_statement', 'DELETE FROM {t}', ''],
      ['non_select_statement', "COPY {t} TO 'out.csv'", ''],
      ['non_select_statement', "ATTACH 'other.db'", ''],
      ['non_select_statement', "SET memory_limit = '1GB'", ''],
      ['non_select_statement', 'INSTALL httpfs', ''],
      ['multi_statement', 'SELECT 1; SELECT 2', ''],
      ['multi_statement', 'SELECT 1; DROP TABLE {t}', ''],
      ['denied_function', "SELECT * FROM read_csv('/etc/hosts')", 'read_csv'],
      ['denied_function', "SELECT * FROM read_text('/etc/hosts')", 'read_text'],
      ['denied_function', "SELECT * FROM glob('/*')", 'glob'],
      ['denied_function', "SELECT current_setting('memory_limit')", 'current_setting'],
      ['denied_function', "SELECT * FROM query('SELECT ' || '1')", 'query'],
      ['plan_operator_not_allowed', 'SELECT * FROM {t}, range(output_mw::INTEGER)', 'operators'],
      ['plan_operator_not_allowed', 'SHOW TABLES', 'operators'],
      ['system_catalog_access', 'SELECT * FROM information_schema.tables', 'information_schema'],
      ['system_catalog_access', 'SELECT * FROM duckdb_tables()', 'duckdb_tables'],
      ['system_catalog_access', 'SELECT * FROM sqlite_master', 'sqlite_master'],
      ['sql_read_only', "SELECT * FROM '/etc/hosts.csv'", ''],
    ])('as %s: %s', async (reason, sql, named) => {
      const { error, text } = await query(sql.replaceAll('{t}', output));
      expect(error?.reason).toBe(reason);
      expect(error?.message).toContain(named);
      expect(error?.hint?.length).toBeGreaterThan(20);
      expect(text).toContain('Recovery:');
      // The table is still there with what it held.
      const { data } = await query(`SELECT count(*) AS n, sum(output_mw) AS mw FROM ${output}`);
      expect(data.rows).toEqual([{ n: '7', mw: 118 }]);
    });

    it('when its result, to be kept, has more rows than a table holds', async () => {
      const over = await query('SELECT * FROM range(2000001)', { register_as: 'df_BIG00_00001' });
      expect(over.error?.reason).toBe('result_too_large');
      expect(over.error?.message).toContain('2,000,000');
      expect(over.error?.hint).toContain('at most 2,000,000 rows, 1,000 columns and 1 GB');
      const gone = await query('SELECT 1 FROM df_BIG00_00001');
      expect(gone.error?.reason).toBe('missing_table');
      const full = await query('SELECT * FROM range(2000000)', {
        register_as: 'df_BIG00_00001',
        limit: 1,
      });
      expect(full.data).toMatchObject({ row_count: 2_000_000, rows: [{ range: '0' }] });
    });

    it('when it runs into the time limit of 30 seconds', async () => {
      const limit = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
      const { error } = await query(`SELECT * FROM ${output}`);
      expect(limit).toHaveBeenCalledWith(30_000);
      expect(error?.reason).toBe('query_timeout');
      expect(error?.hint).toContain('join on start_utc and every key column the two tables share');
    });

    it.each([
      ['a blank statement', { sql: '  ' }],
      ['no statement', {}],
      ['a name of another form', { sql: 'SELECT 1', register_as: 'my_table' }],
      ['a name with SQL in it', { sql: 'SELECT 1', register_as: 'df_AAAAA_AAAAA; DROP' }],
      ['SQL of 20,001 characters', { sql: `SELECT 1 -- ${'x'.repeat(19_989)}` }],
    ])('before it runs for %s', async (_what, args) => {
      expect((await tools.call(dataframeQuery, args)).error?.reason).toBe('invalid_arguments');
    });
  });

  it('takes SQL of 20,000 characters', async () => {
    const { data } = await query(`SELECT 1 AS n -- ${'x'.repeat(19_983)}`);
    expect(data.rows).toEqual([{ n: 1 }]);
  });

  it('that returns too much says what to do instead', async () => {
    const { error, text } = await query("SELECT repeat('a', 1000000) AS x FROM range(60)");
    expect(error?.reason).toBe('result_too_large');
    expect(error?.message).toContain('50 MB');
    expect(error?.hint).toContain('fewer rows or columns');
    expect(text).toContain('fewer rows or columns');
  });

  it('counts a blank name as none', async () => {
    const { data } = await query('SELECT 1 AS n', { register_as: ' ' });
    expect(data.rows).toEqual([{ n: 1 }]);
    expect(data).not.toHaveProperty('registered_as');
  });

  it('keeps a result with the types that SQL gave it', async () => {
    await query("SELECT 1.5::DECIMAL(5,2) AS price, DATE '2026-12-24' AS day, count(*) AS n", {
      register_as: 'df_TYPES_00001',
    });
    const { data } = await tools.call(dataframeDescribe, { table: 'df_TYPES_00001' });
    expect(data.tables[0].columns).toEqual([
      { name: 'price', type: 'DECIMAL(5,2)' },
      { name: 'day', type: 'DATE' },
      { name: 'n', type: 'BIGINT' },
    ]);
  });

  // Last, since it drops the tables the others use.
  it('says that older tables were dropped to keep its result', async () => {
    const canvas = getServices().canvas as CanvasBridge;
    const run = canvas.query;
    vi.spyOn(canvas, 'query').mockImplementation(async (...args) => {
      const answer = await run(...args);
      return {
        ...answer,
        ...(answer.registered && { registered: { ...answer.registered, dropped: 2 } }),
      };
    });
    const { data } = await query('SELECT * FROM range(3)', { register_as: 'df_ROOM0_00004' });
    expect(data.notice).toContain(
      'To make room, the 2 staged tables used longest ago were dropped.',
    );
  });
});
