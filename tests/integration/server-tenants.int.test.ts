/**
 * @fileoverview Staged tables of tenants who share one server: each has its own, and neither notices the other.
 * @module tests/integration/server-tenants.int.test
 */

import { createHmac } from 'node:crypto';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import type { StageJob } from '@/services/canvas/canvas-bridge.js';
import { publishedPrices } from '../fixtures/published/read-published.js';
import { ACCOUNT } from '../helpers/fake-platform.js';
import { openCanvas } from '../helpers/real-canvas.js';
import { endServers, startServer } from '../helpers/server-process.js';
import { useTempDir } from '../helpers/temp-dir.js';

const dir = useTempDir();
afterEach(endServers);

const SECRET = 'test-only-secret-of-32-characters-or-more';
/** The header of a caller whose token names this tenant. */
function loginOf(tenant: string) {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const claims = { cid: `${tenant}-client`, sub: tenant, tid: tenant, scope: 'tools' };
  const content = `${part({ alg: 'HS256', typ: 'JWT' })}.${part(claims)}`;
  const signature = createHmac('sha256', SECRET).update(content).digest('base64url');
  return { authorization: `Bearer ${content}.${signature}` };
}

it('callers who logged in list, read and drop only the tables of their own tenant', async () => {
  const server = startServer({
    env: {
      ENTSOE_EMAIL: ACCOUNT.email,
      ENTSOE_PASSWORD: ACCOUNT.password,
      EUROGRID_DATAFRAME_DROP_ENABLED: 'true',
      MCP_AUTH_MODE: 'jwt',
      MCP_AUTH_SECRET_KEY: SECRET,
    },
    platform: {
      published: [
        {
          name: '2026_07_EnergyPrices_12.1.D_r3.1',
          content: '',
          exported: '2026-12-11T20:47:56Z',
        },
      ],
    },
    seed: { series: publishedPrices('prices-2026-07') },
    transport: 'http',
  });
  await expect(server.connect()).rejects.toMatchObject({ status: 401 });
  const north = await server.connect(loginOf('north'));
  const south = await server.connect(loginOf('south'));
  const stage = async (client: typeof north, to: string) => {
    const window = { areas: ['DE-LU'], from: '2026-07-07', to, stage: true };
    return (await client.call('eurogrid_get_prices', window)).data.staged.table as string;
  };
  const tablesOf = async (client: typeof north) => {
    const { data } = await client.call('eurogrid_dataframe_describe');
    return data.tables.map(({ row_count, table }: Record<string, unknown>) => [table, row_count]);
  };

  // Before the second tenant has a table of its own, and after.
  const theirs = await stage(north, '2026-07-07');
  expect(await tablesOf(south)).toEqual([]);
  const own = await stage(south, '2026-07-07T06:00+02:00');
  expect(await tablesOf(north)).toEqual([[theirs, 96]]);
  expect(await tablesOf(south)).toEqual([[own, 24]]);

  const count = (table: string) => ({ sql: `SELECT count(*) AS n FROM ${table}` });
  for (const [tool, args] of [
    ['eurogrid_dataframe_query', count(theirs)],
    ['eurogrid_dataframe_describe', { table: theirs }],
  ] as const) {
    expect((await south.call(tool, args)).error?.reason).toBe('missing_table');
  }
  expect((await south.call('eurogrid_dataframe_drop', { table: theirs })).data.dropped).toBe(false);
  // A name that another tenant uses is free, and says nothing of that table.
  const kept = await south.call('eurogrid_dataframe_query', {
    ...count(own),
    register_as: theirs,
  });
  expect(kept.data).toMatchObject({ registered_as: theirs, rows: [{ n: '24' }] });

  expect((await north.call('eurogrid_dataframe_query', count(theirs))).data.rows).toEqual([
    { n: '96' },
  ]);
  expect(await tablesOf(north)).toEqual([[theirs, 96]]);
  expect((await server.stop()).code).toBe(0);
});

it('a tenant who is staging a table holds up no other tenant', async () => {
  const { bridge, close, stateOf } = openCanvas(dir());
  const [north, south] = ['north', 'south'].map((tenantId) => createMockContext({ tenantId }));
  if (!north || !south) throw new Error('unreachable');
  const table: StageJob = {
    arguments: {},
    columns: [{ name: 'n', type: 'INTEGER' }],
    rowCount: 1,
    rows: [{ n: 1 }],
    tool: 'eurogrid_get_prices',
  };

  // The table of the north is written, and its record waits.
  const { promise: gate, resolve: open } = Promise.withResolvers<void>();
  const { promise: waiting, resolve: arrived } = Promise.withResolvers<void>();
  const state = stateOf('north');
  const set = state.set.bind(state);
  vi.spyOn(state, 'set').mockImplementation(async (key, ...rest) => {
    if (key.startsWith('staged/')) {
      arrived();
      await gate;
    }
    return set(key, ...rest);
  });
  const first = bridge.stage(north, table);
  await waiting;
  const { staged } = await bridge.stage(south, table);
  expect(await bridge.describe(south)).toMatchObject([{ table: staged?.table }]);
  expect(await bridge.describe(north)).toEqual([]);
  open();
  const own = (await first).staged;
  expect(await bridge.describe(north)).toMatchObject([{ table: own?.table }]);
  await close();
});
