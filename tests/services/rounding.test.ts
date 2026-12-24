/**
 * @fileoverview Decimals of computed figures (R8).
 * @module tests/services/rounding
 */

import { describe, expect, it } from 'vitest';
import { roundPower, roundPrice, roundShare } from '@/services/rounding.js';

describe('rounding', () => {
  it('gives prices 2 decimals, power 1 and shares 4', () => {
    expect(roundPrice(12.3456)).toBe(12.35);
    expect(roundPower(12.3456)).toBe(12.3);
    expect(roundShare(0.123456)).toBe(0.1235);
  });

  it.each([
    [0.125, 0.13],
    [-0.125, -0.13],
    [2.5, 2.5],
    [-3.654, -3.65],
  ])('takes a half away from zero: %d is %d', (value, rounded) => {
    expect(roundPrice(value)).toBe(rounded);
  });

  it('never gives a negative zero', () => {
    expect(Object.is(roundPrice(-0.004), 0)).toBe(true);
    expect(Object.is(roundPower(-0), 0)).toBe(true);
  });

  it('leaves a missing value missing', () => {
    expect(roundPrice(Number.NaN)).toBeNaN();
  });
});
