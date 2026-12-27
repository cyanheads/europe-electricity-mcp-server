/**
 * @fileoverview What `from` and `to` mean: every form a bound can take, open windows, and the longest one.
 * @module tests/services/time/window
 */

import type { McpError } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import { monthsOf, parseWindow } from '@/services/time/window.js';
import { sec } from '../series/series-of.js';

const BRUSSELS = 'Europe/Brussels';
const NOW = sec('2026-12-23T10:20:30Z');
const NEWEST = sec('2026-12-24T23:00Z');

interface Asked {
  from?: string;
  to?: string;
}
function read(
  asked: Asked,
  over: Partial<{ maxDays: number; newestEnd: number | null; now: number; zone: string }> = {},
) {
  return parseWindow(asked, {
    maxDays: 366,
    newestEnd: NEWEST,
    now: NOW,
    zone: BRUSSELS,
    ...over,
  });
}
const iso = (at: number) => new Date(at * 1000).toISOString().replace(':00.000Z', 'Z');
function readIso(...args: Parameters<typeof read>) {
  const window = read(...args);
  return window && [iso(window.from), iso(window.to)];
}
function failure(...args: Parameters<typeof read>): {
  hint: string;
  message: string;
  reason: unknown;
} {
  try {
    read(...args);
  } catch (error) {
    const { data, message } = error as McpError;
    const { hint = '' } = (data?.recovery ?? {}) as { hint?: string };
    return { hint, message, reason: data?.reason };
  }
  throw new Error('The window was accepted');
}

