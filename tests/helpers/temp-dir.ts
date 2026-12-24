/**
 * @fileoverview Temporary directories for tests that touch the disk.
 * @module tests/helpers/temp-dir
 */

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach } from 'vitest';

/** Gives every test of a file an empty directory of its own. Call it at the top of the file and the result inside a test. */
export function useTempDir(): () => string {
  let root = '';
  let tests = 0;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'eurogrid-test-'));
  });
  beforeEach(() => {
    tests++;
    mkdirSync(join(root, String(tests)));
  });
  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });
  return () => join(root, String(tests));
}
