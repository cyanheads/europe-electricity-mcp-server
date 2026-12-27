/**
 * @fileoverview The names, codes and terms the server lists, and that the other tools take what it lists.
 * @module tests/mcp-server/tools/definitions/list-reference.tool.test
 */

import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getInstalledCapacity } from '@/mcp-server/tools/definitions/get-installed-capacity.tool.js';
import { toolDefinitions } from '@/mcp-server/tools/definitions/index.js';
import { listReference } from '@/mcp-server/tools/definitions/list-reference.tool.js';
import { searchOutages } from '@/mcp-server/tools/definitions/search-outages.tool.js';
import { missingFromText } from '../../../helpers/surfaces.js';
import { useTools } from '../../../helpers/use-tools.js';

const tools = useTools(
  {
    files: [
      { dataset: 'installed_capacity', period: 'all' },
      { dataset: 'units', period: 'all' },
      { dataset: 'generation_outages', period: '2026-12' },
    ],
  },
  { now: '2026-12-24T05:00Z' },
);
const list = (args: Record<string, unknown>) => tools.call(listReference, args);
const entriesOf = async (args: Record<string, unknown>): Promise<any[]> =>
  (await list(args)).data.entries;

afterEach(() => {
  vi.unstubAllEnvs();
});

const ISSUES = [
  {
    id: 'issue-3',
    title: 'Prices | 12.1.D missing',
    category: 'Missing data',
    text: 'Line one.\n\n- `two` [image]\n<script>x</script>',
    reported: '2026-12-19',
    updated: '2026-12-20',
    url: 'https://example.test/help#issue-3',
  },
  {
    id: 'issue-4',
    title: 'Load values late',
    category: 'Delay',
    text: 'Only Malmö is affected.',
    reported: '2026-12-01',
    updated: '2026-12-02',
    url: 'https://example.test/help#issue-4',
  },
];

describe('a topic', () => {
  it.each<[string, number, Record<string, unknown>]>([
    [
      'areas',
      98,
      {
        code: 'NO',
        name: 'Norway',
        eic: '10YNO-0--------C',
        types: ['control_area', 'country'],
        country: 'NO',
        zones: ['NO1', 'NO2', 'NO2NSL', 'NO3', 'NO4', 'NO5'],
        time_zone: 'Europe/Oslo',
        market_day_zone: 'Europe/Brussels',
      },
    ],
    [
      'fuels',
      21,
      { name: 'wind_onshore', published_as: 'Wind Onshore', groups: ['wind', 'renewable'] },
    ],
    [
      'datasets',
      21,
      {
        id: 'hydro_storage',
        number: '16.1.D',
        first_period: '2014',
        due: 'By the start of Friday in the following week.',
        licence: 'platform_terms',
        tools: ['eurogrid_get_hydro_storage'],
      },
    ],
    ['terms', 21, { term: 'net position' }],
  ])('%s is listed whole, without a file or an account', async (topic, total, entry) => {
    const answer = await list({ topic });
    expect(answer.data).toMatchObject({ topic, total_rows: total });
    expect(answer.data.entries).toHaveLength(total);
    expect(answer.data.entries).toContainEqual(expect.objectContaining(entry));
    if (topic === 'datasets') {
      expect(answer.data.entries).toContainEqual(
        expect.objectContaining({
          id: 'offered_capacity',
          number: '11.1',
          first_period: '2014-12',
          licence: 'platform_terms',
          tools: ['eurogrid_get_flows'],
        }),
      );
    }
    expect(answer.data).not.toHaveProperty('notice');
    expect(tools.loaded).toEqual([]);
    expect(missingFromText(answer)).toEqual([]);
  });

  it('known_issues holds what the platform announced, word for word', async () => {
    tools.setIssues(ISSUES);
    const answer = await list({ topic: 'Known issues' });
    expect(answer.data.entries).toEqual(ISSUES);
    expect(answer.text).not.toMatch(/(?<!\\)<script>/);
    expect(missingFromText(answer)).toEqual([]);
    expect(await entriesOf({ topic: 'known_issues', filter: 'malmo' })).toEqual([ISSUES[1]]);
    // Each issue under a heading of its own, long text or not.
    expect((await list({ topic: 'known_issues', filter: 'malmo' })).text).toContain(
      '### id: issue-4',
    );
  });

  it('areas gives the dates between which an area is in use', async () => {
    const areas = new Map((await entriesOf({ topic: 'areas' })).map((area) => [area.code, area]));
    expect(areas.get('DE_LU')).toMatchObject({ valid_from: '2018-10-01' });
    expect(areas.get('DE_LU')).not.toHaveProperty('valid_to');
    expect(areas.get('DE_AT_LU')).toMatchObject({ valid_to: '2018-10-01' });
    expect(areas.get('DE_AT_LU')).not.toHaveProperty('valid_from');
  });

  it('keeps returned area names and aliases local to the call', async () => {
    const args = { topic: 'areas', filter: 'CTA|DK', limit: 1 };
    const [area] = await entriesOf(args);
    expect(area).toMatchObject({ code: 'DK_CTA', aliases: ['CTA|DK'] });
    area.code = 'other';
    area.aliases.length = 0;
    expect((await entriesOf({ topic: 'areas', filter: 'DK' }))[0].code).toBe('DK');
    expect((await entriesOf(args))[0]).toMatchObject({ code: 'DK_CTA', aliases: ['CTA|DK'] });
  });

  it('known_issues says when it can’t be read, while the others still work', async () => {
    tools.setIssues(
      serviceUnavailable('The page of known issues is down.', { reason: 'issues_unavailable' }),
    );
    const { error, text } = await list({ topic: 'known_issues' });
    expect(error).toMatchObject({ reason: 'issues_unavailable' });
    expect(error?.hint).toContain('the other topics are built in and still work');
    expect(text).toContain('the other topics are built in and still work');
    expect((await list({ topic: 'terms' })).error).toBeUndefined();
  });

  it('terms explains every outcome an answer can have', async () => {
    const terms = (await entriesOf({ topic: 'terms' })).map(({ term }) => term);
    const outcomes = searchOutages.output.shape.outcome.options;
    expect(outcomes).toHaveLength(6);
    expect(terms).toEqual(expect.arrayContaining(outcomes));
  });

  it.each([[{}], [{ topic: 'zones' }], [{ topic: '' }]])(
    'has to be one of five: %j',
    async (args) => {
      expect((await list(args)).error?.reason).toBe('invalid_arguments');
    },
  );
});

