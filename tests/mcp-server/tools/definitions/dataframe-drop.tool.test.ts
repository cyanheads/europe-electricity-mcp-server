/**
 * @fileoverview Deleting a staged table, on a server whose operator switched that on.
 * @module tests/mcp-server/tools/definitions/dataframe-drop.tool.test
 */

import { afterAll, expect, it, vi } from 'vitest';
import { dataframeDescribe } from '@/mcp-server/tools/definitions/dataframe-describe.tool.js';
import { dataframeDrop } from '@/mcp-server/tools/definitions/dataframe-drop.tool.js';
import { dataframeQuery } from '@/mcp-server/tools/definitions/dataframe-query.tool.js';
import { getUnitGeneration } from '@/mcp-server/tools/definitions/get-unit-generation.tool.js';
import { eicOf } from '../../../fixtures/published/read-published.js';
import { missingFromText } from '../../../helpers/surfaces.js';
import { useTools } from '../../../helpers/use-tools.js';

// Read while the definition loads, as at the start of the server.
vi.hoisted(() => {
  process.env.EUROGRID_DATAFRAME_DROP_ENABLED = 'true';
});
afterAll(() => {
  delete process.env.EUROGRID_DATAFRAME_DROP_ENABLED;
});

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
        values: [10],
      },
    ],
    units: [{ area: DE, status: 'COMMISSIONED', unitCode: 'U-A', unitName: 'Anna' }],
  },
  { canvas: true, now: '2026-12-24T05:00Z' },
);

it('deletes the table named and leaves the others', async () => {
  const { data } = await tools.call(getUnitGeneration, {
    units: ['Anna'],
    from: '2026-12-18',
    to: '2026-12-18',
    stage: true,
  });
  const { table } = data.staged;
  await tools.call(dataframeQuery, { sql: `FROM ${table}`, register_as: 'df_OTHER_00001' });

  const answer = await tools.call(dataframeDrop, { table: ` ${table.toLowerCase()} ` });
  expect(answer.data).toEqual({ table: table.toLowerCase(), dropped: true });
  expect(missingFromText(answer)).toEqual([]);

  expect((await tools.call(dataframeQuery, { sql: `FROM ${table}` })).error?.reason).toBe(
    'missing_table',
  );
  const { data: left } = await tools.call(dataframeDescribe);
  expect(left.tables.map((each: any) => each.table)).toEqual(['df_OTHER_00001']);
});

it('says when there was no such table, and needs a name', async () => {
  const { data } = await tools.call(dataframeDrop, { table: 'df_ZZZZZ_ZZZZZ' });
  expect(data).toEqual({ table: 'df_ZZZZZ_ZZZZZ', dropped: false });
  for (const args of [{}, { table: '' }, { table: 'units' }]) {
    expect((await tools.call(dataframeDrop, args)).error?.reason).toBe('invalid_arguments');
  }
});
