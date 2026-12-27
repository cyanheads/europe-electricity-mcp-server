/**
 * @fileoverview Writes `src/data/areas.generated.ts` from published CSV files and `areas.curated.ts`.
 * @module scripts/generate-areas
 *   Reads a directory of unpacked File Library files, at least one per dataset, and takes from them each area's types,
 *   the datasets it appears in, and the borders between price zones. Everything else comes from the curated table.
 *   Use recent months: `reports` should say what an area publishes now. Fails, listing every problem, when an area
 *   has no curated entry, a code differs, a reference leads nowhere, or two areas share a name.
 *
 * @example
 * // bun run scripts/generate-areas.ts <directory>
 */
import { execFileSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DATASETS } from '@/data/datasets.js';
import { nameKey } from '@/services/areas/normalize.js';
import type { AreaRecord, AreaType, DatasetId, Eic } from '@/services/types.js';
import { CURATED_AREAS, type CuratedArea, OPENED_BORDERS, SHARED_NAMES } from './areas.curated.js';

const OUTPUT = 'src/data/areas.generated.ts';
const AREA_TYPES: readonly AreaType[] = ['BZN', 'CTA', 'CTY', 'SCA'];
const DATASET_IDS = Object.keys(DATASETS) as DatasetId[];

/** What the files say about one area. */
interface SeenArea {
  codes: Set<string>;
  datasets: Set<DatasetId>;
  types: Set<AreaType>;
}

interface Scan {
  areas: Map<Eic, SeenArea>;
  /** `out>in` for every price zone pair in the flow and schedule files. */
  borders: Set<string>;
}

function datasetOf(file: string): DatasetId | undefined {
  const name = /^(?:\d{4}_(?:\d{2}_)?)?(.+)_r[\d.]+\.csv$/.exec(file)?.[1];
  return DATASET_IDS.find((id) => {
    const { folderTitle, number } = DATASETS[id];
    return name === (number ? `${folderTitle}_${number}` : folderTitle);
  });
}

function record(
  scan: Scan,
  dataset: DatasetId,
  eic: Eic,
  code: string,
  types: readonly AreaType[],
): void {
  const seen: SeenArea = scan.areas.get(eic) ?? {
    codes: new Set(),
    datasets: new Set(),
    types: new Set(),
  };
  seen.datasets.add(dataset);
  if (code) seen.codes.add(code);
  for (const type of types) seen.types.add(type);
  scan.areas.set(eic, seen);
}

const typesOf = (published: string): AreaType[] =>
  AREA_TYPES.filter((type) => published.split('/').includes(type));

/** The lines of a file. `node:readline` on Bun now and then adds a blank one in files of this size. */
async function* linesOf(path: string): AsyncGenerator<string> {
  let rest = '';
  for await (const chunk of createReadStream(path, 'utf8') as AsyncIterable<string>) {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop() ?? '';
    yield* lines;
  }
  if (rest !== '') yield rest;
}

async function scanFile(path: string, dataset: DatasetId, scan: Scan): Promise<void> {
  const done = new Set<string>();
  let columns: number[] | undefined;
  let read: ((fields: readonly string[]) => void) | undefined;

  for await (const line of linesOf(path)) {
    const fields = line.split('\t');
    if (!read || !columns) {
      const header = fields.map((name) => name.trim());
      const names = (prefix: string) => [
        `${prefix}AreaCode`,
        `${prefix}AreaMapCode`,
        `${prefix}AreaTypeCode`,
      ];
      const wanted = header.includes('AreaCodes')
        ? ['AreaCodes', 'AreaMapCodes']
        : header.includes('OutAreaCode')
          ? [...names('Out'), ...names('In')]
          : names('');
      columns = wanted.map((name) => {
        const index = header.indexOf(name);
        if (index < 0) throw new Error(`${path} has no column ${name}`);
        return index;
      });
      read = readerFor(wanted.length, dataset, scan);
      continue;
    }
    const values = columns.map((index) => fields[index] ?? '');
    const key = values.join('\t');
    if (done.has(key)) continue;
    done.add(key);
    read(values);
  }
}

