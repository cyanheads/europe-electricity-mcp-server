/**
 * @fileoverview Reading the platform's tab-separated text byte by byte.
 * @module tests/services/cache/tsv.test
 */

import { describe, expect, it } from 'vitest';
import {
  BAD_ROW,
  FormatChangedError,
  findColumn,
  readTsv,
  required,
  type TsvRow,
} from '@/services/cache/tsv.js';

/** Feeds `chunks` to the reader, and returns what `read` makes of each row. */
async function rowsOf<T>(chunks: readonly (string | Uint8Array)[], read: (row: TsvRow) => T) {
  const rows: T[] = [];
  let columns: string[] = [];
  const counts = await readTsv(
    (async function* () {
      for (const chunk of chunks) yield Buffer.from(chunk);
    })(),
    (names) => {
      columns = names;
      return (row) => rows.push(read(row));
    },
  );
  return { columns, rows, counts };
}

const texts = (row: TsvRow) => [row.text(0), row.text(1)];

describe('lines and columns', () => {
  it.each([
    ['CRLF', 'a\tb\r\n1\t2\r\n3\t4\r\n'],
    ['LF', 'a\tb\n1\t2\n3\t4\n'],
    ['CRLF, the last line without an ending', 'a\tb\r\n1\t2\r\n3\t4'],
    ['LF, the last line without an ending', 'a\tb\n1\t2\n3\t4'],
    ['CRLF with blank lines', 'a\tb\r\n\r\n1\t2\r\n\r\n3\t4\r\n\r\n'],
  ])('reads the same rows from a file with %s', async (_name, text) => {
    expect(await rowsOf([text], texts)).toEqual({
      columns: ['a', 'b'],
      rows: [
        ['1', '2'],
        ['3', '4'],
      ],
      counts: { rows: 2, badRows: 0 },
    });
  });

  it('gives column names without a byte order mark or the spaces around them', async () => {
    const { columns } = await rowsOf(['\ufeffDateTime(UTC)\t Price \tStatus \r\n'], texts);
    expect(columns).toEqual(['DateTime(UTC)', 'Price', 'Status']);
  });

  it('counts a row with a column too few or too many as bad and reads the ones around it', async () => {
    const { counts, rows } = await rowsOf(['a\tb\n1\t2\n3\n4\t5\t6\n7\t\n8\t9\n'], texts);
    expect(rows).toEqual([
      ['1', '2'],
      ['7', ''],
      ['8', '9'],
    ]);
    expect(counts).toEqual({ rows: 3, badRows: 2 });
  });

  it('counts a row that the caller refuses as bad and goes on', async () => {
    const { counts, rows } = await rowsOf(['a\tb\n1\t2\n\t3\n4\t5\n'], (row) =>
      required(row.text(0)),
    );
    expect(rows).toEqual(['1', '4']);
    expect(counts).toEqual({ rows: 2, badRows: 1 });
  });

  it('passes on any other error of the caller', async () => {
    const failing = rowsOf(['a\tb\n1\t2\n'], () => {
      throw new RangeError('not about the row');
    });
    await expect(failing).rejects.toThrow('not about the row');
  });

  it('gives a file without any text one nameless column', async () => {
    expect(await rowsOf([], texts)).toMatchObject({
      columns: [''],
      counts: { rows: 0, badRows: 0 },
    });
  });

  it('keeps quote marks, slashes and carriage returns inside a line as they are', async () => {
    const { rows } = await rowsOf(['a\tb\r\n"Unit\t5"\r\nsays "off"\t\'x\'\\n\ry\r\n'], texts);
    expect(rows).toEqual([
      ['"Unit', '5"'],
      ['says "off"', "'x'\\n\ry"],
    ]);
  });
});

describe('chunks', () => {
  const text = 'näme\tb\r\nØresund €\t1.5\r\nŠoštanj 🇸🇮\t-2\r\n';
  const expected = {
    columns: ['näme', 'b'],
    rows: [
      ['Øresund €', 1.5],
      ['Šoštanj 🇸🇮', -2],
    ],
    counts: { rows: 2, badRows: 0 },
  };
  const read = (row: TsvRow) => [row.text(0), row.number(1)];

  it('reads the same rows wherever a file is cut in two, inside a letter included', async () => {
    const bytes = Buffer.from(text);
    for (let cut = 0; cut <= bytes.length; cut++) {
      const chunks = [bytes.subarray(0, cut), bytes.subarray(cut)];
      expect(await rowsOf(chunks, read), `cut at byte ${cut}`).toEqual(expected);
    }
  });

  it('reads the same rows from a file that comes one byte at a time', async () => {
    const bytes = [...Buffer.from(text)].map((byte) => Uint8Array.of(byte));
    expect(await rowsOf(bytes, read)).toEqual(expected);
  });
});

/** Reads one cell, `bad` when it makes the row bad. */
async function cell<T>(text: string, read: (row: TsvRow) => T): Promise<T | 'bad'> {
  const { rows } = await rowsOf([`a\tb\r\nx\t${text}\r\n`], read);
  return rows.length === 1 ? (rows[0] as T) : 'bad';
}

