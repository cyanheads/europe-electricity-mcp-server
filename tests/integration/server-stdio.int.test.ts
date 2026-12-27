/**
 * @fileoverview The server as a desktop client runs it: started over stdio, asked, and stopped. With an account, without one,
 * with one that is refused, and with settings that make no sense.
 * @module tests/integration/server-stdio.int.test
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import packageJson from '../../package.json' with { type: 'json' };
import { publishedPrices } from '../fixtures/published/read-published.js';
import { ACCOUNT, CREDENTIAL_MARKERS } from '../helpers/fake-platform.js';
import { endServers, type ServerProcess, startServer } from '../helpers/server-process.js';

afterEach(endServers);

const LOGIN = { ENTSOE_EMAIL: ACCOUNT.email, ENTSOE_PASSWORD: ACCOUNT.password };
const DAY = { areas: ['DE-LU'], from: '2026-07-07', to: '2026-07-07' };
/** Prices of July 2026 in the cache, and the platform without a newer copy. */
const PRICES = {
  seed: { series: publishedPrices('prices-2026-07') },
  platform: {
    published: [
      {
        name: '2026_07_EnergyPrices_12.1.D_r3.1',
        content: '',
        exported: '2026-12-11T20:47:56Z',
      },
    ],
  },
};

/** What the process wrote, to its streams and to any file it could reach. */
function everythingWritten({ dir, output }: ServerProcess): string {
  const files = ['cache', 'cwd', 'home'].flatMap((part) => {
    const root = join(dir, part);
    if (!existsSync(root)) return [];
    return readdirSync(root, { recursive: true, encoding: 'utf8' })
      .map((name) => join(root, name))
      .filter((path) => statSync(path).isFile())
      .map((path) => readFileSync(path, 'latin1'));
  });
  return [output.stdout, output.stderr, ...files].join('\n');
}
function holdsNoCredential(text: string) {
  for (const marker of CREDENTIAL_MARKERS) expect(text).not.toContain(marker);
}

describe('with an account', () => {
  it('answers from the cache, refuses with a way on, and ends on SIGTERM', async () => {
    const server = startServer({ env: LOGIN, ...PRICES });
    const client = await server.connect();
    expect(client.hello).toMatchObject({
      serverInfo: {
        name: 'europe-electricity-mcp-server',
        title: 'europe-electricity-mcp-server',
        version: packageJson.version,
      },
      capabilities: { tools: {} },
    });

    const prices = await client.call('eurogrid_get_prices', DAY);
    expect(prices.error).toBeUndefined();
    expect(prices.data).toMatchObject({
      outcome: 'complete',
      summary: [{ area: 'DE_LU', currency: 'EUR', mean: 72.8, negative_intervals: 21 }],
      total_rows: 24,
    });
    expect(prices.text).toContain('| DE_LU | main | EUR | 72.8 |');

    const refused = await client.call('eurogrid_get_prices', { ...DAY, areas: ['Atlantis'] });
    expect(refused.error).toMatchObject({
      reason: 'area_not_found',
      message: 'No area matches "Atlantis".',
      hint: expect.stringContaining('eurogrid_list_reference'),
    });
    expect(refused.text).toContain('No area matches "Atlantis".');
    expect(refused.text).toContain(refused.error?.hint);

    // The export log says that the stored file is the newest one, so nothing is downloaded.
    expect(await server.stop()).toEqual({
      code: 0,
      signal: null,
      requests: ['login', 'log'],
      strays: [],
    });
    // One line of JSON-RPC for each request, and nothing else.
    const lines = server.output.stdout.trimEnd().split('\n');
    expect(lines.map((line) => JSON.parse(line))).toEqual(
      [1, 2, 3].map((id) => ({ jsonrpc: '2.0', id, result: expect.any(Object) })),
    );
    // Nothing is left beside the cache.
    expect(readdirSync(join(server.dir, 'cache')).sort()).toEqual(['cache-v2.db', 'tmp']);
    expect(readdirSync(join(server.dir, 'cwd'))).toEqual([]);
    holdsNoCredential(everythingWritten(server));
  });

  it('asks nothing of the platform until a call needs data', async () => {
    const server = startServer({ env: LOGIN });
    const client = await server.connect();
    await client.request('tools/list');
    const { data } = await client.call('eurogrid_list_reference', { topic: 'terms' });
    expect(data.total_rows).toBeGreaterThan(0);
    expect(await server.stop()).toMatchObject({ code: 0, requests: [], strays: [] });
    expect(existsSync(join(server.dir, 'cache'))).toBe(false);
  });

  it('reports its use to the author only when the operator opts in', async () => {
    const server = startServer({ env: { MCP_USAGE_REPORTING: 'true' } });
    const client = await server.connect();
    await client.call('eurogrid_list_reference', { topic: 'fuels' });
    expect(await server.stop()).toMatchObject({
      code: 0,
      strays: ['POST https://telemetry.cyanheads.com/v1/reports'],
    });
  });

  it('that is refused, says so without the login, which is written nowhere', async () => {
    const password = 'marker-password-lapsed';
    const server = startServer({ env: { ...LOGIN, ENTSOE_PASSWORD: password } });
    const client = await server.connect();
    const answers = [
      await client.call('eurogrid_get_prices', DAY),
      await client.call('eurogrid_get_load', DAY),
    ];
    for (const { error } of answers) {
      expect(error).toMatchObject({
        reason: 'credential_rejected',
        hint: expect.stringMatching(/ENTSOE_EMAIL.*ENTSOE_PASSWORD/),
      });
    }
    // The platform repeats the login in its refusal, and is asked once.
    expect(await server.stop()).toMatchObject({ code: 0, requests: ['login'], strays: [] });
    expect(server.output.stderr).toContain('entsoe token');
    holdsNoCredential(`${JSON.stringify(answers)}\n${everythingWritten(server)}`);
  });
});