describe('a filter', () => {
  it.each<[string, string, string, string[]]>([
    ['areas', 'norge', 'code', ['NO', 'NO1', 'NO2', 'NO3', 'NO4', 'NO5']],
    ['areas', 'NO2', 'code', ['NO2']],
    ['areas', '10YNO-2--------T', 'code', ['NO2']],
    ['areas', 'spain price zone', 'code', ['ES']],
    ['areas', 'Österreich', 'code', ['AT']],
    ['areas', 'O\u0308sterreich', 'code', ['AT']],
    ['fuels', 'coal', 'name', ['lignite', 'coal_gas', 'hard_coal']],
    ['fuels', 'Wind Offshore', 'name', ['wind_offshore']],
    ['datasets', '12.1.D', 'id', ['prices']],
    ['datasets', '17.1.B_C', 'id', ['contracted_reserves']],
    ['terms', 'aFRR', 'term', ['aFRR']],
    ['areas', 'Netherlands scheduling area', 'code', ['NL']],
    ['terms', 'NET POSITION', 'term', ['net position']],
  ])('on %s for "%s" finds the entries with all its words', async (topic, filter, key, found) => {
    const entries = await entriesOf({ topic, filter });
    expect(
      entries
        .map((entry) => entry[key])
        .filter((name) => found.includes(name))
        .sort(),
    ).toEqual([...found].sort());
    if (found.length === 1) expect(entries[0][key]).toBe(found[0]);
    const all = await entriesOf({ topic });
    expect(entries.length).toBeLessThan(all.length);
  });

  it('puts the entry it names before those that only mention it', async () => {
    const all = (await entriesOf({ topic: 'fuels' })).map(({ name }) => name);
    expect(all.indexOf('coal_gas')).toBeLessThan(all.indexOf('gas'));
    const [first, ...others] = await entriesOf({ topic: 'fuels', filter: 'gas' });
    expect(first.name).toBe('gas');
    expect(others.map(({ name }) => name)).toEqual(['coal_gas']);
  });

  it.each<[string, (entry: any) => string[]]>([
    ['areas', ({ aliases = [], code, eic, name }) => [code, name, eic, ...aliases]],
    ['fuels', ({ name }) => [name]],
    ['datasets', ({ id }) => [id]],
    ['terms', ({ term }) => [term]],
  ])('that is a name of one of the %s puts that one first', async (topic, namesOf) => {
    const fold = (name: string) => name.toLowerCase();
    const wrong: string[] = [];
    for (const name of (await entriesOf({ topic })).flatMap(namesOf)) {
      const [first] = await entriesOf({ topic, filter: name, limit: 1 });
      if (!namesOf(first).map(fold).includes(fold(name))) wrong.push(name);
    }
    expect(wrong).toEqual([]);
  });

  it('that is the id of a known issue puts it before one that mentions it', async () => {
    tools.setIssues(
      ISSUES.map((issue) => ({ ...issue, text: issue.id === 'issue-3' ? 'Follows issue-4.' : '' })),
    );
    const found = await entriesOf({ topic: 'known_issues', filter: 'issue-4' });
    expect(found.map(({ id }) => id)).toEqual(['issue-4', 'issue-3']);
  });

  it('that is a code without its signs still finds it', async () => {
    expect((await entriesOf({ topic: 'areas', filter: 'delu' })).map(({ code }) => code)).toEqual([
      'DE_LU',
    ]);
    expect((await entriesOf({ topic: 'datasets', filter: '12.1D' })).map(({ id }) => id)).toEqual([
      'prices',
    ]);
  });

  it('finds no word that only ends so, and no area by its neighbours', async () => {
    expect(await entriesOf({ topic: 'fuels', filter: 'ignite' })).toEqual([]);
    const codes = (await entriesOf({ topic: 'areas', filter: 'NO2' })).map(({ code }) => code);
    expect(codes).not.toContain('NO1');
    expect(codes).not.toContain('DK1');
  });

  it('that is a country finds the areas inside it, whatever they are called', async () => {
    const { data } = await list({ topic: 'areas', filter: 'Germany' });
    const codes = data.entries.map(({ code }: any) => code);
    expect(codes).toEqual(expect.arrayContaining(['DE', 'DE_LU', 'DE_50HzT', 'DE_Amprion']));
    expect(data).not.toHaveProperty('notice');
  });

  it('is not said to find nothing when only the page lies past the end', async () => {
    const { data } = await list({ topic: 'fuels', filter: 'coal', offset: 50 });
    expect(data.entries).toEqual([]);
    expect(data.notice).toMatch(/^offset 50 is past the end: there are \d rows\.$/);
  });

  it('finds the areas that report a dataset', async () => {
    const entries = await entriesOf({ topic: 'areas', filter: 'hydro_storage' });
    expect(entries.length).toBeGreaterThan(10);
    for (const { reports } of entries) expect(reports).toContain('hydro_storage');
  });

  it.each(['  ', ''])('that is blank counts as left out', async (filter) => {
    expect((await list({ topic: 'fuels', filter })).data.total_rows).toBe(21);
  });

  it.each(['???', '–', '- -', '"', '%'])(
    'that has no letter or digit, %s, is invalid',
    async (filter) => {
      for (const topic of ['datasets', 'areas', 'fuels', 'terms', 'known_issues']) {
        const { error, text } = await list({ topic, filter });
        expect(error?.reason).toBe('invalid_arguments');
        expect(text).toContain('filter');
      }
    },
  );

  it('is read without punctuation that stands alone', async () => {
    const { data } = await list({ topic: 'areas', filter: 'control area – Norway' });
    expect(data.entries).toEqual(
      (await list({ topic: 'areas', filter: 'control area Norway' })).data.entries,
    );
    expect(data.entries.length).toBeGreaterThan(0);
  });

  it.each([
    ['Frankreich', 'France', 'FR'],
    ['Pays\u2011Bas', 'Netherlands', 'NL'],
    ['Norvege', 'Norway', 'NO2'],
  ])('that is a country in another language, "%s", finds %s', async (filter, name, code) => {
    const foreign = await list({ topic: 'areas', filter });
    const english = await list({ topic: 'areas', filter: name });
    expect(foreign.data.entries).toEqual(english.data.entries);
    expect(foreign.data.entries.map((entry: { code: string }) => entry.code)).toContain(code);
    expect(foreign.data.notice).toContain(`"${filter}" is read as ${name}.`);
    expect(foreign.text).toContain(`is read as ${name}.`);
  });

  it('that finds nothing says so, with near names and the call that lists them all', async () => {
    const { data, error, text } = await list({ topic: 'areas', filter: 'Germny' });
    expect(error).toBeUndefined();
    expect(data).toMatchObject({ entries: [], total_rows: 0 });
    expect(data.notice).toContain('No entry of "areas" matches "Germny".');
    expect(data.notice).toContain('The nearest name is Germany.');
    expect(data.notice).toContain('Repeat the call without filter');
    expect(text).toContain('Repeat the call without filter');
    const several = await list({ topic: 'areas', filter: 'Southrn Norway' });
    expect(several.data.notice).toContain('The nearest names are Norway, Southern Norway, ');
    const other = await list({ topic: 'terms', filter: 'zebra' });
    expect(other.data.notice).toBe(
      'No entry of "terms" matches "zebra". Repeat the call without filter to list them all.',
    );
  });
});

