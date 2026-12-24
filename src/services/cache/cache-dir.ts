/**
 * @fileoverview Where the cache lives, and preparing that directory for use.
 * @module services/cache/cache-dir
 */

import { accessSync, constants, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { configurationError } from '@cyanheads/mcp-ts-core/errors';
import { CACHE_FILE, SCHEMA_VERSION } from '@/services/cache/cache-db.js';

const NAME = 'europe-electricity-mcp-server';
const DOWNLOAD_MAX_AGE_MS = 60 * 60 * 1000;
const OLD_VERSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** The prepared cache directory. */
export interface CachePaths {
  /** The SQLite file, for `openCache()`. */
  db: string;
  dir: string;
  /** Directory for downloads, on the same file system as the database. */
  tmp: string;
}

/** The platform's cache directory for this server, used when `EUROGRID_CACHE_DIR` is unset. */
export function defaultCacheDir(): string {
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Caches', NAME);
  if (process.platform === 'win32') {
    return join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), NAME, 'Cache');
  }
  const xdg = process.env.XDG_CACHE_HOME;
  return join(xdg && isAbsolute(xdg) ? xdg : join(homedir(), '.cache'), NAME);
}

/**
 * Creates the directory and removes what earlier runs left behind: downloads over an hour old, and cache files of an
 * older schema untouched for a week. Throws a `ConfigurationError` when the directory can't be written.
 */
export function prepareCacheDir(dir: string): CachePaths {
  const tmp = join(dir, 'tmp');
  try {
    mkdirSync(tmp, { recursive: true });
    accessSync(dir, constants.W_OK);
    accessSync(tmp, constants.W_OK);
  } catch (cause) {
    throw configurationError(
      "The server's cache directory can't be written. Set EUROGRID_CACHE_DIR to a directory it can write to and restart it.",
      { variable: 'EUROGRID_CACHE_DIR' },
      { cause },
    );
  }

  const now = Date.now();
  for (const name of readdirSync(tmp)) {
    removeIfUntouched([join(tmp, name)], now - DOWNLOAD_MAX_AGE_MS);
  }
  for (const name of readdirSync(dir)) {
    const version = /^cache-v(\d+)\.db$/.exec(name)?.[1];
    if (version === undefined || Number(version) >= SCHEMA_VERSION) continue;
    const db = join(dir, name);
    removeIfUntouched([db, `${db}-wal`, `${db}-shm`], now - OLD_VERSION_MAX_AGE_MS);
  }
  return { dir, tmp, db: join(dir, CACHE_FILE) };
}

/** Removes files that belong together once none has changed since `before`. Another process can remove one first. */
function removeIfUntouched(paths: readonly string[], before: number): void {
  const touched = paths.some(
    (path) => (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0) >= before,
  );
  if (touched) return;
  for (const path of paths) rmSync(path, { force: true });
}