/** Reads one row's area columns: an assets row (2), an area row (3) or a border row (6). */
function readerFor(
  width: number,
  dataset: DatasetId,
  scan: Scan,
): (values: readonly string[]) => void {
  if (width === 2) {
    // An asset on a border names both ends, joined by a slash. Types are joined the same way and can't be told apart.
    return ([eics = '', codes = '']) => {
      const ends = codes.split('/');
      for (const [index, eic] of eics.split('/').entries()) {
        record(scan, dataset, eic, ends[index] ?? '', []);
      }
    };
  }
  if (width === 3) {
    return ([eic = '', code = '', type = '']) => record(scan, dataset, eic, code, typesOf(type));
  }
  return ([out = '', outCode = '', outType = '', into = '', intoCode = '', intoType = '']) => {
    const outTypes = typesOf(outType);
    const intoTypes = typesOf(intoType);
    // A BZA-only endpoint groups several borders (PLC). Offers attach only to exact area pairs.
    if (dataset === 'offered_capacity' && (outType === 'BZA' || intoType === 'BZA')) return;
    record(scan, dataset, out, outCode, outTypes);
    record(scan, dataset, into, intoCode, intoTypes);
    const isBorderFile = dataset === 'flows' || dataset === 'schedules';
    if (isBorderFile && outTypes.includes('BZN') && intoTypes.includes('BZN')) {
      scan.borders.add(`${out}>${into}`);
    }
  };
}

async function scanDirectory(directory: string): Promise<Scan> {
  const scan: Scan = { areas: new Map(), borders: new Set() };
  const found = new Set<DatasetId>();
  for (const file of (await readdir(directory)).sort()) {
    const dataset = datasetOf(file);
    if (!dataset) continue;
    found.add(dataset);
    await scanFile(join(directory, file), dataset, scan);
  }
  const missing = DATASET_IDS.filter((id) => !found.has(id));
  if (missing.length > 0) throw new Error(`No file for: ${missing.join(', ')}`);
  return scan;
}

/** Lookups within the curated table always use the unique output code. */
function byCode(code: string): CuratedArea | undefined {
  return CURATED_AREAS.find((area) => area.code === code);
}

function findProblems(scan: Scan): string[] {
  const problems: string[] = [];
  const curated = new Map(CURATED_AREAS.map((area) => [area.eic, area]));
  if (curated.size !== CURATED_AREAS.length) problems.push('Two curated entries have one EIC.');
  if (new Set(CURATED_AREAS.map(({ code }) => code)).size !== curated.size) {
    problems.push('Two curated entries have one output code.');
  }

  for (const [eic, seen] of scan.areas) {
    const area = curated.get(eic);
    const codes = [...seen.codes].join(', ');
    if (!area) {
      problems.push(`${eic} (${codes}; ${[...seen.types].join('/')}) has no curated entry.`);
    } else if (
      seen.codes.size > 1 ||
      (seen.codes.size === 1 && !seen.codes.has(area.mapCode ?? area.code))
    ) {
      problems.push(
        `${eic} is ${area.mapCode ?? area.code} in the curated table and ${codes} in the files.`,
      );
    }
  }

  const typesIn = (area: CuratedArea) => [
    ...(area.types ?? []),
    ...(scan.areas.get(area.eic)?.types ?? []),
  ];
  const owners = new Map<string, CuratedArea>();
  const shared = new Set(SHARED_NAMES.map(nameKey));
  for (const area of CURATED_AREAS) {
    if (typesIn(area).length === 0) problems.push(`${area.code} has no type.`);
    if (area.parent && !byCode(area.parent)) {
      problems.push(`${area.code} has the parent ${area.parent}, which isn't in the table.`);
    }
    for (const code of [...(area.zones ?? []), ...(area.neighbours ?? [])]) {
      const zone = byCode(code);
      if (!zone || !typesIn(zone).includes('BZN')) {
        problems.push(`${area.code} lists ${code}, which isn't a price zone.`);
      }
    }
    for (const id of Object.keys(area.published ?? {}) as DatasetId[]) {
      if (!area.reports?.includes(id) && !scan.areas.get(area.eic)?.datasets.has(id)) {
        problems.push(`${area.code} has dates for ${id}, which it doesn't report.`);
      }
    }
    for (const name of [area.eic, area.code, area.name, ...area.aliases]) {
      const key = nameKey(name);
      const owner = owners.get(key);
      if (owner && owner !== area && !shared.has(key)) {
        problems.push(`"${name}" names both ${owner.eic} and ${area.eic}.`);
      }
      owners.set(key, area);
    }
  }
  return problems;
}

/**
 * Zones on the other side of each zone's borders. A border counts when the files hold it in both directions. Where a
 * zone borders both another zone and a part of it, the part stays if it has prices, otherwise the whole does.
 */
