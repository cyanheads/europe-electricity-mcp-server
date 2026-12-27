/**
 * @fileoverview eurogrid_list_reference: names, codes, datasets, announced problems and terms. Needs neither an account
 * nor the cache.
 * @module mcp-server/tools/definitions/list-reference
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { AREAS } from '@/data/areas.generated.js';
import { DATASETS } from '@/data/datasets.js';
import { FUELS } from '@/data/fuels.js';
import { TERMS } from '@/data/terms.js';
import { countLimit } from '@/mcp-server/tools/count-limit.js';
import { AREA_TYPES, notify } from '@/mcp-server/tools/envelope.js';
import { offsetInput, requiredChoiceInput, wordInput } from '@/mcp-server/tools/inputs.js';
import { noticeFields, noticeTrailer } from '@/mcp-server/tools/output-schemas.js';
import { pageNotice, pageOf } from '@/mcp-server/tools/page.js';
import { formatAnswer } from '@/mcp-server/tools/render.js';
import { getServices } from '@/services/app-services.js';
import { nameKey, normalizeName } from '@/services/areas/normalize.js';
import { areaByEic, areaNamed, resolveAreas } from '@/services/areas/resolve.js';
import type { AreaRecord, Eic } from '@/services/types.js';

const LIMIT = countLimit({ default: 100, cap: 1000 });
const TOPICS = ['areas', 'fuels', 'datasets', 'known_issues', 'terms'] as const;
type Topic = (typeof TOPICS)[number];

const entrySchema = z
  .object({
    code: z.string().optional().describe('Areas: code to pass as area.'),
    name: z.string().optional().describe('Areas and fuels: name to pass.'),
    eic: z
      .string()
      .optional()
      .describe(
        'Areas: the EIC used by ENTSO-E. DK identifies Denmark and DK_CTA its control area.',
      ),
    types: z
      .array(z.enum(['price_zone', 'control_area', 'country', 'scheduling_area']))
      .optional()
      .describe('Areas: what the area is.'),
    country: z.string().optional().describe('Areas: ISO 3166-1 alpha-2 code.'),
    zones: z
      .array(z.string())
      .optional()
      .describe('Areas: price zones inside this country or control area.'),
    neighbours: z
      .array(z.string())
      .optional()
      .describe('Areas: price zones it shares a border or cable with.'),
    time_zone: z.string().optional().describe('Areas: clock of its dates, except for prices.'),
    market_day_zone: z.string().optional().describe('Areas: clock of its dates for prices.'),
    aliases: z.array(z.string()).optional().describe('Areas: other names that work.'),
    valid_from: z.string().optional().describe('Areas: first date it is in use.'),
    valid_to: z.string().optional().describe('Areas: first date it is no longer in use.'),
    reports: z
      .array(z.string())
      .optional()
      .describe('Areas: ids of the datasets with values for it, now or in the past.'),
    published_as: z.string().optional().describe('Fuels: name on the platform.'),
    groups: z.array(z.string()).optional().describe('Fuels: groups that include it.'),
    id: z.string().optional().describe('Datasets and known issues: id.'),
    title: z.string().optional().describe('Datasets and known issues: title.'),
    number: z.string().optional().describe('Datasets: number in Regulation (EU) 543/2013.'),
    first_period: z
      .string()
      .optional()
      .describe('Datasets: first month or year on file. all: one file holds every period.'),
    due: z.string().optional().describe('Datasets: when values are published.'),
    licence: z
      .enum(['cc_by_4_0', 'platform_terms'])
      .optional()
      .describe('Datasets: CC BY 4.0, or the terms of the Transparency Platform.'),
    tools: z.array(z.string()).optional().describe('Datasets: tools that read it.'),
    category: z.string().optional().describe('Known issues: kind of problem.'),
    text: z
      .string()
      .optional()
      .describe(
        'Known issues: what the platform wrote. [image] stands for a picture that only the page shows, often the list of areas.',
      ),
    reported: z.string().optional().describe('Known issues: date it was reported.'),
    updated: z.string().optional().describe('Known issues: date of the last update.'),
    url: z.string().optional().describe('Known issues: link.'),
    term: z.string().optional().describe('Terms: the term.'),
    definition: z.string().optional().describe('Terms: what it means here.'),
  })
  .describe('One entry, with the fields of its topic.');
type Entry = z.infer<typeof entrySchema>;

export const listReference = tool('eurogrid_list_reference', {
  title: 'eurogrid_list_reference',
  description:
    'Look up what the other eurogrid tools accept and mean: areas with codes, zones and neighbours, fuels and fuel groups, datasets with their start and publication delay, open data problems the platform has announced, and definitions of terms. Needs no account.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    topic: requiredChoiceInput(
      TOPICS,
      'What to list. known_issues is read live; the rest is built in.',
    ),
    filter: wordInput(
      'Norway',
      'Words that must all appear in an entry, ignoring case and accents; the start of a word is enough. Areas are found by name, code, country, type and the datasets they report: "norway", "control area", "hydro_storage".',
    ),
    limit: LIMIT.schema,
    offset: offsetInput,
  }),
  inputAliases: { name: 'filter', query: 'filter', search: 'filter' },
  output: z.object({
    topic: z.enum(TOPICS).describe('The topic listed.'),
    entries: z.array(entrySchema).describe('The entries, an exact match first.'),
    total_rows: z.number().int().describe('Entries that match, not only this page.'),
    next_offset: z
      .number()
      .int()
      .optional()
      .describe('offset of the next page; absent on the last one.'),
  }),
  enrichment: noticeFields,
  enrichmentTrailer: noticeTrailer,
  errors: [
    {
      reason: 'issues_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      thrownBy: 'service',
      retryable: true,
      when: "The platform's list of known issues can't be read.",
      recovery: 'Repeat the call in a few minutes; the other topics are built in and still work.',
    },
  ],

  async handler({ filter, limit: rows, offset, topic }, ctx) {
    const { limit, notice: lowered } = LIMIT.apply(rows);
    const listed = await entriesOf(topic, ctx.signal);
    let found = filter === undefined ? listed : matching(listed, filter);
    // A country's name in another language isn't in its entry. The data tools read it, so this one does too.
    const meant =
      topic === 'areas' && filter !== undefined && found.length === 0
        ? areaNamed(filter)
        : undefined;
    if (meant) found = matching(listed, meant.name);
    const { rows: entries, ...page } = pageOf(
      found.map(({ entry }) => entry),
      offset,
      limit,
    );
    notify(
      ctx,
      lowered,
      meant && `"${filter}" is read as ${meant.name}.`,
      filter !== undefined && found.length === 0
        ? nothingFound(topic, filter)
        : pageNotice({ rows: entries, ...page }, offset),
    );
    return { topic, entries: topic === 'areas' ? structuredClone(entries) : entries, ...page };
  },
  format: (result) =>
    formatAnswer(result, { records: result.topic === 'known_issues' ? ['entries'] : [] }),
});

/** An entry and the normalized keys and word prefixes searched by a filter. */
interface Listed {
  entry: Entry;
  keys: readonly string[];
  text: string;
}