describe('what is listed', () => {
  /** Calls the tool with all the names, at most a hundred at a time, and returns those it doesn't know. */
  async function unknownTo(tool: typeof searchOutages, names: readonly string[]) {
    const unknown: string[] = [];
    for (let i = 0; i < names.length; i += 100) {
      const areas = names.slice(i, i + 100);
      const { data, error } = await tools.call(tool, { areas, limit: 0 });
      expect(error).toBeUndefined();
      unknown.push(...data.unresolved.map(({ input }: any) => input));
    }
    return unknown;
  }

  it('as an area is taken by code, name, EIC code and alias', async () => {
    const areas = await entriesOf({ topic: 'areas' });
    for (const key of ['code', 'name', 'eic']) {
      expect(
        await unknownTo(
          searchOutages,
          areas.map((area) => area[key]),
        ),
      ).toEqual([]);
    }
    const aliases = areas.flatMap((area) => area.aliases ?? []);
    expect(aliases.length).toBeGreaterThan(100);
    expect(await unknownTo(searchOutages, aliases)).toEqual([]);
  });

  it('as a zone or neighbour of an area is an area itself', async () => {
    const areas = await entriesOf({ topic: 'areas' });
    const codes = new Set(areas.map(({ code }) => code));
    const named = areas.flatMap(({ neighbours = [], zones = [] }) => [...zones, ...neighbours]);
    expect(named.length).toBeGreaterThan(100);
    expect(named.filter((code) => !codes.has(code))).toEqual([]);
  });

  it('as a fuel is taken by name, published name and group', async () => {
    const fuels = await entriesOf({ topic: 'fuels' });
    const names = fuels.flatMap(({ groups, name, published_as }) => [
      name,
      published_as,
      ...groups,
    ]);
    const { data, error } = await tools.call(getInstalledCapacity, { fuels: names, limit: 0 });
    expect(error).toBeUndefined();
    expect(data.rows).toEqual([]);
  });

  it('as a dataset or as its tools exists', async () => {
    const datasets = await entriesOf({ topic: 'datasets' });
    const registered = new Set(toolDefinitions.map(({ name }) => name));
    for (const { tools: readers } of datasets) {
      for (const name of readers) expect(registered).toContain(name);
    }
    const ids = new Set(datasets.map(({ id }) => id));
    const reported = (await entriesOf({ topic: 'areas' })).flatMap(({ reports = [] }) => reports);
    expect([...new Set(reported)].filter((id) => !ids.has(id))).toEqual([]);
  });
});

