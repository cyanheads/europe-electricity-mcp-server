/**
 * @fileoverview Byte-level parser for the platform's tab-separated files: UTF-8, CRLF, no quoting.
 * @module services/cache/tsv
 */

const TAB = 0x09;
const LF = 0x0a;
const CR = 0x0d;
const SPACE = 0x20;
const DASH = 0x2d;
const POINT = 0x2e;
const ZERO = 0x30;
const COLON = 0x3a;

const DAY_MS = 86_400_000;
const DAY_SECONDS = 86_400;

/** Length of `2026-07-07 09:45:00`, which some columns follow with a fraction. */
const TIME_BYTES = 19;

/** A number of this many digits is exact as an integer, and so is the power of ten that places its point. */
const EXACT_DIGITS = 15;

const NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i;

/** The file no longer has the shape this version reads. The message says what is wrong. */
export class FormatChangedError extends Error {
  override name = 'FormatChangedError';
}

/**
 * Thrown while a row is read, to skip it and count it as bad. Throw it before keeping anything of the row. It is one shared
 * object, because a stack trace for each row of a file with millions of them is slow.
 */
export const BAD_ROW = new Error('Unreadable row');

/** One row, valid only until the next is read. `column` is an index from the header. */
export interface TsvRow {
  /** The bytes of the columns, as a key for a `Map`. Cheaper than their text, above all for neighbours in order. */
  key(columns: readonly number[]): string;
  /** NaN when blank. Anything that isn't a decimal number makes the row bad. */
  number(column: number): number;
  /** Without the spaces around it. */
  text(column: number): string;
  /** Epoch seconds, NaN when blank. Anything that isn't a UTC time makes the row bad. */
  time(column: number): number;
}

/**
 * Calls `onHeader` once with the trimmed column names, then the function it returns for every row. A row is bad when it has
 * more or fewer columns than the header, or when that function throws `BAD_ROW`; `rows` counts the others.
 */
export async function readTsv(
  chunks: AsyncIterable<Uint8Array>,
  onHeader: (columns: string[]) => (row: TsvRow) => void,
): Promise<{ badRows: number; rows: number }> {
  const counts = { badRows: 0, rows: 0 };
  let readRows: ((bytes: Buffer, from: number) => number) | undefined;

  /** Reads the whole lines and returns what follows the last of them. */
  const take = (bytes: Buffer): Buffer => {
    let from = 0;
    if (!readRows) {
      const end = bytes.indexOf(LF);
      if (end < 0) return bytes;
      const header = bytes.toString('utf8', 0, end);
      // Trimming takes a byte order mark off the first name too.
      const columns = header.split('\t').map((name) => name.trim());
      readRows = rowReader(columns.length, onHeader(columns), counts);
      from = end + 1;
    }
    return bytes.subarray(readRows(bytes, from));
  };

  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of chunks) rest = take(Buffer.concat([rest, chunk]));
  take(Buffer.concat([rest, Buffer.of(LF)]));
  return counts;
}

/** The index of a column. Throws a `FormatChangedError` naming one that isn't there. */
export function findColumn(columns: readonly string[], name: string): number {
  const index = columns.indexOf(name);
  if (index < 0) throw new FormatChangedError(`The column "${name}" is missing.`);
  return index;
}

/** Passes on a field its row is useless without; a blank one makes the row bad. */
export function required<T extends number | string>(value: T): T {
  if (value === '' || Number.isNaN(value)) throw BAD_ROW;
  return value;
}

/** Returns a function that reads the rows from an offset on, and returns where the first unfinished one starts. */
function rowReader(
  width: number,
  onRow: (row: TsvRow) => void,
  counts: { badRows: number; rows: number },
): (bytes: Buffer, from: number) => number {
  const row = new Row(width);
  const { bounds } = row;
  return (bytes, from) => {
    row.bytes = bytes;
    let start = from;
    let column = 0;
    bounds[0] = from;
    for (let at = from; at < bytes.length; at++) {
      const byte = bytes[at] as number;
      if (byte > CR) continue;
      if (byte === TAB) {
        // Past the last column these writes do nothing, and the count below makes the row bad.
        bounds[2 * column + 1] = at;
        column++;
        bounds[2 * column] = at + 1;
      } else if (byte === LF) {
        const end = at > start && bytes[at - 1] === CR ? at - 1 : at;
        bounds[2 * column + 1] = end;
        if (end > start) {
          try {
            if (column + 1 !== width) throw BAD_ROW;
            onRow(row);
            counts.rows++;
          } catch (error) {
            if (error !== BAD_ROW) throw error;
            counts.badRows++;
          }
        }
        start = at + 1;
        column = 0;
        bounds[0] = start;
      }
    }
    return start;
  };
}

