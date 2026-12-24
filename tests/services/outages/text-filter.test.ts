/**
 * @fileoverview Finding words in operators' texts, as people type them.
 * @module tests/services/outages/text-filter
 */

import { describe, expect, it } from 'vitest';
import { textFilter } from '@/services/outages/text-filter.js';
import { publishedNotices } from '../../fixtures/published/read-published.js';
import { noticeOf } from './notice-of.js';

const matches = (text: string, comment: string | null, reason: string | null = null) =>
  textFilter(text)(noticeOf({ comment, instance: 'a', reason, segments: [[0, 1, 0]] }));

describe('textFilter', () => {
  const COMMENT = "Causes externes liées à l'environnement – Environmental issues.";

  it.each([
    'environmental issues',
    'ENVIRON',
    'issues environmental',
    'liees',
    'liées',
    'lie\u0301es',
    "l'environnement",
    'l’environnement',
    '“environmental issues”',
    'externes–liées',
  ])('finds %s', (text) => {
    expect(matches(text, COMMENT)).toBe(true);
  });

  it.each(['vironment', 'issue environmentally', 'river temperature', 'lié es'])(
    'does not find %s',
    (text) => {
      expect(matches(text, COMMENT)).toBe(false);
    },
  );

  it('looks in the reason and the comment together', () => {
    expect(matches('failure pump', 'Feed water pump', 'Failure')).toBe(true);
    expect(matches('failure', null, 'Failure')).toBe(true);
    expect(matches('failure', null, null)).toBe(false);
  });

  it('finds nothing for a text without a word', () => {
    expect(matches('', COMMENT)).toBe(false);
    expect(matches(' – ', COMMENT)).toBe(false);
  });

  it('finds the 64 French notices on environmental limits, and none for the river (T17)', () => {
    const notices = publishedNotices('outages-french-nuclear-2026-07');
    const found = notices.filter(textFilter('environ'));
    expect(notices).toHaveLength(83);
    expect(found).toHaveLength(64);
    expect(new Set(found.map(({ assetCodes }) => assetCodes)).size).toBe(13);
    expect(notices.filter(textFilter('river temperature'))).toEqual([]);
  });
});