describe('numbers', () => {
  it.each([
    ['0', 0],
    ['704', 704],
    ['-3.65', -3.65],
    ['-0.01', -0.01],
    ['+12.5', 12.5],
    ['.5', 0.5],
    ['7.', 7],
    ['0.1', 0.1],
    ['167.369995', 167.369995],
    ['  42 ', 42],
    ['1.5e3', 1500],
    ['-2E-2', -0.02],
    // 15 digits, the most that are read digit by digit, then 16 and more.
    ['123456789.012345', 123456789.012345],
    ['0.123456789012345', 0.123456789012345],
    ['1234567890.123456', 1234567890.123456],
    ['0.30000000000000004', 0.30000000000000004],
    ['0.12345678901234567', 0.12345678901234566],
  ])('reads %j as %d', async (text, value) => {
    expect(await cell(text, (row) => row.number(1))).toBe(value);
  });

  it('reads minus zero as zero', async () => {
    expect(await cell('-0', (row) => row.number(1))).toBe(0);
    expect(await cell('-0.00', (row) => row.number(1))).toBe(0);
  });

  it.each(['', ' ', '   '])('reads %j as absent, not as zero', async (text) => {
    expect(await cell(text, (row) => row.number(1))).toBeNaN();
  });

  it.each(['n/e', '-', '.', '1,5', '1.2.3', '1 000', '0x10', '1e400', 'Infinity', 'NaN', '--5'])(
    'refuses %j',
    async (text) => {
      expect(await cell(text, (row) => row.number(1))).toBe('bad');
    },
  );
});

describe('times', () => {
  it.each([
    ['2026-07-07 09:45:00', Date.UTC(2026, 6, 7, 9, 45) / 1000],
    ['2026-07-07 23:59:59', Date.UTC(2026, 6, 7, 23, 59, 59) / 1000],
    ['2026-08-27 16:20:26.46941', Date.UTC(2026, 7, 27, 16, 20, 26) / 1000],
    ['2024-02-29 00:00:00', Date.UTC(2024, 1, 29) / 1000],
    ['1969-12-31 23:59:00', -60],
  ])('reads %j as UTC, without the fraction of a second', async (text, seconds) => {
    expect(await cell(text, (row) => row.time(1))).toBe(seconds);
  });

  it.each(['', '  '])('reads %j as absent', async (text) => {
    expect(await cell(text, (row) => row.time(1))).toBeNaN();
  });

  it.each([
    '2026-02-29 00:00:00',
    '2026-06-31 00:00:00',
    '2026-13-01 00:00:00',
    '2026-00-10 00:00:00',
    '0026-07-07 00:00:00',
    '2026-07-07 24:00:00',
    '2026-07-07 09:60:00',
    '2026-07-07 09:45:60',
    '2026-07-07 09:45',
    '2026-07-07T09:45:00',
    '2026-07-07 09:45:00Z',
    '2026/07/07 09:45:00',
    '2026-07-07 09.45.00',
    '07-07-2026 09:45:00',
    '2026-07-0x 09:45:00',
    'yesterday',
  ])('refuses %j', async (text) => {
    expect(await cell(text, (row) => row.time(1))).toBe('bad');
  });
});

describe('keys', () => {
  const keyOf = async (line: string, columns: number[]) =>
    (await rowsOf([`a\tb\tc\td\n${line}\n`], (row) => row.key(columns))).rows[0];

  it('tells rows apart by the named columns only', async () => {
    const key = await keyOf('1\t2\t3\t4', [0, 1, 3]);
    expect(await keyOf('1\t2\tother\t4', [0, 1, 3])).toBe(key);
    for (const line of ['x\t2\t3\t4', '1\tx\t3\t4', '1\t2\t3\tx']) {
      expect(await keyOf(line, [0, 1, 3]), line).not.toBe(key);
    }
  });

  it('keeps apart cells whose joined text is the same', async () => {
    expect(await keyOf('12\t3\tx\ty', [0, 1])).not.toBe(await keyOf('1\t23\tx\ty', [0, 1]));
    expect(await keyOf('12\tx\t3\ty', [0, 2])).not.toBe(await keyOf('1\tx\t23\ty', [0, 2]));
  });
});

describe('columns and required fields', () => {
  it('finds a column by name and names the one that is missing', () => {
    expect(findColumn(['a', 'Flow[MW]', 'b'], 'Flow[MW]')).toBe(1);
    expect(() => findColumn(['a', 'b'], 'Flow[MW]')).toThrow(FormatChangedError);
    expect(() => findColumn(['a', 'b'], 'Flow[MW]')).toThrow('The column "Flow[MW]" is missing.');
  });

  it('refuses a blank and lets zero through', () => {
    expect(required(0)).toBe(0);
    expect(required('0')).toBe('0');
    for (const blank of ['', Number.NaN]) expect(() => required(blank)).toThrow(BAD_ROW);
  });
});
