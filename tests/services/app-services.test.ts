/**
 * @fileoverview Building the services, handing them out and shutting them down.
 * @module tests/services/app-services.test
 */

import { existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, describe, expect, it } from 'vitest';
import type { ServerConfig } from '@/config/server-config.js';
import {
  createServices,
  disposeServices,
  getServices,
  initServices,
  type ServiceSet,
} from '@/services/app-services.js';
import { openCache } from '@/services/cache/cache-db.js';
import { deleteFile } from '@/services/cache/evict.js';
import { readFile } from '@/services/cache/reader.js';
import { useFakeClock } from '../helpers/clock.js';
import { ACCOUNT } from '../helpers/fake-platform.js';
import { seedCache } from '../helpers/seed-cache.js';
import { useTempDir } from '../helpers/temp-dir.js';
import { useFakePlatform } from '../helpers/use-fake-platform.js';

const platform = useFakePlatform();
const dir = useTempDir();
useFakeClock('2026-12-24T06:00:00.900Z');

const sets: ServiceSet[] = [];
afterEach(async () => {
  await Promise.all(sets.splice(0).map((set) => set.dispose()));
});
function create(cacheDir: string): ServiceSet {
  const config: ServerConfig = {
    account: ACCOUNT,
    cacheDir,
    cacheMaxMb: 2048,
    clampLimits: true,
    dataframeDrop: false,
  };
  const set = createServices(config, undefined);
  sets.push(set);
  return set;
}

describe('the services', () => {
  it('leave disk and network alone until something is read', () => {
    const cache = join(dir(), 'cache');
    const services = create(cache);
    expect(services.canvas).toBeUndefined();
    expect(existsSync(cache)).toBe(false);
    const db = services.db();
    expect(readdirSync(cache)).toEqual(expect.arrayContaining(['cache-v1.db', 'tmp']));
    expect(services.db()).toBe(db);
    expect(() => db.exec('delete from file')).toThrow(/readonly/);
    expect(platform().requests).toEqual([]);
  });

  it('give the time in whole epoch seconds', () => {
    expect(create(dir()).now()).toBe(Date.UTC(2026, 11, 24, 6) / 1000);
  });

  it('fail a call that needs files before any request when the cache cannot be written', async () => {
    const file = join(dir(), 'a-file');
    writeFileSync(file, '');
    const { loader } = create(join(file, 'cache'));
    const call = loader.ensure([{ dataset: 'load', period: '2026-12' }], {
      budgetMs: 30_000,
      signal: new AbortController().signal,
    });
    await expect(call).rejects.toMatchObject({
      code: JsonRpcErrorCode.ConfigurationError,
      message: expect.stringContaining('EUROGRID_CACHE_DIR'),
    });
    expect(platform().requests).toEqual([]);
  });

  const LOAD = { dataset: 'load', period: '2026-07' } as const;
  const path = () => join(dir(), 'cache-v1.db');

  it('go on with a new cache when theirs is deleted', () => {
    seedCache(path(), { files: [LOAD] });
    const services = create(dir());
    const before = services.db();
    expect(readFile(before, LOAD)).toBeDefined();
    for (const name of readdirSync(dir())) rmSync(join(dir(), name), { recursive: true });
    expect(readFile(services.db(), LOAD)).toBeUndefined();
    expect(before.isOpen).toBe(false);
    expect(readdirSync(dir())).toEqual(expect.arrayContaining(['cache-v1.db', 'tmp']));
    // What the loader stores there from now on can be read.
    seedCache(path(), { files: [LOAD] });
    expect(readFile(services.db(), LOAD)).toBeDefined();
  });

  it('replace a cache that cannot be read, since all it held can be downloaded again', () => {
    writeFileSync(path(), 'something else entirely, and long enough to be taken for a header page');
    const services = create(dir());
    expect(readFile(services.db(), LOAD)).toBeUndefined();
    seedCache(path(), { files: [LOAD] });
    expect(readFile(services.db(), LOAD)).toBeDefined();
  });

  it('close the cache when they end, whether it was opened or not', async () => {
    await create(join(dir(), 'unused')).dispose();
    expect(existsSync(join(dir(), 'unused'))).toBe(false);
    const services = create(dir());
    const db = services.db();
    await services.dispose();
    expect(db.isOpen).toBe(false);
  });
});

describe('the unit registry', () => {
  const REGISTRY = { dataset: 'units', period: 'all' } as const;
  const store = (sourceUpdated: number, unitMw: number) => {
    const path = join(dir(), 'cache-v1.db');
    const db = openCache(path);
    deleteFile(db, 1);
    db.close();
    seedCache(path, {
      files: [{ ...REGISTRY, sourceUpdated }],
      units: [{ unitCode: 'UNIT-1', unitMw }],
    });
  };

  it('is empty until its file is stored, and indexed again only after a reload', () => {
    const services = create(dir());
    const mw = () => services.units().byCode('UNIT-1', 0)?.unitMw;
    expect(mw()).toBeUndefined();
    store(100, 50);
    expect(mw()).toBe(50);
    expect(services.units()).toBe(services.units());
    store(200, 60);
    expect(mw()).toBe(60);
  });
});

describe('the current services', () => {
  it('are there from initServices() to disposeServices()', async () => {
    expect(() => getServices()).toThrow('initServices()');
    const services = create(dir());
    const db = services.db();
    initServices(services);
    expect(getServices()).toBe(services);
    await disposeServices();
    expect(db.isOpen).toBe(false);
    expect(() => getServices()).toThrow('initServices()');
    await expect(disposeServices()).resolves.toBeUndefined();
  });
});
