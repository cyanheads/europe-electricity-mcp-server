/**
 * @fileoverview Stopping a wait when a caller's signal aborts.
 * @module tests/services/until-aborted
 */

import { describe, expect, it } from 'vitest';
import { untilAborted } from '@/services/until-aborted.js';

describe('untilAborted', () => {
  it('rejects immediately when the signal is already aborted', async () => {
    const reason = new Error('already cancelled');
    const signal = AbortSignal.abort(reason);
    const pending = new Promise<string>(() => {});
    await expect(untilAborted(pending, signal)).rejects.toBe(reason);
  });

  it('resolves when work finishes before abort', async () => {
    const controller = new AbortController();
    await expect(untilAborted(Promise.resolve('done'), controller.signal)).resolves.toBe('done');
  });

  it('rejects with the abort reason when aborted while waiting', async () => {
    const controller = new AbortController();
    const reason = new Error('cancelled mid-wait');
    const pending = new Promise<string>(() => {});
    const waited = untilAborted(pending, controller.signal);
    controller.abort(reason);
    await expect(waited).rejects.toBe(reason);
  });
});
