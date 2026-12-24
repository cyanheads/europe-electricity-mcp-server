/**
 * @fileoverview Splits long work into slices, so that one call can't hold up the others.
 * @module services/series/slices
 */

import { setImmediate } from 'node:timers/promises';
import { validationError } from '@cyanheads/mcp-ts-core/errors';

/** Areas or units times days: 40 areas for a year. */
const MAX_REQUEST_SIZE = 15_000;
/** How long a loop runs before it pauses. */
const SLICE_MS = 10;

/**
 * Fails as `request_too_large` when areas or units times days pass the limit of one call. `length` is the window's, in days.
 * `input` is the name an item was found by, null when none was sent: where one name stands for several items, the hint counts
 * names.
 */
export function checkRequestSize(
  items: readonly { input: string | null }[],
  length: number,
  noun: 'areas' | 'units',
): void {
  const count = items.length;
  // A clock change and the areas' different clocks add hours to a window, which don't make another day.
  const days = Math.round(length);
  if (count * days <= MAX_REQUEST_SIZE) return;
  const countThatFits = Math.floor(MAX_REQUEST_SIZE / days);
  const daysThatFit = Math.floor(MAX_REQUEST_SIZE / count);
  const sizes = [...Map.groupBy(items, ({ input }, i) => input ?? i).values()]
    .map((found) => found.length)
    .sort((a, b) => b - a);
  // Any of the names can be sent together, so those that stand for the most decide.
  let namesThatFit = 0;
  for (let used = sizes[0] ?? 0; used <= countThatFits; used += sizes[namesThatFit] ?? 0) {
    namesThatFit++;
  }
  const areNames = sizes.length < count;
  const what = areNames ? 'names' : noun;
  throw validationError(
    `${count} ${noun} over ${days} days is more than one call reads: ${noun} times days can be at most ${MAX_REQUEST_SIZE}.`,
    {
      reason: 'request_too_large',
      recovery: {
        hint:
          namesThatFit === 0
            ? `Send at most ${daysThatFit} days for these ${what}.`
            : `Send at most ${namesThatFit} ${areNames ? 'of these names' : noun} per call for this window, or at most ${daysThatFit} days for these ${what}.`,
      },
    },
  );
}

/** Chunks of about `size` items for `eachSlice()`, in which every group stays whole. */
export function chunksOf<T>(groups: Iterable<readonly T[]>, size: number): T[][] {
  const chunks: T[][] = [];
  for (const group of groups) {
    const last = chunks.at(-1);
    if (last && last.length + group.length <= size) last.push(...group);
    else chunks.push([...group]);
  }
  return chunks;
}

/**
 * For a loop whose steps are too short to be slices of their own. Call the function it returns between steps: when the loop
 * has held the thread for long enough, that gives a promise to await, which lets other work through. Stops, as `eachSlice()`
 * does, when `signal` aborts.
 */
export function pauser(signal: AbortSignal): () => Promise<void> | undefined {
  let since = performance.now();
  return () => {
    if (performance.now() - since < SLICE_MS) return;
    signal.throwIfAborted();
    return setImmediate().then(() => {
      since = performance.now();
    });
  };
}

/** Runs `read` for each item in turn, letting other work through between items and stopping when `signal` aborts. */
export async function eachSlice<T, R>(
  items: readonly T[],
  signal: AbortSignal,
  read: (item: T) => R,
): Promise<R[]> {
  const results: R[] = [];
  for (const item of items) {
    signal.throwIfAborted();
    results.push(read(item));
    await setImmediate();
  }
  return results;
}