describe('a window with both bounds', () => {
  it.each([
    ['a day', '2026-07-07', '2026-07-07', '2026-07-06T22:00Z', '2026-07-07T22:00Z'],
    ['two days', '2026-07-07', '2026-07-08', '2026-07-06T22:00Z', '2026-07-08T22:00Z'],
    ['the 23-hour day', '2026-03-29', '2026-03-29', '2026-03-28T23:00Z', '2026-03-29T22:00Z'],
    ['the 25-hour day', '2026-10-25', '2026-10-25', '2026-10-24T22:00Z', '2026-10-25T23:00Z'],
    ['a month', '2026-10', '2026-10', '2026-09-30T22:00Z', '2026-10-31T23:00Z'],
    ['a leap February', '2024-02', '2024-02', '2024-01-31T23:00Z', '2024-02-29T23:00Z'],
    ['a month to a day', '2026-06', '2026-07-02', '2026-05-31T22:00Z', '2026-07-02T22:00Z'],
    ['yesterday', 'yesterday', 'yesterday', '2026-12-21T23:00Z', '2026-12-22T23:00Z'],
    ['today', 'today', 'today', '2026-12-22T23:00Z', '2026-12-23T23:00Z'],
    ['tomorrow', 'tomorrow', 'tomorrow', '2026-12-23T23:00Z', '2026-12-24T23:00Z'],
    [
      'words in capitals and spaces',
      ' Yesterday',
      'TODAY ',
      '2026-12-21T23:00Z',
      '2026-12-23T23:00Z',
    ],
    // The clock stands at 10:20:30.
    ['the time up to now', 'today', 'Now', '2026-12-22T23:00Z', '2026-12-23T10:21Z'],
    ['the current minute', 'now', 'now', '2026-12-23T10:20Z', '2026-12-23T10:21Z'],
    ['the time from now', 'now', 'tomorrow', '2026-12-23T10:20Z', '2026-12-24T23:00Z'],
  ])('reads %s', (_, from, to, start, end) => {
    expect(readIso({ from, to })).toEqual([start, end]);
  });

  it('reads now as the whole minute also when one has just begun', () => {
    const now = sec('2026-12-23T10:20Z');
    expect(readIso({ from: 'now', to: 'now' }, { now })).toEqual([
      '2026-12-23T10:20Z',
      '2026-12-23T10:21Z',
    ]);
  });

  it.each([
    ['UTC', '2026-07-07T13:00Z', '2026-07-07T13:00Z'],
    ['an offset', '2026-07-07T13:00+02:00', '2026-07-07T11:00Z'],
    ['an offset without a colon', '2026-07-07T13:00+0200', '2026-07-07T11:00Z'],
    ['an offset in hours', '2026-07-07T13:00-05', '2026-07-07T18:00Z'],
    ['an offset with half an hour', '2026-07-07T13:00+05:30', '2026-07-07T07:30Z'],
    ['the largest offset', '2026-07-07T13:00+14:00', '2026-07-06T23:00Z'],
    ['no offset, in summer', '2026-07-07T13:00', '2026-07-07T11:00Z'],
    ['no offset, in winter', '2026-12-07T13:00', '2026-12-07T12:00Z'],
    ['a space in place of T', '2026-07-07 13:00', '2026-07-07T11:00Z'],
    ['a space before the offset', '2026-07-07 13:00 +02:00', '2026-07-07T11:00Z'],
    ['small letters', '2026-07-07t13:00z', '2026-07-07T13:00Z'],
    ['seconds and their fraction', '2026-07-07T13:00:00.000Z', '2026-07-07T13:00Z'],
  ])('reads a timestamp with %s', (_, from, start) => {
    expect(readIso({ from, to: '2026-12-08' })?.[0]).toBe(start);
  });

  it('widens seconds to whole minutes on both sides', () => {
    expect(readIso({ from: '2026-07-07T13:00:59Z', to: '2026-07-07T14:59:01Z' })).toEqual([
      '2026-07-07T13:00Z',
      '2026-07-07T15:00Z',
    ]);
  });

  it.each([
    ['00.000', '14:59'],
    ['00.001', '15:00'],
    ['00.000000001', '15:00'],
    ['59.999', '15:00'],
  ])('includes the last partial minute for %s seconds', (seconds, end) => {
    expect(
      readIso({ from: '2026-07-07T13:00:00.001Z', to: `2026-07-07T16:59:${seconds}+02:00` }),
    ).toEqual(['2026-07-07T13:00Z', `2026-07-07T${end}Z`]);
  });

  it('takes the first of a clock time that comes twice, and either one by its offset', () => {
    const from = (text: string) => readIso({ from: text, to: '2026-10-26' })?.[0];
    expect(from('2026-10-25T02:30')).toBe('2026-10-25T00:30Z');
    expect(from('2026-10-25T02:30+02:00')).toBe('2026-10-25T00:30Z');
    expect(from('2026-10-25T02:30+01:00')).toBe('2026-10-25T01:30Z');
  });

  it('refuses a clock time that is skipped, and names the zone', () => {
    const { message, reason } = failure({ from: '2026-03-29T02:30', to: '2026-03-29' });
    expect(reason).toBe('invalid_window');
    expect(message).toContain('from is "2026-03-29T02:30"');
    expect(message).toContain('skips in Europe/Brussels');
    expect(readIso({ from: '2026-03-29T03:00', to: '2026-03-29' })?.[0]).toBe('2026-03-29T01:00Z');
    expect(readIso({ from: '2026-03-29T02:30', to: '2026-03-29' }, { zone: 'UTC' })?.[0]).toBe(
      '2026-03-29T02:30Z',
    );
  });

  it.each([
    [BRUSSELS, '2026-07-06T22:00Z'],
    ['Europe/London', '2026-07-06T23:00Z'],
    ['Europe/Kyiv', '2026-07-06T21:00Z'],
    ['Europe/Chisinau', '2026-07-06T21:00Z'],
    ['Asia/Nicosia', '2026-07-06T21:00Z'],
  ])('starts a date at midnight in %s', (zone, start) => {
    expect(readIso({ from: '2026-07-07', to: '2026-07-07' }, { zone })?.[0]).toBe(start);
  });

  it('takes today from the clock of the zone, not from UTC', () => {
    const now = sec('2026-07-07T22:30Z');
    expect(readIso({ from: 'today', to: 'today' }, { now })?.[0]).toBe('2026-07-07T22:00Z');
    expect(readIso({ from: 'today', to: 'today' }, { now, zone: 'Europe/London' })?.[0]).toBe(
      '2026-07-06T23:00Z',
    );
  });
});

