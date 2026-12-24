/**
 * @fileoverview Turns for the tasks of each tenant: how many at once, in which order, and what a cancelled one leaves behind.
 * @module tests/services/canvas/turns.test
 */

import { setImmediate } from 'node:timers/promises';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { createTurns, type InTurn } from '@/services/canvas/turns.js';

const never = new AbortController().signal;
let started: string[];
let ends: Map<string, PromiseWithResolvers<string>>;
/** Starts a task that goes on until `end()` is called with its name. */
const start = (inTurn: InTurn, name: string, { signal = never, tenantId = 'one' } = {}) =>
  inTurn(createMockContext({ tenantId }), signal, () => {
    started.push(name);
    const task = Promise.withResolvers<string>();
    ends.set(name, task);
    return task.promise;
  });
const end = async (name: string) => {
  ends.get(name)?.resolve(name);
  await setImmediate();
};

beforeEach(() => {
  started = [];
  ends = new Map();
});

describe('turns', () => {
  it('go to so many at once, then to the others in the order they came', async () => {
    const inTurn = createTurns(2);
    const tasks = ['a', 'b', 'c', 'd'].map((name) => start(inTurn, name));
    await setImmediate();
    expect(started).toEqual(['a', 'b']);
    await end('b');
    expect(started).toEqual(['a', 'b', 'c']);
    await end('c');
    await end('a');
    await end('d');
    expect(await Promise.all(tasks)).toEqual(['a', 'b', 'c', 'd']);
    // All places are free again, and no more than those.
    const more = ['e', 'f', 'g'].map((name) => start(inTurn, name));
    await setImmediate();
    expect(started.slice(4)).toEqual(['e', 'f']);
    for (const name of ['e', 'f', 'g']) await end(name);
    await Promise.all(more);
  });

  it('are counted for each tenant', async () => {
    const inTurn = createTurns(1);
    const tasks = ['one', 'two'].map((tenantId) => start(inTurn, tenantId, { tenantId }));
    await setImmediate();
    expect(started).toEqual(['one', 'two']);
    await end('one');
    await end('two');
    await Promise.all(tasks);
  });

  it('go on after a task that failed', async () => {
    const inTurn = createTurns(1);
    const failed = start(inTurn, 'a');
    const next = start(inTurn, 'b');
    await setImmediate();
    ends.get('a')?.reject(new Error('no'));
    await expect(failed).rejects.toThrow('no');
    await end('b');
    expect(await next).toBe('b');
  });

  it('pass over a task that is cancelled while it waits, which fails at once', async () => {
    const inTurn = createTurns(1);
    const stop = new AbortController();
    const first = start(inTurn, 'a');
    const cancelled = start(inTurn, 'b', { signal: stop.signal });
    const last = start(inTurn, 'c');
    stop.abort(new Error('left'));
    await expect(cancelled).rejects.toThrow('left');
    expect(started).toEqual(['a']);
    await end('a');
    expect(started).toEqual(['a', 'c']);
    await end('c');
    expect(await Promise.all([first, last])).toEqual(['a', 'c']);
  });

  it('are not taken by a task that is cancelled as its turn comes, nor before it asks', async () => {
    const inTurn = createTurns(1);
    const stop = new AbortController();
    const first = start(inTurn, 'a');
    const cancelled = start(inTurn, 'b', { signal: stop.signal });
    const last = start(inTurn, 'c');
    await setImmediate();
    // The first one hands its turn on and only then is the second cancelled.
    ends.get('a')?.resolve('a');
    await first;
    stop.abort(new Error('left'));
    await expect(cancelled).rejects.toThrow('left');
    await expect(start(inTurn, 'd', { signal: stop.signal })).rejects.toThrow('left');
    await setImmediate();
    expect(started).toEqual(['a', 'c']);
    await end('c');
    await last;
  });
});
