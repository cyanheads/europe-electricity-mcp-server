/**
 * @fileoverview Reads the single entry of a zip from its central directory, checking length and CRC-32.
 * @module services/cache/zip
 */

import { createReadStream } from 'node:fs';
import { type FileHandle, open } from 'node:fs/promises';
import { pipeline } from 'node:stream';
import { crc32, createInflateRaw } from 'node:zlib';

const END_RECORD = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
const END_RECORD_BYTES = 22;
const MAX_COMMENT_BYTES = 65_535;
const DIRECTORY_ENTRY = 0x02014b50;
const DIRECTORY_ENTRY_BYTES = 46;
const LOCAL_HEADER_BYTES = 30;
const DEFLATE = 8;
const READ_BYTES = 256 * 1024;
const CHUNK_BYTES = 1024 * 1024;

/** The file isn't the zip it should be: cut short, damaged, or something else altogether. */
export class DamagedZipError extends Error {
  override name = 'DamagedZipError';
}

/** Where the entry's data lies, and what it must unpack to. */
interface Entry {
  crc: number;
  offset: number;
  packedBytes: number;
  unpackedBytes: number;
}

/**
 * The unpacked bytes, in chunks. Throws a `DamagedZipError` when the zip is truncated or damaged. That can come after the
 * last chunk, so nothing read from it counts until the loop has ended.
 */
export async function* unzip(path: string): AsyncGenerator<Uint8Array> {
  const file = await open(path);
  let entry: Entry;
  try {
    entry = await readDirectory(file);
  } finally {
    await file.close();
  }

  const packed = createReadStream(path, {
    start: entry.offset,
    end: entry.offset + entry.packedBytes - 1,
    highWaterMark: READ_BYTES,
  });
  const inflate = createInflateRaw({ chunkSize: CHUNK_BYTES });
  pipeline(packed, inflate, () => {
    // An error destroys `inflate` too, so it comes out of the loop below.
  });

  let crc = 0;
  let bytes = 0;
  try {
    for await (const chunk of inflate as AsyncIterable<Buffer>) {
      crc = crc32(chunk, crc);
      bytes += chunk.length;
      if (bytes > entry.unpackedBytes) break;
      yield chunk;
    }
  } catch (cause) {
    throw new DamagedZipError("The zip is damaged: its data can't be unpacked.", { cause });
  }
  if (bytes !== entry.unpackedBytes || crc !== entry.crc) {
    throw new DamagedZipError(
      'The zip is damaged: the length or checksum of its data is not the one it states.',
    );
  }
}

/** The platform's zips leave the sizes out of the local header, so they come from the directory at the end. */
async function readDirectory(file: FileHandle): Promise<Entry> {
  const { size } = await file.stat();
  if (size < END_RECORD_BYTES) throw new DamagedZipError('The file is too short to be a zip.');
  const tailBytes = Math.min(size, END_RECORD_BYTES + MAX_COMMENT_BYTES);
  const tail = await readAt(file, size - tailBytes, tailBytes);
  const end = tail.lastIndexOf(END_RECORD, tailBytes - END_RECORD_BYTES);
  if (end < 0) throw new DamagedZipError("The file isn't a zip, or was cut short.");
  const entries = tail.readUInt16LE(end + 10);
  if (entries !== 1) throw new DamagedZipError(`The zip holds ${entries} files, not one.`);

  const directory = await readAt(file, tail.readUInt32LE(end + 16), DIRECTORY_ENTRY_BYTES);
  if (directory.readUInt32LE(0) !== DIRECTORY_ENTRY) {
    throw new DamagedZipError("The zip is damaged: its directory can't be read.");
  }
  const method = directory.readUInt16LE(10);
  if (method !== DEFLATE) {
    throw new DamagedZipError(`The zip uses compression method ${method}, not deflate.`);
  }

  const localOffset = directory.readUInt32LE(42);
  const local = await readAt(file, localOffset, LOCAL_HEADER_BYTES);
  const entry = {
    crc: directory.readUInt32LE(16),
    offset: localOffset + LOCAL_HEADER_BYTES + local.readUInt16LE(26) + local.readUInt16LE(28),
    packedBytes: directory.readUInt32LE(20),
    unpackedBytes: directory.readUInt32LE(24),
  };
  if (entry.packedBytes === 0 || entry.offset + entry.packedBytes > size) {
    throw new DamagedZipError('The zip is damaged: its data lies outside the file.');
  }
  return entry;
}

async function readAt(file: FileHandle, offset: number, bytes: number): Promise<Buffer> {
  const { buffer, bytesRead } = await file.read(Buffer.alloc(bytes), 0, bytes, offset);
  if (bytesRead < bytes) {
    throw new DamagedZipError('The zip is damaged: its directory points outside the file.');
  }
  return buffer;
}
