/**
 * @fileoverview Whether an area reported what was due, and why the rest isn't there.
 * @module tests/services/series/coverage
 */

import { describe, expect, it } from 'vitest';
import { resolveAreas } from '@/services/areas/resolve.js';
import { coverageOf, overallOutcome } from '@/services/series/coverage.js';
import { toTimeline } from '@/services/series/timeline.js';
import type { AreaRecord, DatasetId, FileKey, Outcome, Timeline } from '@/services/types.js';
import { type SeriesSpec, sec, seriesOf, timelineOf } from './series-of.js';

const area = (code: string): AreaRecord =>
  resolveAreas([code], { use: 'national' }).areas[0]?.record as AreaRecord;

/** Coverage of a dataset with far-off defaults: nothing newer stored, and `now` long before anything is due. */
function cover(
  t: Timeline,
  over: Partial<{
    code: string;
    column: string;
    dataset: DatasetId;
    files: readonly FileKey[];
    newest: string | null;
    now: string;
    pending: boolean;
  }> = {},
) {
  const { code = 'FR', column = 'price', dataset = 'prices', newest = null } = over;
  const { gaps, ...entry } = coverageOf(t, {
    area: area(code),
    column,
    dataset,
    ...(over.files && { files: over.files }),
    newest: newest === null ? null : sec(newest),
    now: sec(over.now ?? '2026-07-01T00:00Z'),
    pending: over.pending ?? false,
  });
  const iso = (at: number) => new Date(at * 1000).toISOString().slice(5, 16);
  return {
    ...entry,
    gaps: gaps.map(({ span, state }) => [iso(span.from), iso(span.to), state]),
  };
}
const lay = (series: SeriesSpec[], from: string, to: string) =>
  toTimeline(series.map(seriesOf), { from: sec(from), to: sec(to) });

