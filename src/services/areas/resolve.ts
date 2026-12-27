/**
 * @fileoverview Turns area names, codes and EIC codes into areas, by what the caller is about to read (R1 to R3).
 * @module services/areas/resolve
 */

import { AREAS } from '@/data/areas.generated.js';
import { DATASETS } from '@/data/datasets.js';
import { nameKey, normalizeName } from '@/services/areas/normalize.js';
import { startOfDay } from '@/services/time/zones.js';
import type {
  AreaRecord,
  AreaResolution,
  AreaUse,
  DatasetId,
  Eic,
  Span,
} from '@/services/types.js';

const MAX_SUGGESTIONS = 3;

/** What an area has to publish to count for a use, when the caller names no dataset. */
const DATASET_OF_USE: Readonly<Partial<Record<AreaUse, DatasetId>>> = {
  price: 'prices',
  unit: 'units',
  imbalance: 'imbalance_prices',
  reserve: 'contracted_reserves',
};

/** One way to write an area. */
interface Spelling {
  key: string;
  record: AreaRecord;
  text: string;
  /** Empty for an EIC code, whose letters aren't words. */
  words: readonly string[];
}

const SPELLINGS: readonly Spelling[] = AREAS.flatMap((record) =>
  [record.name, record.code, ...record.aliases, record.eic].map((text) => ({
    key: nameKey(text),
    record,
    text,
    words: text === record.eic ? [] : normalizeName(text).split(' '),
  })),
);
const SPELLINGS_BY_KEY = Map.groupBy(SPELLINGS, ({ key }) => key);
const AREAS_BY_EIC = new Map(AREAS.map((area) => [area.eic, area]));

/** Languages spoken in these countries, whose names for them the runtime knows. */
const LANGUAGES: readonly string[] = [
  'bg',
  'bs',
  'ca',
  'cs',
  'da',
  'de',
  'el',
  'es',
  'et',
  'fi',
  'fr',
  'hr',
  'hu',
  'is',
  'it',
  'lt',
  'lv',
  'mk',
  'nb',
  'nl',
  'nn',
  'pl',
  'pt',
  'ro',
  'ru',
  'sk',
  'sl',
  'sq',
  'sr',
  'sr-Latn',
  'sv',
  'tr',
  'uk',
];
let countryNames: ReadonlyMap<string, AreaRecord> | undefined;

interface ResolveOptions {
  dataset?: DatasetId;
  use: AreaUse;
  window?: Span;
}
type ResolvedArea = Omit<AreaResolution['areas'][number], 'input'>;

/**
 * The areas `inputs` name, or every area of that use when it is undefined. With a window, an area's `span` is the part in
 * which it is valid and, when `dataset` is given, publishes that dataset; without one, ended areas count as closed. An area
 * without such a part is left out, unless the input named it and nothing else answers for it: then it has no `span`. An
 * area named twice comes once. Tools call it through `resolveAreaInput()`.
 */
export function resolveAreas(
  inputs: readonly string[] | undefined,
  opts: ResolveOptions,
): AreaResolution {
  const areas = new Map<Eic, AreaResolution['areas'][number]>();
  const unresolved: AreaResolution['unresolved'] = [];
  const notes = new Set<string>();
  const add = (input: string | null, area: ResolvedArea) => {
    if (!areas.has(area.record.eic)) areas.set(area.record.eic, { input, ...area });
    for (const note of areaNotes(area, opts)) notes.add(note);
  };

  if (inputs) {
    for (const input of inputs) {
      const named = areaNamed(input);
      if (!named) {
        unresolved.push({ input, closest: closestTo(input) });
        continue;
      }
      const chosen = choose(input, named, opts);
      for (const area of chosen) {
        const readAs =
          opts.use === 'reserve' ? undefined : readAsNote(named, area.record, chosen.length === 1);
        if (readAs) notes.add(`"${input}" is read as ${readAs}`);
        add(input, area);
      }
      const reporter = reporterFor(named, chosen, opts);
      if (reporter) notes.add(reporter);
    }
  } else {
    for (const record of AREAS) {
      const area = isOfUse(record, opts) ? openPart(record, opts) : undefined;
      if (area) add(null, area);
    }
  }
  return { areas: [...areas.values()], unresolved, notes: [...notes] };
}

