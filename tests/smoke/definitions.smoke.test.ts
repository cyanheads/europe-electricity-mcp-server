/**
 * @fileoverview The tools a client is offered: which, in what order, and what holds for every one of them. Asked of the running
 * server, under each setting that shapes the list.
 * @module tests/smoke/definitions.smoke.test
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { endServers, startServer } from '../helpers/server-process.js';

/** A JSON Schema as listed. */
interface Schema {
  additionalProperties?: boolean | Schema;
  anyOf?: Schema[];
  description?: string;
  items?: Schema;
  properties?: Record<string, Schema>;
  [keyword: string]: unknown;
}
interface Tool {
  annotations: Record<string, boolean>;
  description: string;
  inputSchema: Schema;
  name: string;
  outputSchema: Schema;
}
interface Listing {
  instructions: string;
  tools: Tool[];
}

const DATA_TOOLS = [
  'eurogrid_get_price_drivers',
  'eurogrid_get_prices',
  'eurogrid_get_generation',
  'eurogrid_get_load',
  'eurogrid_get_flows',
  'eurogrid_search_outages',
  'eurogrid_get_imbalance_prices',
  'eurogrid_get_contracted_reserves',
  'eurogrid_get_installed_capacity',
  'eurogrid_get_unit_generation',
  'eurogrid_get_hydro_storage',
  'eurogrid_list_reference',
];
const SQL_TOOLS = ['eurogrid_dataframe_query', 'eurogrid_dataframe_describe'];

/** The default and the most of `limit`, for the tools that have one. */
const LIMITS: Readonly<Record<string, [fallback: number, cap: number]>> = {
  eurogrid_get_prices: [100, 7000],
  eurogrid_get_generation: [100, 8000],
  eurogrid_get_load: [100, 8000],
  eurogrid_get_flows: [100, 8000],
  eurogrid_search_outages: [25, 1000],
  eurogrid_get_imbalance_prices: [100, 5000],
  eurogrid_get_contracted_reserves: [100, 2000],
  eurogrid_get_installed_capacity: [100, 3500],
  eurogrid_get_unit_generation: [100, 8000],
  eurogrid_get_hydro_storage: [60, 4000],
  eurogrid_list_reference: [100, 1000],
  eurogrid_dataframe_query: [1000, 10_000],
};

/** The tools whose rows can go to a table for SQL. */
const STAGING_TOOLS = [
  'eurogrid_get_prices',
  'eurogrid_get_generation',
  'eurogrid_get_load',
  'eurogrid_get_flows',
  'eurogrid_search_outages',
  'eurogrid_get_imbalance_prices',
  'eurogrid_get_contracted_reserves',
  'eurogrid_get_unit_generation',
];

async function listingWith(env: Record<string, string>): Promise<Listing> {
  const server = startServer({ env });
  const client = await server.connect();
  const { nextCursor, tools } = await client.request('tools/list');
  expect(nextCursor).toBeUndefined();
  await server.stop();
  return { instructions: client.hello.instructions, tools };
}

const namesOf = ({ tools }: Listing) => tools.map(({ name }) => name);
const toolsNamedIn = (text: string) => [...new Set(text.match(/\beurogrid_\w+/g))].sort();
const inputsNamed = ({ tools }: Listing, input: string) =>
  Object.fromEntries(
    tools.flatMap(({ inputSchema: { properties = {} }, name }) => {
      const schema = properties[input];
      return schema ? [[name, schema]] : [];
    }),
  );

/** Every property of a schema with its path, at any depth. */
function fieldsOf(schema: Schema, path = ''): [path: string, field: Schema][] {
  const { additionalProperties, anyOf = [], items, properties = {} } = schema;
  return [
    ...Object.entries(properties).flatMap(([name, field]): [string, Schema][] => [
      [`${path}.${name}`, field],
      ...fieldsOf(field, `${path}.${name}`),
    ]),
    ...anyOf.flatMap((option) => fieldsOf(option, path)),
    ...(items ? fieldsOf(items, `${path}[]`) : []),
    ...(typeof additionalProperties === 'object'
      ? fieldsOf(additionalProperties, `${path}{}`)
      : []),
  ];
}
/** A field that can be null may have its description on the alternative that isn't. */
const isDescribed = ({ anyOf = [], description }: Schema) =>
  [description, ...anyOf.map((option) => option.description)].some((text) => text?.trim());
const undescribed = (schema: Schema) =>
  fieldsOf(schema).flatMap(([path, field]) => (isDescribed(field) ? [] : [path]));

let listing: Listing;
beforeAll(async () => {
  listing = await listingWith({});
}, 30_000);
afterAll(endServers);