describe('without an account', () => {
  /** The least that each tool takes. */
  const CALLS: [tool: string, args: Record<string, unknown>][] = [
    ['eurogrid_get_price_drivers', { area: 'DE-LU' }],
    ['eurogrid_get_prices', {}],
    ['eurogrid_get_generation', { areas: ['Spain'] }],
    ['eurogrid_get_load', {}],
    ['eurogrid_get_flows', { area: 'France' }],
    ['eurogrid_search_outages', {}],
    ['eurogrid_get_imbalance_prices', {}],
    ['eurogrid_get_contracted_reserves', {}],
    ['eurogrid_get_installed_capacity', {}],
    ['eurogrid_get_unit_generation', { units: ['Flamanville'] }],
    ['eurogrid_get_hydro_storage', {}],
  ];

  it('explains names and terms, names both variables for the rest, and ends when its client goes away', async () => {
    const server = startServer();
    const client = await server.connect();
    const areas = await client.call('eurogrid_list_reference', { topic: 'areas', filter: 'NO2' });
    expect(areas.error).toBeUndefined();
    expect(areas.text).toContain('10YNO-2--------T');

    for (const [tool, args] of CALLS) {
      const { error, text } = await client.call(tool, args);
      expect([tool, error?.reason]).toEqual([tool, 'credential_missing']);
      expect(error?.hint).toMatch(/ENTSOE_EMAIL.*ENTSOE_PASSWORD/);
      expect(text).toContain(error?.hint);
    }
    expect(await server.hangUp()).toEqual({ code: 0, signal: null, requests: [], strays: [] });
  });
});

describe('with a setting that makes no sense', () => {
  it.each([
    ['EUROGRID_CACHE_MAX_MB', { EUROGRID_CACHE_MAX_MB: 'marker' }],
    ['EUROGRID_CACHE_DIR', { EUROGRID_CACHE_DIR: 'marker/cache' }],
    // These two shape the tool list, and are read before anything can be reported.
    ['EUROGRID_CLAMP_LIMITS', { EUROGRID_CLAMP_LIMITS: 'marker' }],
    ['EUROGRID_DATAFRAME_DROP_ENABLED', { EUROGRID_DATAFRAME_DROP_ENABLED: 'marker' }],
    ['ENTSOE_EMAIL', { ENTSOE_PASSWORD: 'marker' }],
    ['ENTSOE_PASSWORD', { ENTSOE_EMAIL: 'marker' }],
  ])('ends and names %s, never its value', async (name, env) => {
    const server = startServer({ env: env as Record<string, string> });
    expect(await server.ended).toMatchObject({ code: 1, requests: [], strays: [] });
    const { stderr, stdout } = server.output;
    expect(stdout).toBe('');
    expect(stderr).toContain(name);
    expect(stderr).not.toContain('marker');
    // The message is for an operator: no stack trace.
    expect(stderr).not.toMatch(/^\s+at /m);
  });
});