/** The area with this EIC code. */
export function areaByEic(eic: Eic): AreaRecord | undefined {
  return AREAS_BY_EIC.get(eic);
}

/**
 * The part of a window in which the area is valid and, when a dataset is given, publishes it (R3). Undefined when there is
 * none. Whether the area reports the dataset at all is in `reports`.
 */
export function publishedPart(
  area: AreaRecord,
  window: Span,
  dataset?: DatasetId,
): Span | undefined {
  const dates = publishedDates(area, dataset);
  const from = dates.from ? startOfDay(dates.from, area.timeZone) : window.from;
  const to = dates.to ? startOfDay(dates.to, area.timeZone) : window.to;
  const part = { from: Math.max(from, window.from), to: Math.min(to, window.to) };
  return part.from < part.to ? part : undefined;
}

/** The dates of the dataset where the area has its own for it, else the area's. `to` is the first date after it. */
export function publishedDates(
  area: AreaRecord,
  dataset: DatasetId | undefined,
): { from?: string; to?: string } {
  return (dataset && area.published?.[dataset]) ?? area;
}

/**
 * Finds a name. The platform's own labels, such as `BZN|NO2`, also say which type of area is meant. A label of a name and a
 * code, such as `France (FR)` or `DE_LU (Germany-Luxembourg)`, has to mean one area, but its name can be one nobody else
 * uses, as in `Bosnia and Herz. (BA)`.
 */
export function areaNamed(input: string): AreaRecord | undefined {
  const label = input.trimEnd();
  const open = label.lastIndexOf('(');
  const before = label.slice(0, Math.max(open, 0)).trimEnd();
  const within = label.slice(open + 1, -1);
  const whole = areaSpelled(input);
  if (whole || !label.endsWith(')') || before === '' || within === '') return whole;
  const outer = areaSpelled(before);
  const inner = areaSpelled(within);
  const isCode = inner !== undefined && nameKey(within) === nameKey(inner.code);
  return outer === inner || (!outer && isCode) ? inner : undefined;
}

function areaSpelled(input: string): AreaRecord | undefined {
  const [, type, name = ''] = /^\s*(?:(BZN|CTA|CTY|SCA)\s*\|)?\s*(.*)$/isu.exec(input) ?? [];
  const spellings =
    SPELLINGS_BY_KEY.get(nameKey(name)) ??
    SPELLINGS_BY_KEY.get(nameKey(name.replace(/^the\s/i, ''))) ??
    [];
  const records = spellings
    .map(({ record }) => record)
    .filter(({ types }) => !type || types.some((own) => own === type.toUpperCase()));
  // The country's DK wins over the DK_CTA alias unless the caller specifies CTA.
  const known = records.find(({ types }) => types.includes('CTY')) ?? records[0];
  return known ?? (!type || type.toUpperCase() === 'CTY' ? countryNamed(name) : undefined);
}

/** A country by its name in one of its or its neighbours' languages: `Estland`, `Pays-Bas`. No two countries share one. */
function countryNamed(name: string): AreaRecord | undefined {
  countryNames ??= new Map(
    LANGUAGES.flatMap((language) => {
      const names = new Intl.DisplayNames([language], { fallback: 'none', type: 'region' });
      return AREAS.filter(({ types }) => types.includes('CTY')).flatMap((record) => {
        const own = names.of(record.country);
        return own ? [[nameKey(own), record] as const] : [];
      });
    }),
  );
  return countryNames.get(nameKey(name));
}