describe('a bound that cannot be read', () => {
  it.each(['2026-02-30', '2026-02-29', '2026-06-31', '2026-13', '2026-00', '2026-07-00'])(
    "says that %s isn't in the calendar",
    (from) => {
      const { message, reason } = failure({ from, to: '2026-12-31' });
      expect(reason).toBe('invalid_window');
      expect(message).toBe(`from is "${from}", which isn't in the calendar.`);
    },
  );

  it.each([
    '2026-07-07T24:00',
    '2026-07-07T13:60',
    '2026-07-07T13:00:60',
    '2026-02-30T13:00Z',
    '2026-07-07T13:00+14:01',
    '2026-07-07T13:00+02:60',
  ])("says that %s isn't a time that exists", (to) => {
    const { message, reason } = failure({ from: '2026-01-01', to });
    expect(reason).toBe('invalid_window');
    expect(message).toBe(`to is "${to}", which isn't a time that exists.`);
  });

  it.each([
    '07.07.2026',
    '7/7/2026',
    '2026-7-7',
    '2026',
    '2026-07-07Z',
    '2026–07–07',
    '2026-07-07T13:00−02:00',
    'last week',
    '1999-1-1',
    '2126-07-07',
    '',
  ])('names the forms that work when given "%s"', (from) => {
    const { message, reason } = failure({ from, to: '2026-12-31' });
    expect(reason).toBe('invalid_window');
    expect(message).toContain(`from is "${from}"`);
    expect(message).toContain(
      'a date (2026-07-07), a month (2026-07), a timestamp (2026-07-07T13:00+02:00), today, yesterday, tomorrow or now',
    );
  });

  it.each([
    ['an end before the start', { from: '2026-07-08', to: '2026-07-07' }],
    ['an end at the start', { from: '2026-07-07T13:00Z', to: '2026-07-07T15:00+02:00' }],
  ])('refuses %s and repeats both', (_, asked) => {
    const { message, reason } = failure(asked);
    expect(reason).toBe('invalid_window');
    expect(message).toContain(`from is ${asked.from} and to is ${asked.to}`);
  });

  it('says how to read one moment when both ends are the same', () => {
    const moment = '2026-07-07T13:00Z';
    expect(failure({ from: moment, to: moment }).hint).toBe(
      'For the interval at one moment, pass that moment as from and one 15 minutes or an hour later as to.',
    );
    expect(failure({ from: '2026-07-08', to: '2026-07-07' }).hint).toBe('');
  });
});

describe('an open window', () => {
  it('is left to the tool when both bounds are missing', () => {
    expect(read({})).toBeNull();
  });

  it.each([
    ['2026-12-20', '2026-12-19T23:00Z'],
    ['2026-12', '2026-11-30T23:00Z'],
    ['2026-12-20T06:00Z', '2026-12-20T06:00Z'],
  ])('runs from %s to the newest published value', (from, start) => {
    expect(readIso({ from })).toEqual([start, '2026-12-24T23:00Z']);
  });

  it('ends at a whole minute', () => {
    const newestEnd = sec('2026-12-24T11:59:01Z');
    expect(readIso({ from: '2026-12-24' }, { newestEnd })?.[1]).toBe('2026-12-24T12:00Z');
  });

  it.each([
    ['now, when nothing newer is known', '2026-12-20', null, '2026-12-23T10:21Z'],
    ['now, past the newest value', '2026-12-20', '2026-12-19T23:00Z', '2026-12-23T10:21Z'],
    ['the end of the day it names', '2026-12-23', null, '2026-12-23T23:00Z'],
    ['the end of a future day', '2026-12-30', '2026-12-24T23:00Z', '2026-12-30T23:00Z'],
    ['the end of a future month', '2027-01', '2026-12-24T23:00Z', '2027-01-31T23:00Z'],
    ['the end of the day of a timestamp', '2026-12-30T06:00Z', null, '2026-12-30T23:00Z'],
  ])('with only a start stops at %s', (_, from, newest, end) => {
    const newestEnd = newest === null ? null : sec(newest);
    expect(readIso({ from }, { newestEnd })?.[1]).toBe(end);
  });

  it('is cut to the longest window when its start lies past the newest value', () => {
    expect(readIso({ from: '2025-01-01' }, { newestEnd: null, maxDays: 92 })).toEqual([
      '2024-12-31T23:00Z',
      '2025-04-02T22:00Z',
    ]);
  });

  it('is refused rather than cut when there are values beyond the longest window', () => {
    expect(failure({ from: '2026-01-01' }, { maxDays: 92 })).toMatchObject({
      reason: 'window_too_long',
      hint: expect.stringContaining('from 2026-01-01 to 2026-04-02, then from 2026-04-03 to'),
    });
  });

  it.each([
    ['a day', '2026-07-07', '2026-07-06T22:00Z', '2026-07-07T22:00Z'],
    ['a month', '2026-02', '2026-01-31T23:00Z', '2026-02-28T23:00Z'],
    ['today', 'today', '2026-12-22T23:00Z', '2026-12-23T23:00Z'],
    ['the day a timestamp cuts', '2026-07-07T13:00Z', '2026-07-06T22:00Z', '2026-07-07T13:00Z'],
    ['the day before a midnight', '2026-07-08T00:00', '2026-07-06T22:00Z', '2026-07-07T22:00Z'],
  ])('with only an end reads %s', (_, to, start, end) => {
    expect(readIso({ to })).toEqual([start, end]);
  });
});

