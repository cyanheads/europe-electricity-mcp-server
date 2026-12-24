/**
 * @fileoverview The server as a deployment runs it: over HTTP on a free loopback port, with the current files loaded ahead of the
 * calls, and callers who don't know each other.
 * @module tests/integration/server-http.int.test
 */

import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { publishedPrices } from '../fixtures/published/read-published.js';
import { until } from '../helpers/clock.js';
import { ACCOUNT, CREDENTIAL_MARKERS } from '../helpers/fake-platform.js';
import { publishedText } from '../helpers/published-files.js';
import { endServers, startServer } from '../helpers/server-process.js';

afterEach(endServers);

const LOGIN = { ENTSOE_EMAIL: ACCOUNT.email, ENTSOE_PASSWORD: ACCOUNT.password };
const DAY = { areas: ['DE-LU'], from: '2026-07-07', to: '2026-07-07' };
const exported = '2026-12-11T20:47:56Z';
/** Prices of July 2026, which the cache holds already, and the registry, which is current in every month. */
const PRICES_FILE = { name: '2026_07_EnergyPrices_12.1.D_r3.1', content: '', exported };
const REGISTRY = {
  name: 'ProductionAndGenerationUnits_r3.1',
  content: publishedText('units', []),
  exported,
};
const seed = { series: publishedPrices('prices-2026-07') };

it('answers each client, loads the current files on its own, and ends on SIGTERM', async () => {
  const server = startServer({
    env: LOGIN,
    platform: { published: [PRICES_FILE, REGISTRY] },
    seed,
    transport: 'http',
  });
  // Nobody has called yet.
  await server.logged(/"dataset":"units".*"msg":"Loaded a file"/);

  const clients = [await server.connect(), await server.connect()];
  for (const client of clients) {
    expect(client.hello.serverInfo.name).toBe('europe-electricity-mcp-server');
    expect((await client.request('tools/list')).tools).toHaveLength(13);
    const prices = await client.call('eurogrid_get_prices', DAY);
    expect(prices.data.summary).toMatchObject([{ area: 'DE_LU', mean: 72.8 }]);
    expect(prices.text).toContain('| DE_LU | main | EUR | 72.8 |');
    const refused = await client.call('eurogrid_get_prices', { ...DAY, to: '2026-07-06' });
    expect(refused.error).toMatchObject({
      reason: 'invalid_window',
      hint: expect.stringContaining('from before to'),
    });
    expect(refused.text).toContain(refused.error?.hint);
  }

  const { requests, ...end } = await server.stop();
  expect(end).toEqual({ code: 0, signal: null, strays: [] });
  expect(requests.filter((request) => request.startsWith('file '))).toEqual([
    'file ProductionAndGenerationUnits_r3.1.csv',
  ]);
  const { stderr, stdout } = server.output;
  expect(stdout).toBe('');
  for (const marker of CREDENTIAL_MARKERS) expect(stderr).not.toContain(marker);
});

it.each([
  { mode: 'stateless by default', env: {}, issues: false },
  { mode: 'as MCP_SESSION_MODE says', env: { MCP_SESSION_MODE: 'stateful' }, issues: true },
])('keeps sessions $mode', async ({ env, issues }) => {
  const server = startServer({ env, transport: 'http' });
  const [, url = ''] = await server.logged(/HTTP transport listening at (http:[^\s"]+)/);
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'test-client', version: '1.0.0' },
      },
    }),
  });
  expect(await response.text()).toContain('"name":"europe-electricity-mcp-server"');
  expect(response.headers.has('mcp-session-id')).toBe(issues);
  expect((await server.stop()).code).toBe(0);
});

it('ends on SIGTERM in the middle of a download, and leaves nothing half-done', async () => {
  const server = startServer({
    env: LOGIN,
    platform: { endless: 'file', published: [REGISTRY] },
    transport: 'http',
  });
  // Of all requests, only the download of a file has a minute.
  await server.logged(/entsoe downloadFileContent.*with 60000ms timeout/);
  const downloads = join(server.dir, 'cache', 'tmp');
  await until(() => readdirSync(downloads).length === 1);
  expect(await server.stop()).toMatchObject({ code: 0, signal: null, strays: [] });
  expect(readdirSync(downloads)).toEqual([]);
});

it('without an account loads nothing on its own', async () => {
  const server = startServer({ platform: { published: [REGISTRY] }, transport: 'http' });
  const client = await server.connect();
  const { error } = await client.call('eurogrid_list_reference', { topic: 'fuels' });
  expect(error).toBeUndefined();
  expect(await server.stop()).toMatchObject({ code: 0, requests: [], strays: [] });
  expect(existsSync(join(server.dir, 'cache'))).toBe(false);
});

it('without a login lists nobody’s tables, and a table’s name is enough to use it', async () => {
  const server = startServer({
    env: { ...LOGIN, EUROGRID_DATAFRAME_DROP_ENABLED: 'true' },
    platform: { published: [PRICES_FILE] },
    seed,
    transport: 'http',
  });
  const anna = await server.connect();
  const ben = await server.connect();
  const { data } = await anna.call('eurogrid_get_prices', { ...DAY, stage: true });
  const { table } = data.staged;

  for (const client of [anna, ben]) {
    const { error, text } = await client.call('eurogrid_dataframe_describe');
    expect(error?.reason).toBe('listing_unavailable');
    expect(text).not.toContain(table);
  }
  const described = await ben.call('eurogrid_dataframe_describe', { table });
  expect(described.data.tables).toMatchObject([
    { table, row_count: 96, source_tool: 'eurogrid_get_prices' },
  ]);
  const sql = `SELECT round(avg(price), 2) AS mean FROM ${table}`;
  expect((await ben.call('eurogrid_dataframe_query', { sql })).data.rows).toEqual([{ mean: 72.8 }]);

  expect((await ben.call('eurogrid_dataframe_drop', { table })).data.dropped).toBe(true);
  expect((await anna.call('eurogrid_dataframe_query', { sql })).error?.reason).toBe(
    'missing_table',
  );
  expect((await server.stop()).code).toBe(0);
});
