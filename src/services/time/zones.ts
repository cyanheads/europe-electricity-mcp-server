/**
 * @fileoverview Local time without an `Intl` call per value (R4). Zones are IANA names; times are epoch seconds.
 *
 * A "local" number is what a clock in the zone shows, written as if it were UTC. Days and months are arithmetic on it.
 *
 * @module services/time/zones
 */

import type { Resolution } from '@/services/types.js';

const HOUR = 3600;
const DAY = 86_400;
/** No zone changes its clock and changes it back within a week. */
const PROBE_STEP = 7 * DAY;

/** One zone's offsets from UTC over one UTC year, in seconds. `first` holds until the first change. */
interface YearOffsets {
  changes: { at: number; offset: number }[];
  first: number;
}

const offsetTables = new Map<string, YearOffsets>();

/** What a clock in the zone shows at a moment. */
export function toLocal(sec: number, zone: string): number {
  return sec + offsetAt(sec, zone);
}

/**
 * The moment a clock in the zone shows `local`: the first one when the time comes twice. A time the clock skips gives the
 * moment that much after the jump, so `toLocal()` of the result differs from `local`.
 */
export function fromLocal(local: number, zone: string): number {
  const early = local - offsetAt(local - DAY, zone);
  if (toLocal(early, zone) === local) return early;
  const late = local - offsetAt(local + DAY, zone);
  return toLocal(late, zone) === local ? late : early;
}

/** Local midnight at the start of a date such as `2026-07-07`. */
export function startOfDay(date: string, zone: string): number {
  return fromLocal(Date.parse(`${date}T00:00:00Z`) / 1000, zone);
}

/** Local time with its offset: `2026-07-07T11:45:00+02:00`. The first ten characters are the local date. */
export function formatLocal(sec: number, zone: string): string {
  const offset = offsetAt(sec, zone);
  const minutes = Math.abs(offset) / 60;
  const twoDigits = (value: number) => String(Math.floor(value)).padStart(2, '0');
  const clock = new Date((sec + offset) * 1000).toISOString().slice(0, 19);
  return `${clock}${offset < 0 ? '-' : '+'}${twoDigits(minutes / 60)}:${twoDigits(minutes % 60)}`;
}

/** Start of the local hour, day, week or month holding a moment. `native` returns it unchanged. */
export function bucketStart(sec: number, to: Resolution, zone: string): number {
  if (to === 'native') return sec;
  const local = toLocal(sec, zone);
  // By the clock alone, the second of two equal hours would start with the first.
  if (to === 'hour') return sec - (local - floorTo(local, HOUR));
  return fromLocal(localBucket(local, to).start, zone);
}

/** End of that hour, day, week or month: the start of the next one. */
export function bucketEnd(sec: number, to: Exclude<Resolution, 'native'>, zone: string): number {
  if (to === 'hour') return bucketStart(sec, to, zone) + HOUR;
  return fromLocal(localBucket(toLocal(sec, zone), to).end, zone);
}

function localBucket(local: number, to: 'day' | 'week' | 'month'): { end: number; start: number } {
  const day = floorTo(local, DAY);
  if (to === 'day') return { start: day, end: day + DAY };
  const date = new Date(day * 1000);
  if (to === 'week') {
    const monday = day - ((date.getUTCDay() + 6) % 7) * DAY;
    return { start: monday, end: monday + 7 * DAY };
  }
  const firstOf = (month: number) => Date.UTC(date.getUTCFullYear(), month) / 1000;
  return { start: firstOf(date.getUTCMonth()), end: firstOf(date.getUTCMonth() + 1) };
}

const floorTo = (value: number, step: number): number => Math.floor(value / step) * step;

function offsetAt(sec: number, zone: string): number {
  const year = new Date(sec * 1000).getUTCFullYear();
  const key = `${zone} ${year}`;
  let table = offsetTables.get(key);
  if (!table) {
    table = readOffsets(zone, year);
    offsetTables.set(key, table);
  }
  let { first: offset } = table;
  for (const change of table.changes) {
    if (change.at > sec) break;
    offset = change.offset;
  }
  return offset;
}

/** Probes the year week by week and narrows each change down to the second. */
function readOffsets(zone: string, year: number): YearOffsets {
  const format = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' });
  const offsetOf = (sec: number): number => {
    const text = format.format(sec * 1000);
    const parts = /GMT(?:([+-])(\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(text);
    if (!parts) throw new Error(`No offset for ${zone} in "${text}"`);
    const [, sign, hours = 0, minutes = 0, seconds = 0] = parts;
    const size = Number(hours) * HOUR + Number(minutes) * 60 + Number(seconds);
    return sign === '-' ? -size : size;
  };

  const start = Date.UTC(year, 0) / 1000;
  const end = Date.UTC(year + 1, 0) / 1000;
  const first = offsetOf(start);
  const changes: YearOffsets['changes'] = [];
  let before = first;
  for (let from = start; from < end; from += PROBE_STEP) {
    const to = Math.min(from + PROBE_STEP, end - 1);
    const after = offsetOf(to);
    if (after === before) continue;
    let [low, high] = [from, to];
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2);
      if (offsetOf(middle) === before) low = middle;
      else high = middle;
    }
    changes.push({ at: high, offset: after });
    before = after;
  }
  return { first, changes };
}