describe('the longest window', () => {
  it.each([
    ['92 days', 92, '2026-07-01', '2026-09-30'],
    ['92 days with the 25-hour day', 92, '2026-08-01', '2026-10-31'],
    ['a leap year', 366, '2024-01-01', '2024-12-31'],
    ['92 days between two moments', 92, '2026-07-01T06:00', '2026-10-01T06:00'],
  ])('can be %s', (_, maxDays, from, to) => {
    expect(read({ from, to }, { maxDays })).not.toBeNull();
  });

  it('is refused one day later, in words that name the length and the limit', () => {
    const { hint, message, reason } = failure(
      { from: '2026-07-01', to: '2026-10-01' },
      { maxDays: 92 },
    );
    expect(reason).toBe('window_too_long');
    expect(message).toBe(
      'The window from 2026-07-01 to 2026-10-01 is 93 days long. One call reads at most 92.',
    );
    expect(hint).toBe(
      'Split the window into consecutive calls of at most 92 days. The first two are from 2026-07-01 to 2026-09-30, then from 2026-10-01 to 2026-10-01.',
    );
  });

  it('is refused one minute later between two moments', () => {
    const { hint, message } = failure(
      { from: '2026-07-01T06:00', to: '2026-10-01T06:01' },
      { maxDays: 92 },
    );
    expect(message).toContain('is 93 days long');
    expect(hint).toContain(
      'from 2026-07-01T06:00:00+02:00 to 2026-10-01T06:00:00+02:00, then from 2026-10-01T06:00:00+02:00 to 2026-10-01T06:01:00+02:00',
    );
  });

  it.each([
    ['dates', '2026-01-15', '2026-12-20', BRUSSELS],
    ['months', '2025-12', '2026-11', 'Europe/London'],
    ['moments', '2026-02-10T05:15', '2026-12-01T17:45', 'Europe/Kyiv'],
    ['a moment and a date', '2026-10-25T03:30+01:00', '2027-06-30', BRUSSELS],
    ['the second of two equal hours', '2026-10-25T02:30+01:00', '2027-06-30', BRUSSELS],
  ])('is split into calls that work and follow each other, for %s', (_, from, to, zone) => {
    const { hint } = failure({ from, to }, { maxDays: 92, zone });
    const calls = [...hint.matchAll(/from (\S+) to ([^\s,]+?)(?=[,.]?(?:\s|$))/g)];
    const [first, second] = calls.map(([, start = '', end = '']) =>
      read({ from: start, to: end }, { maxDays: 92, zone }),
    );
    expect(calls).toHaveLength(2);
    expect(first?.from).toBe(read({ from, to }, { zone })?.from);
    expect(second?.from).toBe(first?.to);
    expect((second?.to ?? 0) - (second?.from ?? 0)).toBeGreaterThan(91 * 86_400);
  });
});

describe('monthsOf', () => {
  it.each([
    ['a day inside a month', '2026-07-06T22:00Z', '2026-07-07T22:00Z', ['2026-07']],
    ['the 1st in local time', '2026-06-30T22:00Z', '2026-07-01T22:00Z', ['2026-06', '2026-07']],
    ['a UTC month', '2026-07-01T00:00Z', '2026-08-01T00:00Z', ['2026-07']],
    [
      'a UTC month and one minute',
      '2026-07-01T00:00Z',
      '2026-08-01T00:01Z',
      ['2026-07', '2026-08'],
    ],
    [
      'a turn of the year',
      '2025-11-30T23:00Z',
      '2026-01-31T23:00Z',
      ['2025-11', '2025-12', '2026-01'],
    ],
  ])('lists the files of %s', (_, from, to, months) => {
    expect(monthsOf({ from: sec(from), to: sec(to) })).toEqual(months);
  });
});
