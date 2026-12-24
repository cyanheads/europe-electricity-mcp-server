/**
 * @fileoverview The fake platform as a part of every test of a file.
 * @module tests/helpers/use-fake-platform
 */

import { afterEach, beforeEach, expect } from 'vitest';
import { createFakePlatform, type FakePlatform } from './fake-platform.js';

/** Puts a fresh platform behind `fetch` for each test, and fails a test that sent a request anywhere else. */
export function useFakePlatform(): () => FakePlatform {
  let platform: ReturnType<typeof createFakePlatform>;
  beforeEach(() => {
    platform = createFakePlatform();
  });
  afterEach(() => {
    platform.restore();
    expect(platform.strays).toEqual([]);
  });
  return () => platform;
}
