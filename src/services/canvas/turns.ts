/**
 * @fileoverview Lets a few tasks of each tenant run at a time, the others in the order they came.
 * @module services/canvas/turns
 */

import type { Context } from '@cyanheads/mcp-ts-core';

/** Runs a task when its turn comes. A task whose signal aborts first gives its place up and fails with the signal's reason. */
export type InTurn = <T>(ctx: Context, signal: AbortSignal, task: () => Promise<T>) => Promise<T>;

interface Line {
  free: number;
  /** Each starts one waiting task. */
  waiting: (() => void)[];
}

/** Turns for `atOnce` tasks of one tenant at a time. */
export function createTurns(atOnce: number): InTurn {
  const lines = new Map<string, Line>();
  return async (ctx, signal, task) => {
    signal.throwIfAborted();
    const tenant = ctx.tenantId ?? '';
    const line = lines.get(tenant) ?? { free: atOnce, waiting: [] };
    lines.set(tenant, line);
    if (line.free > 0) line.free--;
    else await turnIn(line, signal);
    try {
      signal.throwIfAborted();
      return await task();
    } finally {
      const next = line.waiting.shift();
      if (next) next();
      else if (++line.free === atOnce) lines.delete(tenant);
    }
  };
}

async function turnIn({ waiting }: Line, signal: AbortSignal): Promise<void> {
  const { promise, reject, resolve } = Promise.withResolvers<void>();
  const leave = () => {
    const place = waiting.indexOf(resolve);
    // A task that was just started is no longer in the line, and sees the signal itself.
    if (place !== -1) waiting.splice(place, 1);
    reject(signal.reason);
  };
  waiting.push(resolve);
  signal.addEventListener('abort', leave, { once: true });
  try {
    await promise;
  } finally {
    signal.removeEventListener('abort', leave);
  }
}