// The area registry is fixed at build time. Resolve aliases and normalize names once, then copy only the page returned.
const LISTED_AREAS = AREAS.map(areaEntry);

async function entriesOf(topic: Topic, signal: AbortSignal): Promise<Listed[]> {
  switch (topic) {
    case 'areas':
      return LISTED_AREAS;
    case 'fuels':
      return FUELS.map(({ groups, name, publishedAs }) =>
        listed({ name, published_as: publishedAs, groups: [...groups] }, [name]),
      );
    case 'datasets':
      return Object.values(DATASETS).map(
        ({ due, firstPeriod, id, licence, number, title, tools }) =>
          listed(
            {
              id,
              title,
              ...(number && { number }),
              first_period: firstPeriod,
              due,
              licence,
              tools: [...tools],
            },
            [id, number],
          ),
      );
    case 'known_issues':
      return (await getServices().knownIssues.list(signal)).map((issue) =>
        listed({ ...issue }, [issue.id]),
      );
    case 'terms':
      return TERMS.map(({ definition, term }) => listed({ term, definition }, [term]));
    default:
      return topic satisfies never;
  }
}

function listed(
  entry: Entry,
  names: readonly string[],
  text = Object.values(entry).flat().join(' '),
): Listed {
  return { entry, keys: names.map(nameKey), text: ` ${normalizeName(text)}` };
}

/** Zones and neighbours aren't searched: "NO2" means that zone, not the areas around it. */
function areaEntry(area: AreaRecord): Listed {
  const { aliases, code, country, eic, name, reports } = area;
  const types = area.types.map((type) => AREA_TYPES[type]);
  const parent = area.parent && areaByEic(area.parent)?.name;
  return listed(
    {
      code,
      name,
      eic,
      types,
      country,
      ...(area.zones && { zones: codesOf(area.zones) }),
      ...(area.neighbours.length > 0 && { neighbours: codesOf(area.neighbours) }),
      time_zone: area.timeZone,
      market_day_zone: area.marketZone,
      ...(aliases.length > 0 && {
        aliases: aliases.map((alias) => (areaNamed(alias) === area ? alias : `CTA|${alias}`)),
      }),
      ...(area.from && { valid_from: area.from }),
      ...(area.to && { valid_to: area.to }),
      ...(reports.length > 0 && { reports: [...reports] }),
    },
    [code, name, eic, ...aliases],
    [code, name, parent, eic, country, ...types, ...aliases, ...reports].join(' '),
  );
}

function codesOf(eics: readonly Eic[]): string[] {
  return eics.flatMap((eic) => areaByEic(eic)?.code ?? []);
}

/**
 * Entries with every word of the filter at the start of a word, those named exactly so before the others. The parts of a
 * code, such as `12.1.D` or `DE-LU`, have to follow each other.
 */
function matching(entries: readonly Listed[], filter: string): Listed[] {
  const words = filter.split(/\s+/).map(normalizeName).filter(Boolean);
  const key = nameKey(filter);
  const exact: Listed[] = [];
  const other: Listed[] = [];
  for (const entry of entries) {
    if (entry.keys.includes(key)) exact.push(entry);
    else if (words.length && words.every((word) => entry.text.includes(` ${word}`)))
      other.push(entry);
  }
  return [...exact, ...other];
}

function nothingFound(topic: Topic, filter: string): string {
  const near = topic === 'areas' ? resolveAreas([filter], { use: 'price' }).unresolved : [];
  const names = near.flatMap(({ closest }) => closest);
  const hint =
    names.length > 0
      ? ` The nearest ${names.length === 1 ? 'name is' : 'names are'} ${names.join(', ')}.`
      : '';
  return `No entry of "${topic}" matches "${filter}".${hint} Repeat the call without filter to list them all.`;
}
