/**
 * @fileoverview Every tool with inputs nobody planned for: any value in any field, and calls that make sense field by field but
 * were put together at random. A tool answers within its own schema or fails with an error made for the caller.
 * @module tests/fuzz/tools.fuzz.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { fuzzTool } from '@cyanheads/mcp-ts-core/testing/fuzz';
import { beforeEach, describe, expect, it } from 'vitest';
import { toolDefinitions } from '@/mcp-server/tools/definitions/index.js';
import {
  eicOf,
  publishedFlows,
  publishedForecasts,
  publishedGeneration,
  publishedImbalance,
  publishedNetPositions,
  publishedNotices,
  publishedPrices,
  publishedStorage,
  publishedUnitOutput,
  publishedUnits,
} from '../fixtures/published/read-published.js';
import { useTools } from '../helpers/use-tools.js';

type Definition = Parameters<typeof fuzzTool>[0];

// Each area below has something in each file, mostly from July 2026.
const tools = useTools(
  {
    capacity: [
      { area: eicOf('ES'), year: 2026, fuel: 'solar', mw: 40_000 },
      { area: eicOf('DE_LU'), year: 2026, fuel: 'nuclear', mw: null },
    ],
    loadRanges: [
      {
        area: eicOf('BE'),
        horizon: 'week_ahead',
        start: Date.UTC(2026, 6, 6, 22) / 1000,
        resolution: 'P1D',
        minMw: 7000,
        maxMw: 11_000,
      },
    ],
    notices: (
      [
        'outages-filed-twice-2026-07',
        'outages-french-nuclear-2026-07',
        'outages-norway-germany-2026-07',
      ] as const
    )
      .flatMap(publishedNotices)
      .map((notice) => ({ ...notice, month: '2026-07' })),
    series: [
      ...publishedFlows(),
      ...publishedForecasts(),
      ...publishedGeneration(),
      ...publishedImbalance(),
      ...publishedNetPositions(),
      ...publishedPrices('prices-2026-07'),
      ...publishedUnitOutput(),
    ],
    storage: publishedStorage(),
    units: publishedUnits(),
  },
  { canvas: true, now: '2026-12-24T05:00Z' },
);

const TABLE = 'df_FUZZA_TABLE';
const DATES = [
  '2026-07-07',
  '2026-07',
  '2026-07-07T11:00+02:00',
  '2026-07-07T11:00',
  '2026-12-22',
  '2026-02-30',
  'today',
  'tomorrow',
  'last week',
];
const AREAS = ['DE-LU', 'Germany', 'Spain', 'france', 'GB', 'Belgium', 'Norway', 'no1', 'Atlantis'];
const FUELS = ['solar', 'Wind', 'nuclear', 'fossil', 'renewable', 'plutonium'];
const list = (values: string[]) => z.array(z.enum(values)).min(1).max(3);

const NOTHING = z.literal(undefined);
/** Left out three times in four, for filters that would exclude each other if each call had them all. */
const rarely = (field: z.ZodType) => z.union([NOTHING, NOTHING, NOTHING, field]);

/** What a field that names something is filled with. The others take any value that their type allows. */
const WORDS: Readonly<Record<string, z.ZodType>> = {
  area: z.enum(AREAS),
  areas: list(AREAS),
  asset: rarely(z.enum(['Flamanville', 'cattenom', '17W', 'Flam*', 'x|y'])),
  counterpart: rarely(z.enum(['GB', 'Germany', 'France', 'Atlantis'])),
  date: z.enum(DATES).optional(),
  filter: z.enum(['no', 'solar', 'solar%', 'outage', 'München']).optional(),
  from: z.enum(['2026-07-01', ...DATES]).optional(),
  from_week: z.enum(['2026-W27', '2026-W53', '2026-07-07', '2020-W53', 'W1']).optional(),
  fuels: rarely(list(FUELS)),
  min_unavailable_mw: rarely(z.number().min(-1).max(2000)),
  offset: z.number().int().min(0).max(30),
  register_as: rarely(z.enum([TABLE, 'df_fuzza_other'])),
  sql: z.enum([
    `SELECT * FROM ${TABLE}`,
    `SELECT * FROM ${TABLE} WHERE price < -1000`,
    `SELECT area, avg(price) AS mean, count(*) FROM ${TABLE} GROUP BY area;`,
    `SELECT a.price AS p, b.price AS p FROM ${TABLE} a JOIN ${TABLE} b USING (start_utc)`,
    `SELECT start_utc, price / 0, NULL, [1, 2], {'a': 1} FROM ${TABLE} -- comment`,
    `SELECT CAST(area AS INTEGER) FROM ${TABLE}`,
    `SELECT nothing FROM ${TABLE}`,
    `SELECT 1; DROP TABLE ${TABLE}`,
    `INSERT INTO ${TABLE} SELECT * FROM ${TABLE}`,
    `COPY ${TABLE} TO '/nowhere/copy.csv'`,
    'SELECT * FROM df_AAAAA_AAAAA',
    "SELECT * FROM '/etc/hosts'",
    "SELECT * FROM read_csv('/etc/hosts')",
    "ATTACH '/nowhere/other.db'",
    "SELECT getenv('HOME'), current_setting('temp_directory')",
    'SELECT * FROM information_schema.tables',
    'SELECT * FROM duckdb_settings()',
    'PRAGMA database_list',
    'SELECT',
  ]),
  table: z.enum([TABLE, 'df_AAAAA_AAAAA']),
  text: rarely(z.enum(['restart', 'liées', '-------maintenance', '(unit)'])),
  to: z.enum(['2026-07-08', '2026-07-07T13:00+02:00', ...DATES]).optional(),
  to_week: z.enum(['2026-W28', '2026-W52', '2026-07-20', 'W2']).optional(),
  type: rarely(z.enum(['planned', 'forced'])),
  unit: rarely(z.enum(['Flamanville', 'FLAMANVILLE 1', '17W100P100P0002B', 'Atlantis 9', '<|(A'])),
  units: list(['Flamanville', 'FLAMANVILLE 1', '17W100P100P0002B', 'Atlantis 9']),
  years: z.array(z.number().int().min(2014).max(2028)).max(3).optional(),
};

