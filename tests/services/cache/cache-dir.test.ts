/**
 * @fileoverview Where the cache lives, and tidying that directory.
 * @module tests/services/cache/cache-dir.test
 */

import { chmodSync, existsSync, mkdirSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultCacheDir, prepareCacheDir } from '@/services/cache/cache-dir.js';
import { useFakeClock } from '../../helpers/clock.js';
import { useTempDir } from '../../helpers/temp-dir.js';

const dir = useTempDir();

describe('the default directory', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor;
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform);
    vi.unstubAllEnvs();
  });

  it.each<[NodeJS.Platform, string, string, string]>([
    [
      'darwin',
      'XDG_CACHE_HOME',
      '/xdg',
      join(homedir(), 'Library/Caches/europe-electricity-mcp-server'),
    ],
    ['linux', 'XDG_CACHE_HOME', '', join(homedir(), '.cache/europe-electricity-mcp-server')],
    ['linux', 'XDG_CACHE_HOME', '/xdg', '/xdg/europe-electricity-mcp-server'],
    ['linux', 'XDG_CACHE_HOME', 'xdg', join(homedir(), '.cache/europe-electricity-mcp-server')],
    ['win32', 'LOCALAPPDATA', '/local', '/local/europe-electricity-mcp-server/Cache'],
    [
      'win32',
      'LOCALAPPDATA',
      '',
      join(homedir(), 'AppData/Local/europe-electricity-mcp-server/Cache'),
    ],
  ])('on %s with %s=%j is %s', (name, variable, value, expected) => {
    Object.defineProperty(process, 'platform', { ...platform, value: name });
    vi.stubEnv(variable, value);
    expect(defaultCacheDir()).toBe(expected);
  });
});

it('creates the directory with what is above it, and says where things go', () => {
  const cache = join(dir(), 'a', 'b');
  expect(prepareCacheDir(cache)).toEqual({
    dir: cache,
    tmp: join(cache, 'tmp'),
    db: join(cache, 'cache-v1.db'),
  });
  expect(existsSync(join(cache, 'tmp'))).toBe(true);
});

// The superuser can write anywhere.
it.skipIf(process.getuid?.() === 0).each(['the directory', 'its parent', 'its downloads'])(
  'names the variable to change when %s cannot be written',
  (which) => {
    const cache = join(dir(), 'parent', 'cache');
    mkdirSync(join(cache, 'tmp'), { recursive: true });
    const locked = { 'the directory': cache, 'its downloads': join(cache, 'tmp') }[which];
    const target = locked ? cache : join(cache, '..', 'new');
    const directory = locked ?? join(cache, '..');
    chmodSync(directory, 0o500);
    try {
      expect(() => prepareCacheDir(target)).toThrow(
        expect.objectContaining({
          code: JsonRpcErrorCode.ConfigurationError,
          message: expect.stringContaining('EUROGRID_CACHE_DIR'),
          data: { variable: 'EUROGRID_CACHE_DIR' },
        }),
      );
    } finally {
      chmodSync(directory, 0o700);
    }
  },
);

describe('what earlier runs left behind', () => {
  const NOW = '2026-12-24T06:00:00Z';
  useFakeClock(NOW);

  /** Writes files into `directory`, each last changed so many seconds ago. */
  function leave(directory: string, files: Readonly<Record<string, number>>): void {
    mkdirSync(directory, { recursive: true });
    for (const [name, secondsAgo] of Object.entries(files)) {
      const changed = Date.parse(NOW) / 1000 - secondsAgo;
      writeFileSync(join(directory, name), 'x');
      utimesSync(join(directory, name), changed, changed);
    }
  }

  it('goes once a download is over an hour old', () => {
    leave(join(dir(), 'tmp'), { 'new.zip': 0, 'hour.zip': 3600, 'old.zip': 3601 });
    prepareCacheDir(dir());
    expect(readdirSync(join(dir(), 'tmp')).sort()).toEqual(['hour.zip', 'new.zip']);
  });

  const WEEK = 7 * 86_400;
  const old = (secondsAgo: number) => ({
    'cache-v0.db': secondsAgo,
    'cache-v0.db-wal': secondsAgo,
    'cache-v0.db-shm': secondsAgo,
  });

  it('goes once the cache of an older version is untouched for a week', () => {
    leave(dir(), old(WEEK + 1));
    prepareCacheDir(dir());
    expect(readdirSync(dir())).toEqual(['tmp']);
  });

  it('stays while any of its files was touched in the week before', () => {
    leave(dir(), { ...old(WEEK + 1), 'cache-v0.db-wal': WEEK });
    prepareCacheDir(dir());
    expect(readdirSync(dir()).sort()).toEqual([...Object.keys(old(0)), 'tmp'].sort());
  });

  it("stays when it is this version's cache, a newer one's, or someone else's file", () => {
    const others = { 'cache-v1.db': 99 * WEEK, 'cache-v2.db': 99 * WEEK, 'notes-v0.db': 99 * WEEK };
    leave(dir(), others);
    prepareCacheDir(dir());
    expect(readdirSync(dir()).sort()).toEqual([...Object.keys(others), 'tmp'].sort());
  });
});
