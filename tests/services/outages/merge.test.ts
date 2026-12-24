/**
 * @fileoverview Notices cut at the end of a month are whole again (R15).
 * @module tests/services/outages/merge
 */

import { describe, expect, it } from 'vitest';
import { lowestMw, mergeMonths, mergeVersions } from '@/services/outages/merge.js';
import type { NoticeVersion, Segment } from '@/services/types.js';
import { sec } from '../series/series-of.js';
import { noticeOf } from './notice-of.js';

const JUNE_20 = sec('2026-06-20T08:00Z');
const JULY = sec('2026-07-01T00:00Z');
const JULY_9 = sec('2026-07-09T16:00Z');
const AUGUST = sec('2026-08-01T00:00Z');
const AUGUST_3 = sec('2026-08-03T00:00Z');

describe('mergeMonths', () => {
  it('joins a segment that was cut at the end of each month', () => {
    const [notice, ...others] = mergeMonths([
      noticeOf({ instance: 'a', segments: [[JUNE_20, JULY, 200]] }),
      noticeOf({ instance: 'a', segments: [[JULY, AUGUST, 200]] }),
      noticeOf({
        instance: 'a',
        segments: [
          [AUGUST, AUGUST_3, 200],
          [AUGUST_3, AUGUST_3 + 3600, 50],
        ],
      }),
    ]);
    expect(others).toEqual([]);
    expect(notice?.segments).toEqual([
      [JUNE_20, AUGUST_3, 200],
      [AUGUST_3, AUGUST_3 + 3600, 50],
    ]);
    expect(notice?.minMw).toBe(50);
  });

  it('keeps segments apart whose capacity differs, or that have time between them', () => {
    const segments = (first: Segment, second: Segment) =>
      mergeMonths([
        noticeOf({ instance: 'a', segments: [first] }),
        noticeOf({ instance: 'a', segments: [second] }),
      ])[0]?.segments;
    expect(segments([JUNE_20, JULY, 200], [JULY, JULY_9, 0])).toHaveLength(2);
    expect(segments([JUNE_20, JULY - 60, 200], [JULY, JULY_9, 200])).toHaveLength(2);
    expect(segments([JUNE_20, JULY, null], [JULY, JULY_9, null])).toEqual([
      [JUNE_20, JULY_9, null],
    ]);
    expect(segments([JUNE_20, JULY, null], [JULY, JULY_9, 0])).toHaveLength(2);
  });

  it('takes header and segments from the highest version only', () => {
    const [notice] = mergeMonths([
      noticeOf({ comment: 'old', instance: 'a', segments: [[JUNE_20, JULY, 0]], version: 2 }),
      noticeOf({ comment: 'new', instance: 'a', segments: [[JULY, JULY_9, 300]], version: 3 }),
    ]);
    expect(notice).toMatchObject({
      comment: 'new',
      minMw: 300,
      segments: [[JULY, JULY_9, 300]],
      version: 3,
    });
  });

  it('counts a notice as replaced once any file says so', () => {
    const parts = (june: boolean, july: boolean) =>
      mergeMonths([
        noticeOf({ current: june, instance: 'a', segments: [[JUNE_20, JULY, 1]] }),
        noticeOf({ current: july, instance: 'a', segments: [[JULY, JULY_9, 1]] }),
      ])[0]?.current;
    expect([parts(true, true), parts(true, false), parts(false, true)]).toEqual([
      true,
      false,
      false,
    ]);
  });

  it('leaves the notices of other outages alone, in their order', () => {
    const rows = ['b', 'a', 'c'].map((instance) =>
      noticeOf({ instance, segments: [[JUNE_20, JULY, 200]] }),
    );
    expect(mergeMonths(rows)).toEqual(rows);
    expect(mergeMonths([])).toEqual([]);
  });
});

describe('mergeVersions', () => {
  const change = (version: number, segments: Segment[], own: Partial<NoticeVersion> = {}) => ({
    comment: '',
    end: JULY_9,
    published: version,
    reason: '',
    repeats: 0,
    segments,
    start: JUNE_20,
    status: 'Active',
    type: 'Planned',
    version,
    ...own,
  });

  it('gives each version its segments over all months, also where a month did not change', () => {
    const versions = mergeVersions([
      {
        changes: [change(1, [[JUNE_20, JULY, 200]]), change(2, [[JUNE_20, JULY, 100]])],
        newest: 5,
      },
      {
        changes: [change(1, [[JULY, JULY_9, 200]]), change(4, [[JULY, JULY_9, 100]])],
        newest: 5,
      },
    ]);
    expect(versions.map(({ repeats, segments, version }) => [version, repeats, segments])).toEqual([
      [1, 0, [[JUNE_20, JULY_9, 200]]],
      [
        2,
        1,
        [
          [JUNE_20, JULY, 100],
          [JULY, JULY_9, 200],
        ],
      ],
      [4, 1, [[JUNE_20, JULY_9, 100]]],
    ]);
  });

  it('takes nothing from a month that a later version has left', () => {
    const versions = mergeVersions([
      { changes: [change(1, [[JUNE_20, JULY, 200]])], newest: 2 },
      {
        changes: [change(1, [[JULY, JULY_9, 200]]), change(3, [[JULY + 60, JULY_9, 0]])],
        newest: 3,
      },
    ]);
    expect(versions.map(({ segments }) => segments)).toEqual([
      [[JUNE_20, JULY_9, 200]],
      [[JULY + 60, JULY_9, 0]],
    ]);
  });

  it('returns the versions of one month as they are', () => {
    const changes = [change(1, [], { repeats: 6 }), change(8, [])];
    expect(mergeVersions([{ changes, newest: 8 }])).toEqual(changes);
    expect(mergeVersions([])).toEqual([]);
  });
});

describe('lowestMw', () => {
  it('is the lowest value given, zero included, and null without one', () => {
    expect(
      lowestMw([
        [0, 1, 300],
        [1, 2, null],
        [2, 3, 0],
        [3, 4, 20],
      ]),
    ).toBe(0);
    expect(lowestMw([[0, 1, null]])).toBeNull();
    expect(lowestMw([])).toBeNull();
  });
});
