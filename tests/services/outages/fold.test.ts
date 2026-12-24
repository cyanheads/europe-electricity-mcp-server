/**
 * @fileoverview Outages filed under a price zone and again under its control area (R16), with the published cases T13 to T16.
 * @module tests/services/outages/fold
 */

import { describe, expect, it } from 'vitest';
import { foldCopies, isControlArea } from '@/services/outages/fold.js';
import { lowestMw } from '@/services/outages/merge.js';
import { segmentsIn } from '@/services/outages/totals.js';
import type { StoredNotice } from '@/services/types.js';
import { eicOf, publishedNotices } from '../../fixtures/published/read-published.js';
import { sec } from '../series/series-of.js';
import { noticeOf } from './notice-of.js';

const from = sec('2026-07-13T10:00Z');
const until = sec('2026-07-16T16:00Z');
const notice = (instance: string, area: string, own: Partial<StoredNotice> = {}) =>
  noticeOf({ area: eicOf(area), instance, segments: [[from, until, 220]], ...own });
/** Each notice left, with the ids of its copies. */
const fold = (...notices: StoredNotice[]) =>
  foldCopies(notices).map(({ alsoFiledAs, instance }) => [instance, ...alsoFiledAs]);

describe('published notices', () => {
  const byId = new Map(publishedNotices('outages-filed-twice-2026-07').map((n) => [n.instance, n]));
  const published = (...ids: string[]) => ids.map((id) => byId.get(id) as StoredNotice);

  it('makes one of the two on BERGKAMEN_A, under the zone (T13)', () => {
    const both = published('xZEw1zozhVgfj3A3_osy-A', 'DjVXMyowhtqqWbwNHdr8dw');
    expect(fold(...both)).toEqual([['DjVXMyowhtqqWbwNHdr8dw', 'xZEw1zozhVgfj3A3_osy-A']]);
    expect(foldCopies(both)[0]?.minMw).toBe(220);
  });

  it('makes one of the two on GROHNDE-WUERGASSEN 2, whose ends are both filed twice (T14)', () => {
    expect(fold(...published('9NMqTZnx8SFmFJV1KQDNRg', 'YNk8bNgO8zMHyxIR3at-UA'))).toEqual([
      ['YNk8bNgO8zMHyxIR3at-UA', '9NMqTZnx8SFmFJV1KQDNRg'],
    ]);
  });

  it('keeps a control-area notice that has no copy under the zone (T15)', () => {
    expect(fold(...published('-RHjxF4igpWrD6hPNXMi4Q', 'YNk8bNgO8zMHyxIR3at-UA'))).toEqual([
      ['-RHjxF4igpWrD6hPNXMi4Q'],
      ['YNk8bNgO8zMHyxIR3at-UA'],
    ]);
  });

  it('keeps the two directions of NordLink, each of which reaches 0 MW (T16)', () => {
    const nordlink = published('xPlVrYJgTJFGeF5vybGk8w', 'yiA2dspRwCnzAtZpKVheDg');
    expect(fold(...nordlink)).toEqual([['xPlVrYJgTJFGeF5vybGk8w'], ['yiA2dspRwCnzAtZpKVheDg']]);
    const july = { from: sec('2026-07-01T00:00Z'), to: sec('2026-08-01T00:00Z') };
    const beforeZero = { from: july.from, to: sec('2026-07-19T15:30Z') };
    for (const each of nordlink) {
      expect(lowestMw(segmentsIn(each, july))).toBe(0);
      expect(lowestMw(segmentsIn(each, beforeZero))).toBe(685);
    }
  });
});

describe('foldCopies', () => {
  it.each<[string, Partial<StoredNotice>]>([
    ['asset', { assetCodes: 'UNIT-B' }],
    ['type', { type: 'Forced' }],
    ['status', { status: 'Cancelled' }],
    ['start', { start: from - 60 }],
    ['end', { end: until + 60 }],
    ['capacity', { segments: [[from, until, 221]] }],
    [
      'number of segments',
      {
        segments: [
          [from, until - 60, 220],
          [until - 60, until, 220],
        ],
      },
    ],
    ['dataset', { dataset: 'offshore_grid_outages' }],
  ])('keeps both when the %s differs', (_, own) => {
    expect(fold(notice('zone', 'DE_LU'), notice('copy', 'DE_Amprion', own))).toHaveLength(2);
    expect(fold(notice('zone', 'DE_LU'), notice('copy', 'DE_Amprion'))).toEqual([['zone', 'copy']]);
  });

  it('folds in spite of another version, comment or publication time', () => {
    const copy = notice('copy', 'DE_Amprion', { comment: 'x', published: 5, version: 7 });
    expect(fold(copy, notice('zone', 'DE_LU'))).toEqual([['zone', 'copy']]);
  });

  it('keeps a control-area notice whose zone lies elsewhere', () => {
    expect(fold(notice('zone', 'FR'), notice('copy', 'DE_Amprion'))).toHaveLength(2);
  });

  it('matches one to one, so two equal outages stay two', () => {
    const twice = [
      notice('zone 1', 'DE_LU'),
      notice('zone 2', 'DE_LU'),
      notice('copy 1', 'DE_Amprion'),
      notice('copy 2', 'DE_Amprion'),
      notice('copy 3', 'DE_Amprion'),
    ];
    expect(fold(...twice)).toEqual([['zone 1', 'copy 1'], ['zone 2', 'copy 2'], ['copy 3']]);
  });

  it('folds a border whose one end is a zone in both notices, and not its other direction', () => {
    const border = (id: string, area: string, partner: string) =>
      notice(id, area, { dataset: 'transmission_outages', partner: eicOf(partner) });
    const out = border('zone', 'NL', 'DE_LU');
    expect(fold(out, border('copy', 'NL', 'DE_Amprion'))).toEqual([['zone', 'copy']]);
    expect(fold(out, border('back', 'DE_Amprion', 'NL'))).toEqual([['zone'], ['back']]);
    expect(fold(out, border('other', 'BE', 'DE_Amprion'))).toEqual([['zone'], ['other']]);
    const danish = notice('danish', 'NL', {
      dataset: 'transmission_outages',
      partner: '10Y1001A1001A796',
    });
    expect(fold(out, danish)).toEqual([['zone'], ['danish']]);
  });

  it('compares names where an asset has no code', () => {
    const named = (id: string, area: string, assetNames: string) =>
      notice(id, area, { assetCodes: null, assetNames });
    expect(fold(named('zone', 'DE_LU', 'Line 1'), named('copy', 'DE_Amprion', 'Line 1'))).toEqual([
      ['zone', 'copy'],
    ]);
    expect(
      fold(named('zone', 'DE_LU', 'Line 1'), named('copy', 'DE_Amprion', 'Line 2')),
    ).toHaveLength(2);
  });
});

it('takes an area that is a price zone as well for no control area', () => {
  expect(
    [eicOf('DE_Amprion'), eicOf('NIE'), eicOf('FR'), eicOf('DE_LU')].map(isControlArea),
  ).toEqual([true, true, false, false]);
  expect(isControlArea('unknown')).toBe(false);
});
