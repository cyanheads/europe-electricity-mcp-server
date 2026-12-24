/**
 * @fileoverview How much one call reads, and work done in slices.
 * @module tests/services/series/slices
 */

import type { McpError } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import { checkRequestSize, eachSlice } from '@/services/series/slices.js';

/** One item for each of `count` inputs that means one thing. */
const each = (count: number) => Array.from({ length: count }, (_, i) => ({ input: `name ${i}` }));

describe('checkRequestSize', () => {
  it('allows areas times days up to 15,000', () => {
    expect(() => checkRequestSize(each(40), 366, 'areas')).not.toThrow();
    expect(() => checkRequestSize(each(100), 150, 'areas')).not.toThrow();
    expect(() => checkRequestSize(each(1), 15_000, 'units')).not.toThrow();
  });

  it('refuses one more, with both counts and what fits', () => {
    const error = failure(each(60), 365.04);
    expect(error.message).toBe(
      '60 areas over 365 days is more than one call reads: areas times days can be at most 15000.',
    );
    expect(error.data).toEqual({
      reason: 'request_too_large',
      recovery: {
        hint: 'Send at most 41 areas per call for this window, or at most 250 days for these areas.',
      },
    });
    expect(failure(each(1), 15_001).data?.reason).toBe('request_too_large');
    // What the hint names is accepted.
    expect(() => checkRequestSize(each(41), 365.04, 'areas')).not.toThrow();
    expect(() => checkRequestSize(each(60), 250, 'areas')).not.toThrow();
  });

  it('counts whole days, whatever clock change or time zones add to the window', () => {
    const hour = 1 / 24;
    for (const extra of [hour, 3 * hour, -hour]) {
      expect(() => checkRequestSize(each(50), 300 + extra, 'areas')).not.toThrow();
    }
    expect(failure(each(164), 92 + hour, 'units').message).toContain('164 units over 92 days');
    expect(failure(each(50), 301 - hour).message).toContain('50 areas over 301 days');
  });

  it('counts the names to send when some stand for several areas', () => {
    // 38 names for 50 areas, of which 40 fit the window: whichever 28 of the names are sent, they stand for 40 at most.
    const zones = (input: string, count: number) =>
      Array.from({ length: count }, () => ({ input }));
    const items = [...each(35), ...zones('Italy', 7), ...zones('Norway', 5), ...zones('Sweden', 3)];
    const { data, message } = failure(items, 366);
    expect(message).toContain('50 areas over 366 days');
    expect(data?.recovery).toEqual({
      hint: 'Send at most 28 of these names per call for this window, or at most 300 days for these names.',
    });
  });

  it('counts areas when none was named', () => {
    const { data } = failure(
      each(50).map(() => ({ input: null })),
      366,
    );
    expect(data?.recovery).toEqual({
      hint: 'Send at most 40 areas per call for this window, or at most 300 days for these areas.',
    });
  });

  it('leaves only a shorter window when one name stands for too much', () => {
    const units = Array.from({ length: 200 }, () => ({ input: 'hydro' }));
    expect(failure(units, 92, 'units').data?.recovery).toEqual({
      hint: 'Send at most 75 days for these names.',
    });
  });
});

function failure(
  items: readonly { input: string | null }[],
  days: number,
  noun: 'areas' | 'units' = 'areas',
) {
  try {
    checkRequestSize(items, days, noun);
  } catch (error) {
    return error as McpError;
  }
  throw new Error('The request was accepted');
}

describe('eachSlice', () => {
  it('returns the results in the order of the items', async () => {
    const { signal } = new AbortController();
    expect(await eachSlice([3, 1, 2], signal, (n) => n * 10)).toEqual([30, 10, 20]);
    expect(await eachSlice([], signal, String)).toEqual([]);
  });

  it('lets other work through between two items', async () => {
    const order: string[] = [];
    setImmediate(() => order.push('other work'));
    await eachSlice(['first', 'second', 'third'], new AbortController().signal, (item) =>
      order.push(item),
    );
    expect(order).toContain('other work');
    expect(order.at(-1)).toBe('third');
  });

  it('stops before the next item once the call is cancelled', async () => {
    const controller = new AbortController();
    const read: number[] = [];
    const work = eachSlice([1, 2, 3], controller.signal, (n) => {
      read.push(n);
      if (n === 2) controller.abort(new Error('cancelled by the caller'));
    });
    await expect(work).rejects.toThrow('cancelled by the caller');
    expect(read).toEqual([1, 2]);
  });
});
