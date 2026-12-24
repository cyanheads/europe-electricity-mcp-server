/**
 * @fileoverview Local days, weeks and months as buckets, and local time in text.
 * @module tests/services/time/zones
 */

import { describe, expect, it } from 'vitest';
import {
  bucketEnd,
  bucketStart,
  formatLocal,
  fromLocal,
  startOfDay,
  toLocal,
} from '@/services/time/zones.js';
import { sec } from '../series/series-of.js';

const BRUSSELS = 'Europe/Brussels';
const iso = (at: number) => new Date(at * 1000).toISOString().replace(':00.000Z', 'Z');

describe('startOfDay', () => {
  it.each([
    ['2026-03-28', BRUSSELS, 24],
    ['2026-03-29', BRUSSELS, 23],
    ['2026-03-30', BRUSSELS, 24],
    ['2026-10-24', BRUSSELS, 24],
    ['2026-10-25', BRUSSELS, 25],
    ['2026-10-26', BRUSSELS, 24],
    ['2026-03-29', 'Europe/London', 23],
    ['2026-10-25', 'Europe/London', 25],
    ['2026-03-29', 'Europe/Kyiv', 23],
    ['2026-10-25', 'Europe/Chisinau', 25],
    ['2026-10-25', 'Asia/Nicosia', 25],
    ['2026-03-29', 'Atlantic/Reykjavik', 24],
    ['2026-10-25', 'Europe/Moscow', 24],
    ['2014-10-26', 'Europe/Moscow', 25],
    ['2026-03-29', 'Asia/Tbilisi', 24],
  ])('makes %s in %s a day of %i hours', (date, zone, hours) => {
    const start = startOfDay(date, zone);
    expect((bucketEnd(start, 'day', zone) - start) / 3600).toBe(hours);
  });

  it.each([
    [BRUSSELS, '2026-07-06T22:00Z', '2026-12-21T23:00Z'],
    ['Europe/London', '2026-07-06T23:00Z', '2026-12-22T00:00Z'],
    ['Europe/Kyiv', '2026-07-06T21:00Z', '2026-12-21T22:00Z'],
    ['Europe/Chisinau', '2026-07-06T21:00Z', '2026-12-21T22:00Z'],
    ['Asia/Nicosia', '2026-07-06T21:00Z', '2026-12-21T22:00Z'],
    ['Europe/Istanbul', '2026-07-06T21:00Z', '2026-12-21T21:00Z'],
    ['UTC', '2026-07-07T00:00Z', '2026-12-22T00:00Z'],
  ])('starts a summer and a winter day in %s at its own midnight', (zone, summer, winter) => {
    expect(iso(startOfDay('2026-07-07', zone))).toBe(summer);
    expect(iso(startOfDay('2026-12-22', zone))).toBe(winter);
  });
});

describe('formatLocal', () => {
  it.each([
    ['2026-07-07T09:45Z', BRUSSELS, '2026-07-07T11:45:00+02:00'],
    ['2026-12-31T23:30Z', BRUSSELS, '2027-01-01T00:30:00+01:00'],
    ['2026-07-06T23:00Z', 'Europe/London', '2026-07-07T00:00:00+01:00'],
    ['2026-12-22T00:00Z', 'Europe/London', '2026-12-22T00:00:00+00:00'],
    ['2026-07-07T00:00Z', 'Asia/Kolkata', '2026-07-07T05:30:00+05:30'],
    ['2026-07-07T00:00Z', 'America/St_Johns', '2026-07-06T21:30:00-02:30'],
  ])('writes %s in %s as %s', (at, zone, text) => {
    expect(formatLocal(sec(at), zone)).toBe(text);
  });

  it('tells the two rows of the repeated hour apart by their offset', () => {
    expect(formatLocal(sec('2026-10-25T00:00Z'), BRUSSELS)).toBe('2026-10-25T02:00:00+02:00');
    expect(formatLocal(sec('2026-10-25T01:00Z'), BRUSSELS)).toBe('2026-10-25T02:00:00+01:00');
  });

  it('changes the offset at the very second of the clock change', () => {
    expect(formatLocal(sec('2026-03-29T00:59:59Z'), BRUSSELS)).toBe('2026-03-29T01:59:59+01:00');
    expect(formatLocal(sec('2026-03-29T01:00:00Z'), BRUSSELS)).toBe('2026-03-29T03:00:00+02:00');
  });
});

