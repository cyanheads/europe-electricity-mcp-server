/**
 * @fileoverview The server's own environment variables: defaults, what is accepted, and how a mistake is reported.
 * @module tests/config/server-config.test
 */

import { homedir } from 'node:os';
import { join } from 'node:path';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const VARIABLES = [
  'ENTSOE_EMAIL',
  'ENTSOE_PASSWORD',
  'EUROGRID_CACHE_DIR',
  'EUROGRID_CACHE_MAX_MB',
  'EUROGRID_CLAMP_LIMITS',
  'EUROGRID_DATAFRAME_DROP_ENABLED',
  'CANVAS_PROVIDER_TYPE',
];
beforeEach(() => {
  // Blank counts as unset, and keeps a local `.env` from filling the variable in.
  for (const name of VARIABLES) vi.stubEnv(name, '');
});
afterEach(() => {
  vi.unstubAllEnvs();
});

/** The module as a new process sees it, with these variables set. */
async function withEnv(env: Readonly<Record<string, string>>) {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  vi.resetModules();
  return await import('@/config/server-config.js');
}
const configOf = async (env: Readonly<Record<string, string>>) =>
  (await withEnv(env)).getServerConfig();

describe('the configuration', () => {
  it('has defaults for everything, and no account', async () => {
    expect(await configOf({})).toEqual({
      account: undefined,
      cacheDir: undefined,
      cacheMaxMb: 2048,
      clampLimits: true,
      dataframeDrop: false,
    });
  });

  it('takes every value from its variable', async () => {
    expect(
      await configOf({
        ENTSOE_EMAIL: 'test@example.test',
        ENTSOE_PASSWORD: ' test-only ',
        EUROGRID_CACHE_DIR: '/var/cache/eurogrid',
        EUROGRID_CACHE_MAX_MB: '4096',
        EUROGRID_CLAMP_LIMITS: 'false',
        EUROGRID_DATAFRAME_DROP_ENABLED: 'true',
      }),
    ).toEqual({
      account: { email: 'test@example.test', password: ' test-only ' },
      cacheDir: '/var/cache/eurogrid',
      cacheMaxMb: 4096,
      clampLimits: false,
      dataframeDrop: true,
    });
  });

  it('is read once', async () => {
    const { getServerConfig } = await withEnv({ EUROGRID_CACHE_MAX_MB: '512' });
    const first = getServerConfig();
    vi.stubEnv('EUROGRID_CACHE_MAX_MB', '1024');
    expect(getServerConfig()).toBe(first);
    expect(first.cacheMaxMb).toBe(512);
  });

  it('expands a leading ~/ in the cache directory', async () => {
    const { cacheDir } = await configOf({ EUROGRID_CACHE_DIR: '~/caches/eurogrid' });
    expect(cacheDir).toBe(join(homedir(), 'caches/eurogrid'));
  });

  it.each([
    ['EUROGRID_CACHE_DIR', 'relative/marker'],
    ['EUROGRID_CACHE_DIR', './marker'],
    ['EUROGRID_CACHE_DIR', '~marker/cache'],
    ['EUROGRID_CACHE_MAX_MB', '511'],
    ['EUROGRID_CACHE_MAX_MB', '1000.5'],
    ['EUROGRID_CACHE_MAX_MB', '2GB-marker'],
    ['EUROGRID_CLAMP_LIMITS', 'marker'],
    ['EUROGRID_DATAFRAME_DROP_ENABLED', 'marker'],
  ])(
    'refuses %s=%s by the name of the variable, without repeating the value',
    async (name, value) => {
      const failing = configOf({ [name]: value });
      await expect(failing).rejects.toMatchObject({ code: JsonRpcErrorCode.ConfigurationError });
      const error = (await failing.catch((reason: unknown) => reason)) as Error & {
        data?: unknown;
      };
      expect(error.message).toContain(name);
      expect(`${error.message} ${JSON.stringify(error.data)}`).not.toContain(value);
    },
  );

  it.each([
    ['ENTSOE_EMAIL', 'ENTSOE_PASSWORD'],
    ['ENTSOE_PASSWORD', 'ENTSOE_EMAIL'],
  ])('refuses %s without %s, names both and repeats neither', async (set, missing) => {
    const error = (await configOf({ [set]: 'marker-value' }).catch(
      (reason: unknown) => reason,
    )) as Error & { code: number; data?: unknown };
    expect(error.code).toBe(JsonRpcErrorCode.ConfigurationError);
    expect(error.message).toContain(`${missing} (`);
    expect(error.message).toContain('Set both ENTSOE_EMAIL and ENTSOE_PASSWORD, or neither');
    expect(`${error.message} ${JSON.stringify(error.data)}`).not.toContain('marker-value');
  });

  it('names every variable at fault at once', async () => {
    const failing = configOf({ EUROGRID_CACHE_DIR: 'here', EUROGRID_CACHE_MAX_MB: '1' });
    await expect(failing).rejects.toThrow(/EUROGRID_CACHE_DIR[\s\S]*EUROGRID_CACHE_MAX_MB/);
  });
});

describe('the switches that are read before startup', () => {
  it.each([
    [{}, { canvas: true, clampLimits: true, dataframeDrop: false }],
    [
      {
        EUROGRID_CLAMP_LIMITS: 'no',
        EUROGRID_DATAFRAME_DROP_ENABLED: 'yes',
        CANVAS_PROVIDER_TYPE: 'none',
      },
      { canvas: false, clampLimits: false, dataframeDrop: true },
    ],
    [
      // Startup refuses these a moment later.
      {
        EUROGRID_CLAMP_LIMITS: 'maybe',
        EUROGRID_DATAFRAME_DROP_ENABLED: 'maybe',
        EUROGRID_CACHE_MAX_MB: '1',
      },
      { canvas: true, clampLimits: true, dataframeDrop: false },
    ],
  ])('with %j are %j', async (env, expected) => {
    expect((await withEnv(env as Record<string, string>)).readSwitches()).toEqual(expected);
  });
});

describe('the SQL canvas', () => {
  it.each([
    ['', 'duckdb'],
    ['none', 'none'],
    ['duckdb', 'duckdb'],
  ])('set to %j becomes %j', async (chosen, expected) => {
    (await withEnv({ CANVAS_PROVIDER_TYPE: chosen })).defaultCanvasToDuckdb();
    expect(process.env.CANVAS_PROVIDER_TYPE).toBe(expected);
  });
});
