/**
 * @fileoverview Builds the services at startup and hands them to the tools.
 * @module services/app-services
 */

import type { DatabaseSync } from 'node:sqlite';
import type { DataCanvas } from '@cyanheads/mcp-ts-core/canvas';
import type { ServerConfig } from '@/config/server-config.js';
import { openCache } from '@/services/cache/cache-db.js';
import { type CachePaths, defaultCacheDir, prepareCacheDir } from '@/services/cache/cache-dir.js';
import { createLoader, type Loader } from '@/services/cache/loader.js';
import { readFile, readUnits } from '@/services/cache/reader.js';
import { type CanvasBridge, createCanvasBridge } from '@/services/canvas/canvas-bridge.js';
import { createKnownIssues, type KnownIssues } from '@/services/entsoe/known-issues.js';
import { createUnitIndex, type UnitIndex } from '@/services/units/registry.js';

/** What a tool works with, from `getServices()`. */
export interface Services {
  /** Undefined when the operator turned the SQL canvas off. */
  canvas: CanvasBridge | undefined;
  /** The cache, for reading. Read files through `withFiles()`, which loads them first and holds them. */
  db(): DatabaseSync;
  knownIssues: KnownIssues;
  loader: Loader;
  /** The current time in epoch seconds. */
  now(): number;
  /** The stored unit registry, indexed again after each reload. Empty until its file, `units` `all`, is loaded. */
  units(): UnitIndex;
}

/** `Services` with the function that shuts them down. */
export interface ServiceSet extends Services {
  dispose(): Promise<void>;
}

/** Builds the services without touching the disk or the network: the first data call prepares the cache directory. */
export function createServices(config: ServerConfig, canvas: DataCanvas | undefined): ServiceSet {
  const now = () => Math.floor(Date.now() / 1000);
  let prepared: CachePaths | undefined;
  const paths = () => {
    prepared ??= prepareCacheDir(config.cacheDir ?? defaultCacheDir());
    return prepared;
  };
  let reader: DatabaseSync | undefined;
  const db = () => {
    reader ??= openCache(paths().db, { reader: true });
    return reader;
  };
  let registry: { index: UnitIndex; version: string } | undefined;
  const loader = createLoader({
    account: config.account,
    cacheMaxMb: config.cacheMaxMb,
    db,
    now,
    paths,
  });
  return {
    canvas: canvas && createCanvasBridge(canvas),
    db,
    knownIssues: createKnownIssues(now),
    loader,
    now,
    units() {
      const file = readFile(db(), { dataset: 'units', period: 'all' });
      const version = file ? `${file.id}/${file.loadedAt}/${file.sourceUpdated}` : '';
      if (registry?.version !== version) {
        registry = { version, index: createUnitIndex(readUnits(db())) };
      }
      return registry.index;
    },
    async dispose() {
      await loader.dispose();
      reader?.close();
      reader = undefined;
    },
  };
}

let current: ServiceSet | undefined;

/** Makes `services` the ones `getServices()` returns. */
export function initServices(services: ServiceSet): void {
  current = services;
}

/** The services. Throws before `initServices()`. */
export function getServices(): Services {
  if (!current) throw new Error('Services are not initialized: call initServices() in setup()');
  return current;
}

/** Stops running loads and closes the cache. */
export async function disposeServices(): Promise<void> {
  const services = current;
  current = undefined;
  await services?.dispose();
}
