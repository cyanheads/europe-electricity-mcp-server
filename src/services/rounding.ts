/**
 * @fileoverview Decimals of computed figures (R8). Published values are returned as published and don't pass through here.
 * @module services/rounding
 */

/** A price, to 2 decimals. */
export function roundPrice(value: number): number {
  return round(value, 100);
}

/** MW or MWh, to 1 decimal. */
export function roundPower(value: number): number {
  return round(value, 10);
}

/** A share between 0 and 1, to 4 decimals. */
export function roundShare(value: number): number {
  return round(value, 10_000);
}

/** Halves go away from zero, a value that rounds to nothing is 0 and never -0, and NaN stays NaN. */
function round(value: number, factor: number): number {
  const size = Math.round(Math.abs(value) * factor) / factor;
  return value > 0 || size === 0 ? size : -size;
}