describe('coverageOf', () => {
  it('is complete when every interval has a value', () => {
    expect(cover(timelineOf('2026-07-07T10:00Z', 15, [1, 0, -2, 3]))).toEqual({
      area: 'FR',
      dataset: 'prices',
      expected: 4,
      gaps: [],
      intervalMinutes: 15,
      newest: null,
      outcome: 'complete',
      present: 4,
    });
  });

  it('joins absent intervals that follow each other into one gap', () => {
    const t = timelineOf(
      '2026-07-07T10:00Z',
      [60, 60, 15, 15, 60, 60],
      [1, null, null, 2, null, 3],
    );
    const entry = cover(t, { newest: '2026-07-07T13:30Z' });
    expect(entry).toMatchObject({ expected: 6, outcome: 'partial', present: 3 });
    expect(entry.gaps).toEqual([
      ['07-07T11:00', '07-07T12:15', 'missing'],
      ['07-07T12:30', '07-07T13:30', 'missing'],
    ]);
  });

  describe('an absent value (missing or not yet published)', () => {
    const hour = timelineOf('2026-07-07T10:00Z', 60, [null]);

    it.each<[DatasetId, string, string, string]>([
      ['prices', 'price', '2026-07-06T12:59:59Z', '2026-07-06T13:00Z'],
      ['load', 'load', '2026-07-07T13:59:59Z', '2026-07-07T14:00Z'],
      ['load_forecast', 'load_forecast', '2026-07-06T09:59:59Z', '2026-07-06T10:00Z'],
      ['net_positions', 'day_ahead', '2026-07-06T17:59:59Z', '2026-07-06T18:00Z'],
      ['imbalance_prices', 'surplus', '2027-01-03T10:59:59Z', '2027-01-03T11:00Z'],
    ])('of %s (%s) becomes missing at the moment it is due', (dataset, column, before, at) => {
      expect(cover(hour, { column, dataset, now: before })).toMatchObject({
        gaps: [['07-07T10:00', '07-07T11:00', 'not_yet_published']],
        outcome: 'not_yet_published',
      });
      expect(cover(hour, { column, dataset, now: at })).toMatchObject({
        gaps: [['07-07T10:00', '07-07T11:00', 'missing']],
        outcome: 'missing_upstream',
      });
    });

    it('is missing before it is due once a later value is there', () => {
      expect(cover(hour, { newest: '2026-07-07T11:00Z' }).outcome).toBe('missing_upstream');
      expect(cover(hour, { newest: '2026-07-07T10:00Z' }).outcome).toBe('not_yet_published');
      expect(cover(hour, { newest: '2026-07-06T11:00Z' }).outcome).toBe('not_yet_published');
    });

    it('is never called missing after the newest value where no time is set', () => {
      const over = { column: 'intraday', dataset: 'wind_solar_forecast' } as const;
      expect(cover(hour, { ...over, now: '2030-01-01T00:00Z' }).outcome).toBe('not_yet_published');
    });

    it.each([
      ['MD', '2026-12-22T14:00Z'],
      ['CY', '2026-12-22T14:00Z'],
      ['FR', '2026-12-21T14:00Z'],
      ['FI', '2026-12-21T14:00Z'],
    ])('is due for %s by its own market day', (code, due) => {
      // 22:30Z on the 22nd is the 23rd in Chisinau and Nicosia. Finland has it too, but its market day is that of Brussels.
      const t = timelineOf('2026-12-22T22:30Z', 30, [null]);
      const before = new Date(Date.parse(due) - 1000).toISOString();
      expect(cover(t, { code, now: due }).outcome).toBe('missing_upstream');
      expect(cover(t, { code, now: before }).outcome).toBe('not_yet_published');
    });
  });

  it('splits a gap where the reason changes', () => {
    const t = lay(
      [{ minutes: 60, start: '2026-07-06T20:00Z', values: [5] }],
      '2026-07-06T20:00Z',
      '2026-07-08T00:00Z',
    );
    // At 14:00Z on the 6th the 7th is due and the 8th, from 22:00Z on the 7th, is not.
    const entry = cover(t, { newest: '2026-07-06T20:00Z', now: '2026-07-06T14:00Z' });
    expect(entry.outcome).toBe('partial');
    expect(entry.gaps).toEqual([
      ['07-06T21:00', '07-07T22:00', 'missing'],
      ['07-07T22:00', '07-08T00:00', 'not_yet_published'],
    ]);
  });

  it('calls a window with a missing and a coming part, but no value, missing', () => {
    const t = lay([], '2026-07-07T20:00Z', '2026-07-08T00:00Z');
    expect(cover(t, { now: '2026-07-06T14:00Z' }).outcome).toBe('missing_upstream');
  });

  it('lists no gaps while a file is loading', () => {
    const t = timelineOf('2026-07-07T10:00Z', 60, [1, null]);
    expect(cover(t, { now: '2026-08-01T00:00Z', pending: true })).toMatchObject({
      expected: 2,
      gaps: [],
      outcome: 'loading',
      present: 1,
    });
  });

  describe('not reported', () => {
    const empty = (from: string, to: string) => lay([], from, to);

    it.each<[string, string, DatasetId, string, string]>([
      [
        'a dataset the area never publishes',
        'BA',
        'prices',
        '2026-07-07T00:00Z',
        '2026-07-08T00:00Z',
      ],
      ['a time after the area stopped', 'GB', 'prices', '2021-01-01T00:00Z', '2021-01-02T00:00Z'],
      ['a time before the area began', 'AT', 'prices', '2018-09-29T22:00Z', '2018-09-30T22:00Z'],
      ['a time before the first file', 'FR', 'prices', '2013-12-31T00:00Z', '2014-01-01T00:00Z'],
      [
        'a time before the first file of a year',
        'NO',
        'hydro_storage',
        '2013-06-03T00:00Z',
        '2013-06-10T00:00Z',
      ],
    ])('is the outcome for %s, with nothing expected', (_, code, dataset, from, to) => {
      expect(cover(empty(from, to), { code, dataset, now: '2027-01-01T00:00Z' })).toMatchObject({
        expected: 0,
        gaps: [],
        outcome: 'not_reported',
        present: 0,
      });
    });

    it.each<[string, string, DatasetId, string, string]>([
      [
        'the last day before the area stopped',
        'GB',
        'prices',
        '2020-12-31T00:00Z',
        '2021-01-01T00:00Z',
      ],
      ['the first day of the area', 'AT', 'prices', '2018-09-30T22:00Z', '2018-10-01T22:00Z'],
      [
        'the first hour of the first file',
        'FR',
        'prices',
        '2013-12-31T00:00Z',
        '2014-01-01T01:00Z',
      ],
    ])('is not the outcome for %s', (_, code, dataset, from, to) => {
      const entry = cover(empty(from, to), { code, dataset, now: '2027-01-01T00:00Z' });
      expect(entry.outcome).toBe('missing_upstream');
      expect(entry.expected).toBeGreaterThan(0);
    });

    describe('for a column that an area leaves empty while it publishes the dataset', () => {
      // Great Britain files net positions, but no day-ahead ones. Those of 8 July are due at 18:00Z on the 7th.
      const hour = timelineOf('2026-07-08T10:00Z', 60, [null]);
      const own = { code: 'GB', column: 'day_ahead', dataset: 'net_positions' } as const;
      const files: FileKey[] = [{ dataset: 'net_positions', period: '2026-07' }];

      it('is the outcome once a file has held the column for a week', () => {
        const at = (now: string) => cover(hour, { ...own, files, now }).outcome;
        expect(at('2026-07-07T18:00Z')).toBe('not_reported');
        expect(at('2026-07-07T17:59:59Z')).toBe('not_yet_published');
      });

      it('is not the outcome when the column has a value, or only other files were read', () => {
        const now = '2026-08-01T00:00Z';
        const others: FileKey[] = [{ dataset: 'schedules', period: '2026-07' }];
        const outcomes = [
          cover(hour, { ...own, files, newest: '2026-07-01T00:00Z', now }),
          cover(hour, { ...own, files: others, now }),
          cover(hour, { ...own, now }),
        ].map(({ outcome }) => outcome);
        expect(new Set(outcomes)).toEqual(new Set(['missing_upstream']));
      });
    });

    it('gives way to values that are there after all', () => {
      const t = timelineOf('2026-07-07T10:00Z', 60, [1, 2]);
      expect(cover(t, { code: 'BA' })).toMatchObject({ outcome: 'complete', present: 2 });
    });
  });

  describe('the interval length', () => {
    it('is that of the newest value, after a change of resolution', () => {
      const t = timelineOf('2025-09-30T21:00Z', [60, 15, 15, 15], [1, 2, 3, null]);
      expect(cover(t).intervalMinutes).toBe(15);
    });

    it('is the published one when the window cuts the last interval short', () => {
      const series = [{ minutes: 60, start: '2026-07-07T10:00Z', values: [1, 2, 3] }];
      expect(cover(lay(series, '2026-07-07T10:00Z', '2026-07-07T12:20Z')).intervalMinutes).toBe(60);
    });

    it('is the published one when a sub-interval window cuts the only interval short', () => {
      const quarter = [{ minutes: 15, start: '2026-07-07T10:00Z', values: [1, 2] }];
      const hourly = [{ minutes: 60, start: '2026-07-07T10:00Z', values: [1] }];
      expect(cover(lay(quarter, '2026-07-07T10:05Z', '2026-07-07T10:06Z')).intervalMinutes).toBe(
        15,
      );
      expect(cover(lay(hourly, '2026-07-07T10:25Z', '2026-07-07T10:26Z')).intervalMinutes).toBe(60);
    });

    it('is unknown without a value', () => {
      expect(cover(timelineOf('2026-07-07T10:00Z', 15, [null])).intervalMinutes).toBeNull();
    });
  });
});

describe('overallOutcome', () => {
  it.each<[Outcome[], Outcome]>([
    [['complete', 'complete'], 'complete'],
    [['missing_upstream', 'missing_upstream'], 'missing_upstream'],
    [['not_yet_published'], 'not_yet_published'],
    [['complete', 'missing_upstream'], 'partial'],
    [['complete', 'not_reported'], 'partial'],
    [['complete', 'missing_upstream', 'loading'], 'loading'],
    [[], 'not_reported'],
  ])('makes %j one outcome', (outcomes, overall) => {
    expect(overallOutcome(outcomes.map((outcome) => ({ outcome })))).toBe(overall);
  });
});