/** The areas that answer for a named one (R1), without those that are closed or silent while others aren't. */
function choose(input: string, named: AreaRecord, opts: ResolveOptions): ResolvedArea[] {
  const candidates = readsZones(named, opts.use)
    ? (named.zones ?? []).flatMap((eic) => areaByEic(eic) ?? [])
    : [named, ...predecessors(named, opts.dataset)];
  // Scheduling areas can be national, control areas or zones, even within one country's history.
  const exact = /^\s*SCA\s*\|/i.test(input) || nameKey(input) === nameKey(named.eic);
  if (opts.use === 'reserve' && named.types.includes('CTY') && !exact) {
    candidates.push(
      ...AREAS.filter(
        (area) => area !== named && area.country === named.country && area.types.includes('SCA'),
      ),
    );
  }
  const open = candidates.flatMap((record) => openPart(record, opts) ?? []);
  const reporting = open.filter(({ record }) => reports(record, opts));
  if (reporting.length > 0) return reporting;
  if (open.length > 0) return open;
  const current = candidates.filter(({ to }) => to === undefined);
  return (current.length > 0 ? current : candidates).map((record) => ({ record }));
}

/** Zones that published a dataset until their country took it over, as `DE_LU` did with German imbalance prices. */
function predecessors(named: AreaRecord, dataset: DatasetId | undefined): AreaRecord[] {
  const start = dataset && named.published?.[dataset]?.from;
  if (!start) return [];
  const zones = (named.zones ?? []).flatMap((eic) => areaByEic(eic) ?? []);
  return zones.filter((zone) => zone.published?.[dataset]?.to === start);
}

/** Whether a country or control area stands for its price zones. Control areas file their own outages and units. */
function readsZones(area: AreaRecord, use: AreaUse): boolean {
  if (!area.zones) return false;
  switch (use) {
    case 'price':
      return true;
    case 'outage':
    case 'unit':
      return area.types.includes('CTY');
    case 'imbalance':
      // Germany's control areas have volumes of their own. Italy's volume is national, but its prices are by zone.
      return (
        !area.reports.includes('imbalance_prices') &&
        (area.types.includes('CTY') || !area.reports.includes('imbalance_volumes'))
      );
    case 'national':
    case 'flow':
    case 'reserve':
      return false;
    default:
      return use satisfies never;
  }
}

function openPart(record: AreaRecord, { dataset, window }: ResolveOptions) {
  if (!window) return publishedDates(record, dataset).to ? undefined : { record };
  const span = publishedPart(record, window, dataset);
  return span && { record, span };
}

function reports(record: AreaRecord, { dataset, use }: ResolveOptions): boolean {
  // Notices come and go: an area without one in the files behind `reports` can file one any day.
  if (use === 'outage') return record.reports.length > 0;
  const needed = dataset ?? DATASET_OF_USE[use];
  return needed === undefined || record.reports.includes(needed);
}

/** Whether leaving out the areas includes this one: each part of the map once, at the level the use reads. */
function isOfUse(record: AreaRecord, opts: ResolveOptions): boolean {
  if (!reports(record, opts)) return false;
  switch (opts.use) {
    case 'national':
    case 'flow':
      return record.types.includes('CTY');
    case 'price':
    case 'outage':
    case 'unit':
      return record.types.includes('BZN');
    case 'imbalance':
    case 'reserve':
      return true;
    default:
      return opts.use satisfies never;
  }
}

const labelOf = ({ code, name }: AreaRecord): string => `${code} (${name})`;

/** How a country name was read, where its zone is another area or also covers others. */
function readAsNote(named: AreaRecord, zone: AreaRecord, isOnly: boolean): string | undefined {
  if (zone === named) return;
  const liesIn = (area: AreaRecord | undefined) => area?.zones?.includes(zone.eic) === true;
  const sharers = AREAS.filter(
    (area) =>
      liesIn(area) &&
      area !== named &&
      area.eic !== named.parent &&
      !(area.parent && liesIn(areaByEic(area.parent))),
  ).map(({ name }) => name);
  if (sharers.length > 0) {
    return `${labelOf(zone)}, a price zone it shares with ${sharers.join(' and ')}.`;
  }
  return isOnly ? `${labelOf(zone)}.` : undefined;
}

