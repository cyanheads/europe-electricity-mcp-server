/**
 * @fileoverview Windows, buckets and local time over many dates and zones.
 * @module tests/fuzz/window
 */

import type { McpError } from '@cyanheads/mcp-ts-core/errors';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { AREAS } from '@/data/areas.generated.js';
import { monthsOf, parseWindow } from '@/services/time/window.js';
import { bucketEnd, bucketStart, formatLocal, startOfDay } from '@/services/time/zones.js';

const DAY = 86_400;
const ZONES = [...new Set(AREAS.flatMap(({ marketZone, timeZone }) => [marketZone, timeZone]))];
const FIRST = Date.UTC(2014, 0, 1) / 1000;
const LAST = Date.UTC(2027, 11, 31) / 1000;

const zone = fc.constantFrom(...ZONES);
const moment = fc.integer({ min: FIRST, max: LAST });
/** A date by its number of days since 1970. */
const dayNumber = fc.integer({ min: FIRST / DAY, max: LAST / DAY });
const dateOf = (day: number) => new Date(day * DAY * 1000).toISOString().slice(0, 10);
const read = (from: string, to: string, own: { maxDays?: number; zone: string }) =>
  parseWindow({ from, to }, { maxDays: 366, newestEnd: null, now: LAST, ...own });

describe('local time', () => {
  it('names the same moment when its text is read back', async () => {
    await fc.assert(
      fc.property(moment, zone, (sec, name) => {
        expect(Date.parse(formatLocal(sec, name)) / 1000).toBe(sec);
      }),
    );
  });

  it('agrees with the calendar of the runtime', async () => {
    await fc.assert(
      fc.property(moment, zone, (sec, name) => {
        const calendar = new Intl.DateTimeFormat('sv-SE', {
          dateStyle: 'short',
          timeStyle: 'medium',
          timeZone: name,
        });
        expect(formatLocal(sec, name).slice(0, 19).replace('T', ' ')).toBe(
          calendar.format(sec * 1000),
        );
      }),
    );
  });

  it('puts every moment in one bucket, whose end starts the next', async () => {
    const size = fc.constantFrom('hour', 'day', 'week', 'month');
    await fc.assert(
      fc.property(moment, zone, size, (sec, name, to) => {
        const start = bucketStart(sec, to, name);
        const end = bucketEnd(sec, to, name);
        expect(start).toBeLessThanOrEqual(sec);
        expect(end).toBeGreaterThan(sec);
        expect(bucketStart(end - 1, to, name)).toBe(start);
        expect(bucketStart(end, to, name)).toBe(end);
      }),
    );
  });
});

describe('windows', () => {
  it('of dates hold whole local days that follow each other', async () => {
    await fc.assert(
      fc.property(dayNumber, fc.integer({ min: 0, max: 365 }), zone, (first, more, name) => {
        const window = read(dateOf(first), dateOf(first + more), { zone: name });
        const next = read(dateOf(first + more + 1), dateOf(first + more + 1), { zone: name });
        expect(window?.from).toBe(startOfDay(dateOf(first), name));
        expect(next?.from).toBe(window?.to);
      }),
    );
  });

  it('that are too long come with two calls that work, start at the start and follow each other', async () => {
    await fc.assert(
      fc.property(dayNumber, fc.integer({ min: 92, max: 400 }), zone, (first, more, name) => {
        const own = { maxDays: 92, zone: name };
        let hint = '';
        try {
          read(dateOf(first), dateOf(first + more), own);
        } catch (error) {
          const { data = {} } = error as McpError;
          expect(data.reason).toBe('window_too_long');
          hint = (data.recovery as { hint: string }).hint;
        }
        const calls = [...hint.matchAll(/from (\S{10}) to (\S{10})/g)].map(
          ([, from = '', to = '']) => read(from, to, own),
        );
        expect(calls).toHaveLength(2);
        expect(calls[0]?.from).toBe(startOfDay(dateOf(first), name));
        expect(calls[1]?.from).toBe(calls[0]?.to);
      }),
    );
  });

  it('of any text are read or refused as invalid, and never fail otherwise', async () => {
    const typed = fc.oneof(
      fc.string(),
      fc.stringMatching(
        /^20[0-3]\d-[01]\d(-[0-3]\d([T ][0-2]\d:[0-6]\d(:[0-6]\d)?(Z|[+-]\d{2}(:?\d{2})?)?)?)?$/,
      ),
    );
    await fc.assert(
      fc.property(typed, typed, zone, (from, to, name) => {
        try {
          const window = read(from, to, { zone: name });
          expect(window && window.to > window.from).toBe(true);
          expect(window && window.from % 60 === 0 && window.to % 60 === 0).toBe(true);
        } catch (error) {
          expect(['invalid_window', 'window_too_long']).toContain((error as McpError).data?.reason);
        }
      }),
      { numRuns: 500 },
    );
  });

  it('touch the months from their first to their last second', async () => {
    await fc.assert(
      fc.property(moment, fc.integer({ min: 1, max: 400 * DAY }), (from, length) => {
        const months = monthsOf({ from, to: from + length });
        const monthOf = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 7);
        expect(months[0]).toBe(monthOf(from));
        expect(months.at(-1)).toBe(monthOf(from + length - 1));
        expect(months).toEqual([...new Set(months)].toSorted());
        const [a, b] = [new Date(`${months[0]}-01`), new Date(`${months.at(-1)}-01`)];
        const between =
          (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + b.getUTCMonth() - a.getUTCMonth();
        expect(months).toHaveLength(between + 1);
      }),
    );
  });
});
