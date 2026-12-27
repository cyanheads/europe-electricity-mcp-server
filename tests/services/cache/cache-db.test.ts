/**
 * @fileoverview Opening the cache file.
 * @module tests/services/cache/cache-db.test
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { openCache } from '@/services/cache/cache-db.js';
import { useTempDir } from '../../helpers/temp-dir.js';

const dir = useTempDir();
const pragma = (db: DatabaseSync, name: string) =>
  Object.values(db.prepare(`pragma ${name}`).get() ?? {})[0];
const addFile = `insert into file(dataset, period, source_updated, loaded_at, last_used, rows, duplicates)
  values('load', '2026-07', 1, 2, 3, 4, 5)`;

it('sets a new file up for readers beside a writer, and for giving space back', () => {
  const db = openCache(join(dir(), 'cache.db'));
  expect(pragma(db, 'journal_mode')).toBe('wal');
  expect(pragma(db, 'auto_vacuum')).toBe(2);
  expect(pragma(db, 'busy_timeout')).toBe(15_000);
  expect(pragma(db, 'journal_size_limit')).toBe(67_108_864);
  expect(pragma(db, 'user_version')).toBe(2);
  expect(db.prepare('select count(*) n from reserve').get()?.n).toBe(0);
  db.close();
});

it('keeps what a file holds when it is opened again', () => {
  const path = join(dir(), 'cache.db');
  const first = openCache(path);
  first.exec(addFile);
  first.close();
  const second = openCache(path);
  expect(second.prepare('select dataset, period from file').all()).toEqual([
    { dataset: 'load', period: '2026-07' },
  ]);
  second.close();
});

it('lets a reader see what a writer adds later, and write nothing itself', () => {
  const path = join(dir(), 'cache.db');
  const reader = openCache(path, { reader: true });
  const writer = openCache(path);
  writer.exec(addFile);
  expect(reader.prepare('select count(*) n from file').get()?.n).toBe(1);
  expect(() => reader.exec('delete from file')).toThrow(/readonly/);
  expect(writer.prepare('select count(*) n from file').get()?.n).toBe(1);
  reader.close();
  writer.close();
});

it('stores one copy of a file', () => {
  const db = openCache(join(dir(), 'cache.db'));
  db.exec(addFile);
  expect(() => db.exec(addFile)).toThrow(/UNIQUE/);
  db.close();
});

it('refuses a file that is no database and leaves it as it is', () => {
  const path = join(dir(), 'cache.db');
  writeFileSync(path, 'something else entirely, and long enough to be taken for a header page');
  expect(() => openCache(path)).toThrow(/not a database/);
  // Closed again: it opens for others.
  expect(() => new DatabaseSync(path).close()).not.toThrow();
});