describe('the tool list', () => {
  it('has the data tools first, then those for SQL', () => {
    expect(namesOf(listing)).toEqual([...DATA_TOOLS, ...SQL_TOOLS]);
  });

  it('says of every tool that it only reads, and of the SQL tools that they reach nothing outside', () => {
    const reading = { readOnlyHint: true, idempotentHint: true };
    expect(
      Object.fromEntries(listing.tools.map(({ annotations, name }) => [name, annotations])),
    ).toEqual(
      Object.fromEntries([
        ...DATA_TOOLS.map((name) => [name, { ...reading, openWorldHint: true }]),
        ...SQL_TOOLS.map((name) => [name, { ...reading, openWorldHint: false }]),
      ]),
    );
  });

  it('describes every tool, and every input and output field at every depth', () => {
    expect(listing.tools.filter(({ description }) => !description.trim())).toEqual([]);
    for (const { inputSchema, name, outputSchema } of listing.tools) {
      // The framework adds `error` to every output, with its own descriptions.
      const { error: _, ...output } = outputSchema.properties ?? {};
      expect({
        name,
        input: undescribed(inputSchema),
        output: undescribed({ properties: output }),
      }).toEqual({ name, input: [], output: [] });
    }
  });

  it('is searched for fields in lists, records and alternatives too', () => {
    const inner: Schema = { properties: { bare: { type: 'string' } } };
    const described = { description: 'Text.' };
    expect(
      undescribed({
        properties: {
          list: { ...described, items: inner },
          record: { ...described, additionalProperties: inner },
          either: { ...described, anyOf: [inner, { type: 'null' }] },
          either_or: { anyOf: [{ ...described, ...inner }, { type: 'null' }] },
          nested: { ...inner, description: ' ' },
        },
      }),
    ).toEqual([
      '.list[].bare',
      '.record{}.bare',
      '.either.bare',
      '.either_or.bare',
      '.nested',
      '.nested.bare',
    ]);
    const prices = listing.tools.find(({ name }) => name === 'eurogrid_get_prices');
    expect(fieldsOf(prices?.outputSchema ?? {}).map(([path]) => path)).toContain(
      '.source.datasets[].updated',
    );
  });

  it('names only tools that are in it, as do the instructions', () => {
    expect(toolsNamedIn(JSON.stringify(listing.tools))).toEqual(namesOf(listing).sort());
    const named = toolsNamedIn(listing.instructions);
    expect(named.length).toBeGreaterThan(0);
    expect(namesOf(listing)).toEqual(expect.arrayContaining(named));
  });

  it('gives each limit its default and no maximum, since a larger value is lowered', () => {
    const limits = inputsNamed(listing, 'limit');
    expect(limits).toEqual(
      Object.fromEntries(
        Object.entries(LIMITS).map(([name, [fallback]]) => [
          name,
          {
            type: 'integer',
            minimum: 0,
            default: fallback,
            description: expect.stringContaining(String(LIMITS[name]?.[1])),
          },
        ]),
      ),
    );
  });

  it('offers a table for SQL where rows are a series or notices', () => {
    expect(Object.keys(inputsNamed(listing, 'stage'))).toEqual(STAGING_TOOLS);
  });
});

describe('the guide skill', () => {
  it('is served to clients, and names only tools that are in the list', async () => {
    const client = await startServer().connect();
    const { resources } = await client.request('resources/list');
    const uri = 'skill://europe-electricity-guide/SKILL.md';
    expect(resources).toEqual([expect.objectContaining({ uri })]);
    const { contents } = await client.request('resources/read', { uri });
    const text: string = contents[0].text;
    expect(text).toContain('name: europe-electricity-guide');
    // A family of tools is written `eurogrid_dataframe_*`, which isn't a name.
    const named = new Set(text.match(/\beurogrid_\w*[a-z]\b/g));
    expect(named.size).toBeGreaterThan(0);
    expect(namesOf(listing)).toEqual(expect.arrayContaining([...named]));
  }, 30_000);
});

describe('with EUROGRID_CLAMP_LIMITS=false', () => {
  it('each limit has its cap as the maximum, since a larger value is refused', async () => {
    const strict = await listingWith({ EUROGRID_CLAMP_LIMITS: 'false' });
    const limits = Object.entries(inputsNamed(strict, 'limit')).map(([name, schema]) => [
      name,
      [schema.default, schema.maximum],
    ]);
    expect(Object.fromEntries(limits)).toEqual(LIMITS);
    expect(namesOf(strict)).toEqual(namesOf(listing));
  }, 30_000);
});

describe('with EUROGRID_DATAFRAME_DROP_ENABLED=true', () => {
  it('eurogrid_dataframe_drop comes last, as the one that deletes', async () => {
    const { tools } = await listingWith({ EUROGRID_DATAFRAME_DROP_ENABLED: 'true' });
    expect(tools.slice(0, -1)).toEqual(listing.tools);
    expect(tools.at(-1)).toMatchObject({
      name: 'eurogrid_dataframe_drop',
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    });
    expect(undescribed(tools.at(-1)?.inputSchema ?? {})).toEqual([]);
  }, 30_000);
});

describe('with CANVAS_PROVIDER_TYPE=none', () => {
  it('no SQL tool is listed, dropping included, and nothing leads to one', async () => {
    const bare = await listingWith({
      CANVAS_PROVIDER_TYPE: 'none',
      EUROGRID_DATAFRAME_DROP_ENABLED: 'true',
    });
    expect(namesOf(bare)).toEqual(DATA_TOOLS);
    expect(DATA_TOOLS).toEqual(expect.arrayContaining(toolsNamedIn(bare.instructions)));
    expect(toolsNamedIn(JSON.stringify(bare.tools))).toEqual(namesOf(bare).sort());
    expect(inputsNamed(bare, 'stage')).toEqual({});
    const listed = new Map(bare.tools.map((each) => [each.name, each.outputSchema?.properties]));
    expect(listed.get('eurogrid_get_prices')).toHaveProperty('rows');
    expect(listed.get('eurogrid_get_prices')).not.toHaveProperty('staged');
  }, 30_000);
});