/** What an answer that uses the area has to say: its note on the dataset, and the dates its data is limited to. */
function areaNotes(area: ResolvedArea, { dataset, window }: ResolveOptions): string[] {
  const { note } = area.record;
  const notes = note && note.dataset === dataset ? [note.text] : [];
  const { from, to } = publishedDates(area.record, dataset);
  const isWhole =
    window && area.span && area.span.from === window.from && area.span.to === window.to;
  if (isWhole || !(to || (window && from))) return notes;

  const subject = dataset ? `data for "${DATASETS[dataset].title}"` : 'data';
  const range = [from && `from ${from}`, to && `until ${dayBefore(to)}`].filter(Boolean).join(' ');
  return [...notes, `${labelOf(area.record)} has ${subject} only ${range}.`];
}

/** Points to the country where a named zone has nothing in this dataset, or only for a part of the window, and it has more. */
function reporterFor(
  named: AreaRecord,
  chosen: readonly ResolvedArea[],
  opts: ResolveOptions,
): string | undefined {
  const country = named.parent && areaByEic(named.parent);
  if (!country || !opts.dataset || chosen.some(({ record }) => record !== named)) return;
  const { window } = opts;
  const isCut =
    window && chosen.some(({ span }) => span?.from !== window.from || span.to !== window.to);
  if (isCut && country.zones?.some((eic) => eic !== named.eic)) {
    return `For other dates ask for "${country.name}".`;
  }
  if (reports(named, opts) || !reports(country, opts)) return;
  return `${labelOf(named)} doesn't publish "${DATASETS[opts.dataset].title}" now. "${country.name}" does.`;
}

function dayBefore(date: string): string {
  return new Date(Date.parse(date) - 86_400_000).toISOString().slice(0, 10);
}

/** Up to three spellings near a name that matched nothing, or that fits several areas. */
function closestTo(input: string): string[] {
  const key = nameKey(input);
  const words = normalizeName(input).split(' ');
  const ranked = SPELLINGS.flatMap((spelling) => {
    const rank = nearness(words, key, spelling);
    return rank === undefined ? [] : [{ rank, spelling }];
  }).sort((a, b) => a.rank - b.rank);

  const closest = new Map<Eic, string>();
  for (const { spelling } of ranked) {
    if (closest.size === MAX_SUGGESTIONS) break;
    if (!closest.has(spelling.record.eic)) closest.set(spelling.record.eic, spelling.text);
  }
  return [...closest.values()];
}

/** Lower is nearer: a name inside the input, longest first, then the input as part of a name, then typing errors. */
function nearness(words: readonly string[], key: string, spelling: Spelling): number | undefined {
  const isTelling = (word: string) => word.length > 2 || /\d/.test(word);
  if (spelling.words.every((word) => words.includes(word)) && spelling.words.some(isTelling)) {
    return 1 / spelling.key.length;
  }
  if (
    words.some(isTelling) &&
    words.every((word) => spelling.words.some((own) => own.startsWith(word)))
  ) {
    return 1 - 1 / spelling.words.length;
  }
  const allowed = key.length < 3 ? 0 : key.length < 6 ? 1 : key.length < 10 ? 2 : 3;
  // One letter more or less turns a code into another country's; one wrong character is a typing error.
  const allowedLength = key.length < 4 ? 0 : allowed;
  if (Math.abs(key.length - spelling.key.length) > allowedLength) return;
  const errors = editDistance(key, spelling.key);
  return errors <= allowed ? errors : undefined;
}

/** Letters to add, drop, replace or swap with a neighbour to turn one text into the other. */
function editDistance(a: string, b: string): number {
  let beforeLast: number[] = [];
  let last = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const isSame = a[i - 1] === b[j - 1];
      const isSwap = i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1];
      row[j] = Math.min(
        (row[j - 1] as number) + 1,
        (last[j] as number) + 1,
        (last[j - 1] as number) + (isSame ? 0 : 1),
        isSwap ? (beforeLast[j - 2] as number) + 1 : Number.POSITIVE_INFINITY,
      );
    }
    beforeLast = last;
    last = row;
  }
  return last[b.length] as number;
}