function neighboursOf(scan: Scan): Map<Eic, Set<Eic>> {
  const borders = [...scan.borders].map((pair) => pair.split('>') as [Eic, Eic]);
  const parentOf = new Map(
    CURATED_AREAS.map((area) => [area.eic, area.parent && byCode(area.parent)?.eic]),
  );
  const hasPrices = (eic: Eic) => scan.areas.get(eic)?.datasets.has('prices') === true;
  const isOtherLevel = (from: Eic, to: Eic): boolean => {
    const parent = parentOf.get(to);
    if (parent && scan.borders.has(`${from}>${parent}`) && !hasPrices(to)) return true;
    return borders.some(([a, part]) => a === from && parentOf.get(part) === to && hasPrices(part));
  };

  const neighbours = new Map<Eic, Set<Eic>>();
  const add = (from: Eic, to: Eic) =>
    neighbours.set(from, (neighbours.get(from) ?? new Set<Eic>()).add(to));
  for (const [from, to] of borders) {
    if (!scan.borders.has(`${to}>${from}`)) continue;
    if (!isOtherLevel(from, to) && !isOtherLevel(to, from)) add(from, to);
  }
  for (const area of CURATED_AREAS) {
    for (const eic of eicsOf(area.neighbours)) {
      add(area.eic, eic);
      add(eic, area.eic);
    }
  }
  return neighbours;
}

/** Dated borders that the table doesn't have, whose date would go unused. */
function unknownBorders(neighbours: ReadonlyMap<Eic, ReadonlySet<Eic>>): string[] {
  return OPENED_BORDERS.flatMap(({ zones: [one, other] }) => {
    const [from] = eicsOf([one]);
    const [to] = eicsOf([other]);
    const isKnown = from && to && neighbours.get(from)?.has(to);
    return isKnown ? [] : [`${one} and ${other} have an opening date but no border.`];
  });
}

/** EICs for codes already checked by `findProblems`. */
const eicsOf = (codes: readonly string[] = []): Eic[] =>
  codes.flatMap((code) => byCode(code)?.eic ?? []);

function buildRecords(scan: Scan): AreaRecord[] {
  const neighbours = neighboursOf(scan);
  const codeOf = new Map(CURATED_AREAS.map((area) => [area.eic, area.code]));
  const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const compareEic = (a: Eic, b: Eic) =>
    compareText(codeOf.get(a) ?? '', codeOf.get(b) ?? '') || compareText(a, b);

  return CURATED_AREAS.toSorted((a, b) => compareEic(a.eic, b.eic)).map((area) => {
    const seen = scan.areas.get(area.eic);
    const opened = OPENED_BORDERS.flatMap(({ from, zones }) => {
      const [other] = zones.includes(area.code) ? zones.filter((code) => code !== area.code) : [];
      return eicsOf(other ? [other] : []).map((eic): [Eic, string] => [eic, from]);
    });
    const [parent] = eicsOf(area.parent ? [area.parent] : []);
    return {
      eic: area.eic,
      code: area.code,
      name: area.name,
      country: area.country,
      types: AREA_TYPES.filter((type) => seen?.types.has(type) || area.types?.includes(type)),
      timeZone: area.timeZone,
      marketZone: area.marketZone ?? 'Europe/Brussels',
      aliases: area.aliases,
      ...(parent && { parent }),
      ...(area.zones && { zones: eicsOf(area.zones) }),
      ...(area.from && { from: area.from }),
      ...(area.to && { to: area.to }),
      neighbours: [...(neighbours.get(area.eic) ?? [])].sort(compareEic),
      ...(opened.length > 0 && { neighbourSince: Object.fromEntries(opened) }),
      reports: DATASET_IDS.filter((id) => seen?.datasets.has(id) || area.reports?.includes(id)),
      ...(area.published && { published: area.published }),
      ...(area.note && { note: area.note }),
    };
  });
}

function render(records: readonly AreaRecord[]): string {
  const source = `/**
 * @fileoverview Every electricity area: codes, names, types, clocks, parents, price zones, neighbours, and datasets.
 * @module data/areas.generated
 *
 * Generated from published files and \`scripts/areas.curated.ts\`. Don't edit it: change the curated table, then run
 * \`bun run scripts/generate-areas.ts <directory of unpacked CSV files>\`.
 */

import type { AreaRecord } from '@/services/types.js';

/**
 * Every area, sorted by code. \`neighbours\` are price zones and include zones that have ended and borders that opened late,
 * so check \`from\`, \`to\` and \`neighbourSince\`; an area that isn't a price zone, or whose \`zones\` carry its borders, has none.
 */
export const AREAS: readonly AreaRecord[] = ${JSON.stringify(records)};
`;
  return execFileSync('bunx', ['biome', 'format', `--stdin-file-path=${OUTPUT}`], {
    encoding: 'utf8',
    input: source,
  });
}

const [directory] = process.argv.slice(2);
if (!directory) {
  console.error('Usage: bun run scripts/generate-areas.ts <directory of unpacked CSV files>');
  process.exit(2);
}
const scan = await scanDirectory(directory);
const problems = [...findProblems(scan), ...unknownBorders(neighboursOf(scan))];
if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
const records = buildRecords(scan);
await writeFile(OUTPUT, render(records));
console.log(`${OUTPUT}: ${records.length} areas, ${scan.areas.size} of them in the files.`);