/** The one row object of a file, moved from line to line. */
class Row implements TsvRow {
  /** Where each column starts and ends in `bytes`, in pairs. */
  readonly bounds: Int32Array;
  bytes: Buffer = Buffer.alloc(0);
  /** UTC days since 1970, by the date as a number such as 20260707. */
  readonly #days = new Map<number, number>();

  constructor(width: number) {
    this.bounds = new Int32Array(2 * width);
  }

  key(columns: readonly number[]): string {
    let key = '';
    for (let i = 0; i < columns.length; ) {
      const first = columns[i] as number;
      let last = first;
      while (columns[++i] === last + 1) last++;
      key += `${this.bytes.toString('latin1', this.#start(first), this.#end(last))}\t`;
    }
    return key;
  }

  number(column: number): number {
    const { bytes } = this;
    const end = this.#end(column);
    let at = this.#start(column);
    if (at === end) return Number.NaN;
    const negative = bytes[at] === DASH;
    if (negative) at++;
    let digits = 0;
    let value = 0;
    let scale = 0;
    for (; at < end; at++) {
      const byte = bytes[at] as number;
      const digit = byte - ZERO;
      if (digit >= 0 && digit <= 9 && digits < EXACT_DIGITS) {
        value = value * 10 + digit;
        scale *= 10;
        digits++;
      } else if (byte === POINT && scale === 0) {
        scale = 1;
      } else {
        return this.#unusualNumber(column);
      }
    }
    if (digits === 0) return this.#unusualNumber(column);
    // Dividing two exact numbers rounds once, so this is the double `Number(text)` gives.
    const size = scale > 1 ? value / scale : value;
    return negative ? 0 - size : size;
  }

  text(column: number): string {
    return this.bytes.toString('utf8', this.#start(column), this.#end(column)).trim();
  }

  time(column: number): number {
    const { bytes } = this;
    const at = this.#start(column);
    const length = this.#end(column) - at;
    if (length === 0) return Number.NaN;
    const wellFormed =
      length >= TIME_BYTES &&
      bytes[at + 4] === DASH &&
      bytes[at + 7] === DASH &&
      bytes[at + 10] === SPACE &&
      bytes[at + 13] === COLON &&
      bytes[at + 16] === COLON &&
      (length === TIME_BYTES || bytes[at + TIME_BYTES] === POINT);
    if (!wellFormed) {
      if (this.text(column) === '') return Number.NaN;
      throw BAD_ROW;
    }
    const day = this.#day(this.#digits(at, 4), this.#digits(at + 5, 2), this.#digits(at + 8, 2));
    const hours = this.#digits(at + 11, 2);
    const minutes = this.#digits(at + 14, 2);
    const seconds = this.#digits(at + 17, 2);
    if (hours > 23 || minutes > 59 || seconds > 59) throw BAD_ROW;
    return day * DAY_SECONDS + hours * 3600 + minutes * 60 + seconds;
  }

  #start(column: number): number {
    return this.bounds[2 * column] as number;
  }

  #end(column: number): number {
    return this.bounds[2 * column + 1] as number;
  }

  #digits(from: number, count: number): number {
    let value = 0;
    for (let at = from; at < from + count; at++) {
      const digit = (this.bytes[at] as number) - ZERO;
      if (digit < 0 || digit > 9) throw BAD_ROW;
      value = value * 10 + digit;
    }
    return value;
  }

  #day(year: number, month: number, dayOfMonth: number): number {
    const written = year * 10_000 + month * 100 + dayOfMonth;
    let day = this.#days.get(written);
    if (day === undefined) {
      const date = new Date(Date.UTC(year, month - 1, dayOfMonth));
      // `Date.UTC` reads 31 June as 1 July, and the year 26 as 1926.
      const read =
        date.getUTCFullYear() * 10_000 + (date.getUTCMonth() + 1) * 100 + date.getUTCDate();
      if (read !== written) throw BAD_ROW;
      day = date.getTime() / DAY_MS;
      this.#days.set(written, day);
    }
    return day;
  }

  /** Blank after all, longer than 15 digits, or with an exponent. */
  #unusualNumber(column: number): number {
    const text = this.text(column);
    if (text === '') return Number.NaN;
    const value = Number(text);
    if (!NUMBER.test(text) || !Number.isFinite(value)) throw BAD_ROW;
    return value;
  }
}
