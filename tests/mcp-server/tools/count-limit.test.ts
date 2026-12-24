/**
 * @fileoverview The row limit: lowered with a notice, or refused where the operator switched lowering off.
 * @module tests/mcp-server/tools/count-limit.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { countLimit } from '@/mcp-server/tools/count-limit.js';

const limit = countLimit({ cap: 50, default: 10 });
const listed = () =>
  z.toJSONSchema(z.object({ limit: limit.schema }), { io: 'input' }).properties?.limit as {
    default?: number;
    description?: string;
    maximum?: number;
    minimum?: number;
  };

beforeEach(() => {
  vi.stubEnv('EUROGRID_CLAMP_LIMITS', undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

it.each<[unknown, number]>([
  [undefined, 10],
  ['', 10],
  ['7', 7],
  [0, 0],
  [50, 50],
  [51, 51],
])('reads %j as %i', (sent, read) => {
  expect(limit.schema.parse(sent)).toBe(read);
});

it.each([-1, 1.5, 'all', null])('refuses %j', (sent) => {
  expect(limit.schema.safeParse(sent).success).toBe(false);
});

describe('a value above the cap', () => {
  it('is lowered to it with a notice, and the schema lists no maximum', () => {
    expect(limit.apply(50)).toEqual({ limit: 50 });
    expect(limit.apply(51)).toEqual({
      limit: 50,
      notice: 'limit 51 was lowered to 50, the most rows this call returns.',
    });
    expect(listed()).not.toHaveProperty('maximum');
    expect(listed().description).toContain('a larger value than 50 returns 50 and says so');
  });

  it.each(['false', '0', 'no'])(
    'is refused with EUROGRID_CLAMP_LIMITS=%s, and the schema lists the maximum',
    (off) => {
      vi.stubEnv('EUROGRID_CLAMP_LIMITS', off);
      expect(limit.schema.parse(50)).toBe(50);
      const { error } = limit.schema.safeParse(51);
      expect(error?.issues).toMatchObject([{ code: 'too_big', maximum: 50 }]);
      expect(listed().maximum).toBe(50);
      expect(listed().description).toContain('at most 50');
    },
  );

  it('is measured against the lower cap of a call that has one', () => {
    expect(limit.apply(20, 20)).toEqual({ limit: 20 });
    expect(limit.apply(21, 20)).toMatchObject({ limit: 20, notice: expect.stringContaining('20') });
    vi.stubEnv('EUROGRID_CLAMP_LIMITS', 'false');
    expect(limit.apply(20, 20)).toEqual({ limit: 20 });
    expect(() => limit.apply(21, 20)).toThrow('limit 21 is above 20');
  });
});
