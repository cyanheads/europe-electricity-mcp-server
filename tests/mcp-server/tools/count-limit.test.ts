/**
 * @fileoverview The row limit: lowered with a notice, or refused where the operator switched lowering off.
 * @module tests/mcp-server/tools/count-limit.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { countLimit } from '@/mcp-server/tools/count-limit.js';

const limit = countLimit({ cap: 50, default: 10 });
const listed = (schema: z.ZodType) =>
  z.toJSONSchema(z.object({ field: schema }), { io: 'input' }).properties?.field as {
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
  ['   ', 10],
  ['7', 7],
  [' 12 ', 12],
  ['0', 0],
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
    expect(listed(limit.schema)).not.toHaveProperty('maximum');
    expect(listed(limit.schema).description).toBe(
      'Rows to return. Default 10; a larger value than 50 returns 50 and says so. 0 returns the answer without its rows.',
    );
  });

  it.each(['false', '0', 'no'])(
    'is refused with EUROGRID_CLAMP_LIMITS=%s, and the schema lists the maximum',
    (off) => {
      vi.stubEnv('EUROGRID_CLAMP_LIMITS', off);
      expect(limit.schema.parse(50)).toBe(50);
      const { error } = limit.schema.safeParse(51);
      expect(error?.issues).toMatchObject([{ code: 'too_big', maximum: 50 }]);
      expect(listed(limit.schema).maximum).toBe(50);
      expect(listed(limit.schema).description).toBe(
        'Rows to return. Default 10; at most 50. 0 returns the answer without its rows.',
      );
      expect(() => limit.apply(51)).toThrow(
        'limit 51 is above 50, the most rows this call returns.',
      );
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

describe('a named count limit', () => {
  const unitsLimit = countLimit({
    cap: 5000,
    default: 25,
    name: 'units_limit',
    noun: 'units',
    describe: (past) =>
      `Units to list in totals.largest_units. Default 25; ${past}. 0 returns totals without largest_units.`,
  });

  it.each<[unknown, number]>([
    [undefined, 25],
    ['', 25],
    ['100', 100],
    [0, 0],
    [5000, 5000],
    [5001, 5001],
  ])('reads %j as %i', (sent, read) => {
    expect(unitsLimit.schema.parse(sent)).toBe(read);
  });

  it.each([-1, 1.5, 'all', null])('refuses %j', (sent) => {
    expect(unitsLimit.schema.safeParse(sent).success).toBe(false);
  });

  it('clamps above the cap using its own name, noun and description', () => {
    expect(unitsLimit.apply(5000)).toEqual({ limit: 5000 });
    expect(unitsLimit.apply(5001)).toEqual({
      limit: 5000,
      notice: 'units_limit 5001 was lowered to 5000, the most units this call returns.',
    });
    expect(listed(unitsLimit.schema)).not.toHaveProperty('maximum');
    expect(listed(unitsLimit.schema).default).toBe(25);
    expect(listed(unitsLimit.schema).description).toBe(
      'Units to list in totals.largest_units. Default 25; a larger value than 5000 returns 5000 and says so. 0 returns totals without largest_units.',
    );
  });

  it('refuses above the cap with EUROGRID_CLAMP_LIMITS=false and exposes maximum', () => {
    vi.stubEnv('EUROGRID_CLAMP_LIMITS', 'false');
    expect(unitsLimit.schema.parse(5000)).toBe(5000);
    const { error } = unitsLimit.schema.safeParse(5001);
    expect(error?.issues).toMatchObject([{ code: 'too_big', maximum: 5000 }]);
    expect(listed(unitsLimit.schema).maximum).toBe(5000);
    expect(listed(unitsLimit.schema).description).toBe(
      'Units to list in totals.largest_units. Default 25; at most 5000. 0 returns totals without largest_units.',
    );
    expect(() => unitsLimit.apply(5001)).toThrow(
      'units_limit 5001 is above 5000, the most units this call returns.',
    );
    expect(() => unitsLimit.apply(21, 20)).toThrow(
      'units_limit 21 is above 20, the most units this call returns.',
    );
  });
});
