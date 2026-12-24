/**
 * @fileoverview The `limit` input: a row count with a cap that is stated in words, and applied rather than rejected.
 * @module mcp-server/tools/count-limit
 */

import { z } from '@cyanheads/mcp-ts-core';
import { validationError } from '@cyanheads/mcp-ts-core/errors';
import { readSwitches } from '@/config/server-config.js';
import { sentValue, spelledNumber } from '@/mcp-server/tools/inputs.js';

/**
 * A `limit` field and the function that applies its cap. A larger value is lowered to the cap with a notice. With
 * `EUROGRID_CLAMP_LIMITS=false` it is refused instead, and only then does the listed schema carry a `maximum`: clients
 * that check arguments themselves would otherwise refuse a value the server accepts.
 */
export function countLimit(spec: { cap: number; default: number }) {
  const count = z
    .number()
    .int()
    .min(0)
    .check((payload) => {
      if (payload.value <= spec.cap || readSwitches().clampLimits) return;
      payload.issues.push({
        code: 'too_big',
        origin: 'number',
        maximum: spec.cap,
        inclusive: true,
        input: payload.value,
      });
    })
    .default(spec.default);
  return {
    schema: z
      .preprocess((value) => sentValue(value, spelledNumber), count)
      .meta({
        get description() {
          const past = readSwitches().clampLimits
            ? `a larger value than ${spec.cap} returns ${spec.cap} and says so`
            : `at most ${spec.cap}`;
          return `Rows to return. Default ${spec.default}; ${past}. 0 returns the answer without its rows.`;
        },
        get maximum() {
          return readSwitches().clampLimits ? undefined : spec.cap;
        },
      }),

    /** The count to use, with a notice when it was lowered. Pass `cap` when another argument lowers it for this call. */
    apply(value: number, cap: number = spec.cap): { limit: number; notice?: string } {
      if (value <= cap) return { limit: value };
      if (!readSwitches().clampLimits) {
        throw validationError(`limit ${value} is above ${cap}, the most rows this call returns.`);
      }
      return {
        limit: cap,
        notice: `limit ${value} was lowered to ${cap}, the most rows this call returns.`,
      };
    },
  };
}