describe('the pages', () => {
  it('together are the whole', async () => {
    const whole = await entriesOf({ topic: 'areas' });
    const paged: unknown[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const { data } = await list({ topic: 'areas', limit: 40, offset });
      paged.push(...data.entries);
      if (data.next_offset) {
        expect(data.notice).toBe(
          `Rows ${offset + 1} to ${data.next_offset} of 98. For the next page pass offset ${data.next_offset}, and keep the other arguments.`,
        );
      }
      offset = data.next_offset;
    }
    expect(paged).toEqual(whole);
    const past = await list({ topic: 'areas', offset: 98 });
    expect(past.data.notice).toBe('offset 98 is past the end: there are 98 rows.');
    expect((await list({ topic: 'areas', limit: 0 })).data).toMatchObject({
      entries: [],
      total_rows: 98,
    });
  });

  it('hold at most 1,000 entries', async () => {
    expect((await list({ topic: 'terms', limit: 1000 })).data.notice).toBeUndefined();
    expect((await list({ topic: 'terms', limit: 1001 })).data.notice).toContain('lowered to 1000');
    vi.stubEnv('EUROGRID_CLAMP_LIMITS', 'false');
    expect((await list({ topic: 'terms', limit: 1001 })).error?.reason).toBe('invalid_arguments');
  });
});
