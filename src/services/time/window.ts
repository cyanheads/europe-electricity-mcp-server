/**
 * @fileoverview Reads `from` and `to` into a span of time, and lists the monthly files a span needs (R5).
 * @module services/time/window
 */

import { validationError } from '@cyanheads/mcp-ts-core/errors';
import { bucketEnd, bucketStart, formatLocal, fromLocal, toLocal } from '@/services/time/zones.js';
import type { Span } from '@/services/types.js';

const DAY = 86_400;
const RELATIVE_DAYS: ReadonlyMap<string, number> = new Map([
  ['yesterday', -1],
  ['today', 0],
  ['tomorrow', 1],
]);
const DATE_OR_MONTH = /^(?:19|20)\d{2}-\d{2}(-\d{2})?$/;
const TIMESTAMP =
  /^((?:19|20)\d{2}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2}(?:\.\d+)?))? ?(?:(Z)|([+-])(\d{2}):?(\d{2})?)?$/i;

/**
 * The window a caller asked for in one area's clock, or null when both bounds are missing and the tool's default applies.
 * `newestEnd` is where a window without `to` stops. When `from` isn't before it, the window runs to now or to the end of the
 * day or month `from` names, whichever is later, but no longer than `maxDays`, so that coverage can say why it is empty.
 * `maxDays` counts local days.
 * Seconds widen the window to whole minutes. Fails as `invalid_window` or `window_too_long`.
 */
export function parseWindow(
  input: { from?: string | undefined; to?: string | undefined },
  opts: { maxDays: number; newestEnd: number | null; now: number; zone: string },
): Span | null {
  const first = input.from === undefined ? undefined : readBound('from', input.from, opts);
  const last = input.to === undefined ? undefined : readBound('to', input.to, opts);

  let window: Span;
  if (first && last) window = { from: first.from, to: last.to };
  else if (first) window = { from: first.from, to: openEnd(first, opts) };
  else if (last) window = { from: openStart(last, opts.zone), to: last.to };
  else return null;

  if (window.from >= window.to) {
    throw validationError(
      `The window has to start before it ends, but from is ${input.from} and to is ${input.to}.`,
      {
        reason: 'invalid_window',
        // Both name the same moment. A day and the day before it also end where they start, but name two.
        ...(first?.to === last?.from && {
          recovery: {
            hint: 'For the interval at one moment, pass that moment as from and one 15 minutes or an hour later as to.',
          },
        }),
      },
    );
  }
  checkLength(window, opts);
  return window;
}

/** The UTC months a span touches, oldest first: `2026-06`, `2026-07`. */
export function monthsOf(span: Span): string[] {
  const months: string[] = [];
  const first = new Date(span.from * 1000);
  for (let month = first.getUTCMonth(); ; month++) {
    const start = Date.UTC(first.getUTCFullYear(), month);
    if (start >= span.to * 1000) return months;
    months.push(new Date(start).toISOString().slice(0, 7));
  }
}

/** Whether a bound is the word for the current time. */
export function isNow(text: string): boolean {
  return text.toLowerCase() === 'now';
}

