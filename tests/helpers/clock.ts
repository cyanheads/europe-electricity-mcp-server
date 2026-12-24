/**
 * @fileoverview A fake clock for code that also does real work on files and streams, which no fake timer moves along.
 * @module tests/helpers/clock
 */

import { stat } from 'node:fs/promises';
import { afterEach, beforeEach, vi } from 'vitest';

/** One turn of the real event loop, which the fake clock leaves alone. */
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Lets the work that has started get as far as it can without the clock moving. */
export async function until(reached: () => boolean): Promise<void> {
  while (!reached()) await turn();
}

/** Stops the clock at `now` for each test. Timers fire only when a test moves it, and random delays take their middle value. */
export function useFakeClock(now: string): void {
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse(now), toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
}

/** A turn that takes as long as a small piece of disk work, however slow the machine is at the moment. */
async function diskTurn(): Promise<void> {
  await stat(import.meta.dirname);
  await turn();
}

/** Moves the clock in steps of `stepMs` until `work` has settled, and returns how far it went and what came of it. */
export async function runClock<T>(
  work: Promise<T>,
  stepMs = 1000,
): Promise<{ ms: number; result: PromiseSettledResult<T> }> {
  const began = Date.now();
  let result: PromiseSettledResult<T> | undefined;
  const settled = Promise.allSettled([work]).then(([outcome]) => {
    result = outcome;
  });
  while (!result) {
    // Work on files gets twenty pieces done between two steps, so that the clock doesn't run away from it.
    for (let i = 0; i < 20 && !result; i++) await diskTurn();
    if (!result) await vi.advanceTimersByTimeAsync(stepMs);
  }
  await settled;
  return { ms: Date.now() - began, result };
}
