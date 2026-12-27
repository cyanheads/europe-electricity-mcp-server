/**
 * @fileoverview The hourly loop that keeps the current files loaded on a shared server.
 * @module tests/services/cache/warm-up.test
 */

import { type McpError, rateLimited, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnsureResult, Loader } from '@/services/cache/loader.js';
import { startWarmUp } from '@/services/cache/warm-up.js';
import { until, useFakeClock } from '../../helpers/clock.js';

// The fake clock can't reach what a module has imported from Node, so the loop's pause goes through the global timer here.
vi.mock('node:timers/promises', () => ({
  setTimeout: (ms: number, value: unknown, { signal }: { signal: AbortSignal }) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, ms, value);
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(signal.reason);
      });
    }),
}));

useFakeClock('2026-12-24T06:00:00Z');
const MINUTE = 60_000;
/** Files in a pass: 16 monthly datasets twice, and three single files. */
const PASS = 35;

/** What each `ensure()` was asked for, and the files held at the moment. */
let asked: string[];
let optionalByFile: Map<string, boolean | undefined>;
let held: number;
let mostHeld: number;
/** Decides what comes of a file; nothing means that it loads, and an error that its stored copy stands in for it. */
let outcome: (
  file: string,
  signal: AbortSignal,
) => Promise<McpError | undefined> | McpError | undefined;
let stop: (() => Promise<void>) | undefined;
beforeEach(() => {
  asked = [];
  optionalByFile = new Map();
  held = 0;
  mostHeld = 0;
  outcome = () => {};
});
afterEach(async () => {
  await stop?.();
  stop = undefined;
});

const loader: Loader = {
  dispose: async () => {},
  async ensure(files, { optional, signal }) {
    mostHeld = Math.max(mostHeld, ++held);
    const names = files.map(({ dataset, period }) => `${dataset} ${period}`);
    const label = names.join(' + ');
    asked.push(label);
    optionalByFile.set(label, optional);
    let error: McpError | undefined;
    try {
      error = await outcome(names.join(), signal);
    } catch (error) {
      held--;
      throw error;
    }
    const result: EnsureResult = {
      absent: [],
      failed: [],
      pending: [],
      ready: files.map((file) => ({
        duplicates: 0,
        file,
        sourceUpdated: 0,
        ...(error && { error, stale: error.message }),
      })),
      [Symbol.dispose]: () => void held--,
    };
    return result;
  },
};
const start = () => {
  stop = startWarmUp(loader, () => Math.floor(Date.now() / 1000));
};

const MONTHLY = [
  ...['prices', 'load', 'load_forecast', 'wind_solar_forecast', 'generation', 'unit_generation'],
  ...['flows', 'schedules', 'net_positions', 'offered_capacity'],
  ...['imbalance_prices', 'imbalance_volumes'],
  ...['generation_outages', 'transmission_outages', 'transmission_asset_outages'],
  'offshore_grid_outages',
];

describe('a pass', () => {
  it('leaves procurement files to calls that request them', async () => {
    start();
    await until(() => vi.getTimerCount() === 1);
    expect(asked.some((name) => name.startsWith('contracted_reserves '))).toBe(false);
  });

  it.each([
    ['2026-12-24T06:00:00Z', '2026-12', '2026-11', '2026'],
    ['2027-01-01T00:00:00Z', '2027-01', '2026-12', '2027'],
  ])(
    'at %s takes this month and the last, and the files of the year',
    async (now, month, last, year) => {
      vi.setSystemTime(now);
      start();
      await until(() => asked.length === PASS && held === 0);
      expect(asked.toSorted()).toEqual(
        [
          ...MONTHLY.flatMap((dataset) => [`${dataset} ${month}`, `${dataset} ${last}`]),
          `hydro_storage ${year}`,
          'installed_capacity all',
          'units all',
        ].sort(),
      );
    },
  );

  it('takes one file at a time and releases each, marking offered_capacity optional', async () => {
    start();
    await until(() => asked.length === PASS && held === 0);
    expect(mostHeld).toBe(1);
    for (const [name, isOptional] of optionalByFile) {
      expect(isOptional, name).toBe(name.startsWith('offered_capacity '));
    }
  });

  it('comes again every hour', async () => {
    start();
    await until(() => vi.getTimerCount() === 1);
    expect(asked).toHaveLength(PASS);
    await vi.advanceTimersByTimeAsync(60 * MINUTE - 1);
    expect(asked).toHaveLength(PASS);
    await vi.advanceTimersByTimeAsync(1);
    await until(() => asked.length === 2 * PASS);
  });

  it('goes on after a file that fails', async () => {
    let failed = 0;
    outcome = (file) => {
      if (!file.startsWith('load')) return;
      failed++;
      throw serviceUnavailable('down', { reason: 'upstream_unavailable' });
    };
    start();
    await until(() => asked.length === PASS && held === 0);
    expect(failed).toBe(4);
  });

  it.each([
    ['rate_limited', 'nothing stored'],
    ['rate_limited', 'a stored copy'],
    ['credential_rejected', 'nothing stored'],
    ['credential_rejected', 'a stored copy'],
  ])('ends until the next hour on %s with %s', async (reason, stored) => {
    outcome = () => {
      if (asked.length !== 3) return;
      const error = rateLimited('no', { reason });
      if (stored === 'a stored copy') return error;
      throw error;
    };
    start();
    await until(() => vi.getTimerCount() === 1);
    await vi.advanceTimersByTimeAsync(60 * MINUTE - 1);
    expect(asked).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    await until(() => asked.length === 3 + PASS);
  });
});

describe('stopping', () => {
  it('ends the wait for the next hour', async () => {
    start();
    await until(() => vi.getTimerCount() === 1);
    await stop?.();
    await vi.advanceTimersByTimeAsync(120 * MINUTE);
    expect(asked).toHaveLength(PASS);
  });

  it('ends the wait for a file, and starts no other', async () => {
    outcome = (_file, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason));
      });
    start();
    await until(() => asked.length === 1);
    await stop?.();
    expect(asked).toHaveLength(1);
    expect(held).toBe(0);
  });
});
