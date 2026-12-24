/**
 * @fileoverview Every outcome an answer can give is explained.
 * @module tests/data/terms
 */

import { expect, it } from 'vitest';
import { TERMS } from '@/data/terms.js';
import type { Outcome } from '@/services/types.js';

const OUTCOMES = {
  complete: true,
  loading: true,
  missing_upstream: true,
  not_reported: true,
  not_yet_published: true,
  partial: true,
} satisfies Record<Outcome, true>;

it('defines each outcome and each term once', () => {
  const terms = TERMS.map(({ term }) => term);
  expect(new Set(terms).size).toBe(terms.length);
  expect(terms).toEqual(expect.arrayContaining(Object.keys(OUTCOMES)));
  const outcomes = TERMS.filter(({ definition }) => definition.startsWith('Outcome: '));
  expect(outcomes.map(({ term }) => term).toSorted()).toEqual(Object.keys(OUTCOMES));
});