/** What one bound names: a whole day or month, or a moment, whose `from` and `to` are the same. */
function readBound(
  name: 'from' | 'to',
  text: string,
  { now, zone }: { now: number; zone: string },
): Span {
  const invalid = (problem: string) =>
    validationError(`${name} is "${text}", ${problem}.`, { reason: 'invalid_window' });
  const value = text.trim();
  if (isNow(value)) {
    // The current minute is inside the window, whichever end it is.
    const minute = Math.floor(now / 60) * 60;
    const moment = name === 'to' ? minute + 60 : minute;
    return { from: moment, to: moment };
  }

  const relative = RELATIVE_DAYS.get(value.toLowerCase());
  if (relative !== undefined) {
    const today = Math.floor(toLocal(now, zone) / DAY);
    return wholeDay(fromLocal((today + relative) * DAY, zone), zone);
  }

  const date = DATE_OR_MONTH.exec(value);
  if (date) {
    const isDay = date[1] !== undefined;
    const local = localSeconds(isDay ? value : `${value}-01`, '00:00');
    if (local === undefined) throw invalid("which isn't in the calendar");
    const start = fromLocal(local, zone);
    return isDay ? wholeDay(start, zone) : { from: start, to: bucketEnd(start, 'month', zone) };
  }

  const timestamp = TIMESTAMP.exec(value);
  if (!timestamp) {
    throw invalid(
      "which isn't a date (2026-07-07), a month (2026-07), a timestamp (2026-07-07T13:00+02:00), today, yesterday, tomorrow or now",
    );
  }
  const [, day = '', time = '', seconds = '0', utc, sign, hours = '0', minutes = '0'] = timestamp;
  let local = localSeconds(day, time);
  const offset = (Number(hours) * 60 + Number(minutes)) * 60;
  if (
    local === undefined ||
    Number(seconds.slice(0, 2)) > 59 ||
    Number(minutes) > 59 ||
    offset > 14 * 3600
  ) {
    throw invalid("which isn't a time that exists");
  }
  if (name === 'to' && /[1-9]/.test(seconds)) local += 60;
  let moment = sign === '-' ? local + offset : local - offset;
  if (!utc && !sign) {
    moment = fromLocal(local, zone);
    if (toLocal(moment, zone) !== local) {
      throw invalid(`a time the clock skips in ${zone} when it goes forward`);
    }
  }
  return { from: moment, to: moment };
}

const wholeDay = (sec: number, zone: string): Span => ({
  from: bucketStart(sec, 'day', zone),
  to: bucketEnd(sec, 'day', zone),
});

/** A date and an `HH:MM` as if in UTC. Undefined for a day or time that doesn't exist, which `Date` would move on. */
function localSeconds(date: string, time: string): number | undefined {
  const parsed = new Date(`${date}T${time}:00Z`);
  const exists =
    !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(`${date}T${time}`);
  return exists ? parsed.getTime() / 1000 : undefined;
}

const wholeMinute = (sec: number): number => Math.ceil(sec / 60) * 60;

/** End of a window that has only a start. */
function openEnd(
  first: Span,
  {
    maxDays,
    newestEnd,
    now,
    zone,
  }: { maxDays: number; newestEnd: number | null; now: number; zone: string },
): number {
  if (newestEnd !== null && newestEnd > first.from) return wholeMinute(newestEnd);
  const longest = fromLocal(toLocal(first.from, zone) + maxDays * DAY, zone);
  return Math.min(
    longest,
    Math.max(wholeMinute(now), bucketEnd(first.from, 'day', zone), first.to),
  );
}

/** Start of a window that has only an end: the day or month it names, or the day a timestamp cuts off. */
function openStart(last: Span, zone: string): number {
  return last.from < last.to ? last.from : bucketStart(last.to - 1, 'day', zone);
}

function checkLength(window: Span, { maxDays, zone }: { maxDays: number; zone: string }): void {
  const start = toLocal(window.from, zone);
  const end = toLocal(window.to, zone);
  if (end - start <= maxDays * DAY) return;

  const cut = (parts: number) =>
    Math.min(fromLocal(start + parts * maxDays * DAY, zone), window.to);
  const ranges = [
    { from: window.from, to: cut(1) },
    { from: cut(1), to: cut(2) },
  ].map((range) => describe(range, zone));
  throw validationError(
    `The window ${describe(window, zone)} is ${Math.ceil((end - start) / DAY)} days long. One call reads at most ${maxDays}.`,
    {
      reason: 'window_too_long',
      recovery: {
        hint: `Split the window into consecutive calls of at most ${maxDays} days. The first two are ${ranges.join(', then ')}.`,
      },
    },
  );
}

/** A window as arguments that name it: dates when it holds whole days, otherwise timestamps. */
function describe({ from, to }: Span, zone: string): string {
  const start = toLocal(from, zone);
  const end = toLocal(to, zone);
  if (start % DAY === 0 && end % DAY === 0) {
    const dateOf = (local: number) => new Date(local * 1000).toISOString().slice(0, 10);
    return `from ${dateOf(start)} to ${dateOf(end - DAY)}`;
  }
  return `from ${formatLocal(from, zone)} to ${formatLocal(to, zone)}`;
}