/** The type of a field behind the step that reads it from text, which the generator of values can't see through. */
const typeOf = (field: z.ZodType): z.ZodType =>
  field instanceof z.ZodPipe ? (field.out as z.ZodType) : field;

const byName = (name: string): Definition => {
  const definition = toolDefinitions.find((each) => each.name === name);
  if (!definition) throw new Error(`No tool ${name}`);
  return definition as Definition;
};

/** The tool, with a record of what its calls came to. */
function watched(definition: Definition) {
  const seen = { answers: 0, failures: 0, said: [] as string[] };
  const handler: Definition['handler'] = async (input: never, ctx: never) => {
    try {
      const answer = await definition.handler(input, ctx);
      seen.answers++;
      seen.said.push(JSON.stringify(answer));
      return answer;
    } catch (error) {
      seen.failures++;
      if (error instanceof McpError) seen.said.push(JSON.stringify([error.message, error.data]));
      throw error;
    }
  };
  return { seen, tool: { ...definition, handler } as Definition };
}

/** The tool with inputs as a caller would write them, which then go through its own schema. */
function withWords(definition: Definition): Definition {
  const { shape } = definition.input as z.ZodObject;
  const words = Object.entries(shape).map(([name, field]) => [
    name,
    WORDS[name] ?? typeOf(field as z.ZodType),
  ]);
  const handler = (input: Record<string, unknown>, ctx: never) =>
    definition.handler(definition.input.parse(input) as never, ctx);
  return { ...definition, input: z.object(Object.fromEntries(words)), handler } as Definition;
}

/** Paths of this machine and stack frames. The cache and the canvas lie in the directory that `useTools()` made. */
const INTERNAL = /eurogrid-tools-|node_modules|\/src\/|\.[jt]s:\d+|\bat \S+ \(/;

/** Runs one of the two kinds of input and returns how many calls were answered. */
async function survives(definition: Definition, runs: { any: number; valid: number }) {
  const { seen, tool } = watched(definition);
  const report = await fuzzTool(tool, {
    numAdversarial: runs.any,
    numRuns: runs.valid,
    seed: 20_261_224,
  });
  expect(report.crashes).toEqual([]);
  expect(report.leaks).toEqual([]);
  expect(report.prototypePollution).toBe(false);
  expect(seen.said.filter((text) => INTERNAL.test(text))).toEqual([]);
  return seen;
}

// Some calls drop it.
beforeEach(async () => {
  const day = { areas: ['DE-LU'], from: '2026-07-07', to: '2026-07-07' };
  const { data } = await tools.call(byName('eurogrid_get_prices'), { ...day, stage: true });
  await tools.call(byName('eurogrid_dataframe_query'), {
    sql: `SELECT * FROM ${data.staged.table}`,
    register_as: TABLE,
  });
});

describe.each(toolDefinitions.map(({ name }) => name))('%s', (name) => {
  it('takes any value in any field', async () => {
    await survives(byName(name), { any: 60, valid: 30 });
  });

  it('answers or explains any call made of values that make sense one by one', async () => {
    const { answers } = await survives(withWords(byName(name)), { any: 10, valid: 60 });
    // Enough of them get past the names and dates to reach the data.
    expect(answers).toBeGreaterThanOrEqual(10);
  });
});

it('covers all 15 tools', () => {
  expect(toolDefinitions).toHaveLength(15);
});
