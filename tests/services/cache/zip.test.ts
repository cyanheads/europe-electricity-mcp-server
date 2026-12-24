/**
 * @fileoverview Unpacking a downloaded zip, and telling a damaged one from a good one.
 * @module tests/services/cache/zip.test
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { DamagedZipError, unzip } from '@/services/cache/zip.js';
import { zipOf } from '../../helpers/published-files.js';
import { useTempDir } from '../../helpers/temp-dir.js';

const dir = useTempDir();

async function unpack(zip: Uint8Array): Promise<string> {
  const path = join(dir(), 'download.zip');
  writeFileSync(path, zip);
  const chunks: Uint8Array[] = [];
  for await (const chunk of unzip(path)) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

/** A copy of `zip` with the bytes at `offset`, counted from the end when negative, replaced. */
function patched(zip: Buffer, offset: number, bytes: readonly number[]): Buffer {
  const copy = Buffer.from(zip);
  copy.set(bytes, offset < 0 ? copy.length + offset : offset);
  return copy;
}

const TEXT = 'DateTime(UTC)\tTotalLoad[MW]\r\n2026-07-01 00:00:00\t704\r\n';
const NAME = 'load.csv';
const good = zipOf(TEXT, NAME);
/** The end record is the last 22 bytes, and the directory entry before it 46 bytes and the name. */
const ENTRY = -22 - NAME.length - 46;

it('unpacks a zip whose sizes are only in its directory', async () => {
  expect(good.readUInt32LE(18)).toBe(0);
  expect(await unpack(good)).toBe(TEXT);
});

it('unpacks a zip that ends in a comment, one that looks like an end record included', async () => {
  const comment = Buffer.from('PK\x05\x06 note');
  const commented = Buffer.concat([patched(good, -2, [comment.length, 0]), comment]);
  expect(await unpack(commented)).toBe(TEXT);
});

it('unpacks a zip with extra fields before its data', async () => {
  const at = 30 + NAME.length;
  const extra = Buffer.concat([good.subarray(0, at), Buffer.from([9, 9, 0, 0]), good.subarray(at)]);
  extra.writeUInt16LE(4, 28);
  extra.writeUInt32LE(good.readUInt32LE(good.length - 6) + 4, extra.length - 6);
  expect(await unpack(extra)).toBe(TEXT);
});

it('unpacks more than one chunk of data in order', async () => {
  const long = Array.from({ length: 200_000 }, (_, i) => `row ${i}`).join('\n');
  expect(long.length).toBeGreaterThan(2 * 1024 * 1024 - 200_000);
  expect((await unpack(zipOf(long))) === long).toBe(true);
});

it('unpacks an empty file to nothing', async () => {
  expect(await unpack(zipOf(''))).toBe('');
});

it.each<[string, Buffer]>([
  ['an empty download', Buffer.alloc(0)],
  ['a page of HTML', Buffer.from(`<html>${'maintenance '.repeat(20)}</html>`)],
  ['a zip without its last byte', good.subarray(0, -1)],
  ['a zip cut in half', good.subarray(0, good.length / 2)],
  ['a zip without its first half', good.subarray(good.length / 2)],
  ['a zip with a damaged byte in its data', patched(good, 30 + NAME.length + 12, [0xff])],
  ['a zip whose directory gives another checksum', patched(good, ENTRY + 16, [1, 2, 3, 4])],
  [
    'a zip whose directory gives a length one too short',
    patched(good, ENTRY + 24, [TEXT.length - 1]),
  ],
  [
    'a zip whose directory gives a length one too long',
    patched(good, ENTRY + 24, [TEXT.length + 1]),
  ],
  ['a zip whose data would end past the file', patched(good, ENTRY + 20, [0xff, 0xff, 0xff])],
  ['a zip without packed data', patched(good, ENTRY + 20, [0, 0, 0, 0])],
  ['a zip whose directory is somewhere else', patched(good, -6, [0, 0])],
  ['a zip whose directory lies outside the file', patched(good, -6, [0xff, 0xff, 0xff])],
  ['a zip of two files', patched(good, -12, [2])],
  ['a zip of no file', patched(good, -12, [0])],
  ['a zip that is stored, not deflated', patched(good, ENTRY + 10, [0])],
])('refuses %s', async (_name, zip) => {
  await expect(unpack(zip)).rejects.toThrow(DamagedZipError);
});

it('passes nothing on from data that unpacks to more than the stated length', async () => {
  // 8 MB of zeros under a directory that states 10 bytes.
  const name = 'x';
  const small = zipOf('0'.repeat(10), name);
  const packed = deflateRawSync(Buffer.alloc(8 * 1024 * 1024));
  const oldPacked = small.readUInt32LE(small.length - 22 - 47 + 20);
  const head = small.subarray(0, 30 + name.length);
  const tail = Buffer.from(small.subarray(30 + name.length + oldPacked));
  tail.writeUInt32LE(packed.length, tail.length - 22 - 47 + 20);
  tail.writeUInt32LE(
    tail.readUInt32LE(tail.length - 6) + packed.length - oldPacked,
    tail.length - 6,
  );
  const path = join(dir(), 'long.zip');
  writeFileSync(path, Buffer.concat([head, packed, tail]));
  let bytes = 0;
  const reading = (async () => {
    for await (const chunk of unzip(path)) bytes += chunk.length;
  })();
  await expect(reading).rejects.toThrow('length or checksum');
  expect(bytes).toBe(0);
});
