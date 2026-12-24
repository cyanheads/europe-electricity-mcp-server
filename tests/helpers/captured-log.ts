/**
 * @fileoverview Everything the server hands to its logger, before the logger's own redaction.
 * @module tests/helpers/captured-log
 */

import { inspect } from 'node:util';
import { logger } from '@cyanheads/mcp-ts-core/utils';
import { vi } from 'vitest';

const LEVELS = ['debug', 'info', 'notice', 'warning', 'error', 'crit', 'alert', 'emerg'] as const;

/** Any value as text with all that hangs on it: causes, hidden fields and nested objects. */
export const everythingIn = (value: unknown) =>
  inspect(value, { depth: 20, maxArrayLength: null, maxStringLength: null, showHidden: true });

/** Collects each record as text, at every level, until the mocks are restored. */
export function captureLog(): string[] {
  const records: string[] = [];
  for (const level of LEVELS) {
    vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => {
      records.push(`${level} ${everythingIn(args)}`);
    });
  }
  return records;
}