describe('fromLocal', () => {
  const local = (clock: string) => sec(`${clock}Z`);

  it('takes the first of two equal clock times', () => {
    expect(iso(fromLocal(local('2026-10-25T02:30'), BRUSSELS))).toBe('2026-10-25T00:30Z');
  });

  it('moves a clock time that is skipped to the same distance after the jump', () => {
    const moment = fromLocal(local('2026-03-29T02:30'), BRUSSELS);
    expect(iso(moment)).toBe('2026-03-29T01:30Z');
    expect(toLocal(moment, BRUSSELS)).toBe(local('2026-03-29T03:30'));
  });

  it.each(['2026-03-29T01:59', '2026-03-29T03:00', '2026-10-25T01:59', '2026-10-25T03:00'])(
    'gives back %s, next to a clock change',
    (clock) => {
      expect(toLocal(fromLocal(local(clock), BRUSSELS), BRUSSELS)).toBe(local(clock));
    },
  );
});

describe('buckets', () => {
  it.each([
    ['hour', '2026-07-07T09:45Z', '2026-07-07T09:00Z', '2026-07-07T10:00Z'],
    ['day', '2026-07-07T21:59Z', '2026-07-06T22:00Z', '2026-07-07T22:00Z'],
    ['day', '2026-07-07T22:00Z', '2026-07-07T22:00Z', '2026-07-08T22:00Z'],
    ['week', '2026-07-12T21:59Z', '2026-07-05T22:00Z', '2026-07-12T22:00Z'],
    ['week', '2026-07-12T22:00Z', '2026-07-12T22:00Z', '2026-07-19T22:00Z'],
    ['week', '2027-01-01T12:00Z', '2026-12-27T23:00Z', '2027-01-03T23:00Z'],
    ['month', '2026-06-30T22:00Z', '2026-06-30T22:00Z', '2026-07-31T22:00Z'],
    ['month', '2026-06-30T21:59Z', '2026-05-31T22:00Z', '2026-06-30T22:00Z'],
    ['month', '2026-12-31T22:59Z', '2026-11-30T23:00Z', '2026-12-31T23:00Z'],
    ['month', '2024-02-29T12:00Z', '2024-01-31T23:00Z', '2024-02-29T23:00Z'],
  ] as const)('puts the %s of %s from %s to %s', (size, at, start, end) => {
    expect(iso(bucketStart(sec(at), size, BRUSSELS))).toBe(start);
    expect(iso(bucketEnd(sec(at), size, BRUSSELS))).toBe(end);
  });

  it.each([
    ['week', '2026-03-29T12:00Z', 167],
    ['week', '2026-10-25T12:00Z', 169],
    ['month', '2026-03-15T12:00Z', 743],
    ['month', '2026-10-15T12:00Z', 745],
  ] as const)('gives the %s around %s its %i hours', (size, at, hours) => {
    const start = bucketStart(sec(at), size, BRUSSELS);
    expect((bucketEnd(sec(at), size, BRUSSELS) - start) / 3600).toBe(hours);
  });

  it('keeps the two equal clock hours of the autumn change apart', () => {
    expect(iso(bucketStart(sec('2026-10-25T00:45Z'), 'hour', BRUSSELS))).toBe('2026-10-25T00:00Z');
    expect(iso(bucketStart(sec('2026-10-25T01:45Z'), 'hour', BRUSSELS))).toBe('2026-10-25T01:00Z');
  });

  it('starts an hour by the local clock where the offset is not a whole hour', () => {
    expect(iso(bucketStart(sec('2026-07-07T00:45Z'), 'hour', 'Asia/Kolkata'))).toBe(
      '2026-07-07T00:30Z',
    );
  });

  it('leaves a published interval where it is', () => {
    expect(bucketStart(sec('2026-07-07T09:45Z'), 'native', BRUSSELS)).toBe(
      sec('2026-07-07T09:45Z'),
    );
  });
});
