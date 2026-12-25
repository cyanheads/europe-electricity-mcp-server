/**
 * @fileoverview Matches a plant or unit name against the registry (R19).
 * @module services/units/match
 */

import { normalizeName } from '@/services/areas/normalize.js';
import { areaByEic } from '@/services/areas/resolve.js';
import type { UnitRecord } from '@/services/types.js';
import type { UnitIndex } from '@/services/units/registry.js';

/** Words for a unit, which one operator writes before its number and the next leaves out. */
const WORD_FOR_UNIT = /^(?:unit|block|blok|reactor)$/;

/** The words that tell units of one plant apart: `1`, `2B`, `C`, `G21`, `IV`. */
const UNIT_NUMBER = /^(?:\d+\p{L}?|\p{L}\d*|[ivx]+)$/u;

/** From 1 on. */
const ROMAN_NUMERALS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];
const NUMERAL = /(?<![\p{L}\p{N}])(?:\d{1,2}|[ivx]{1,4})(?![\p{L}\p{N}])/giu;

/** Letters that operators also write as two: `Völklingen` is filed as `Voelklingen`. */
const TWO_LETTERS: ReadonlyMap<string, string> = new Map([
  ['ä', 'ae'],
  ['ö', 'oe'],
  ['ü', 'ue'],
  ['ø', 'oe'],
  ['å', 'aa'],
]);

/** A way the registry writes, or once wrote, a unit. */
interface Spelling {
  placeWords: readonly string[];
  plantKeys: readonly string[];
  record: UnitRecord;
  unitKeys: readonly string[];
  /** Of the unit's name, then of the plant's. */
  words: readonly string[];
}

/** Lookups by name over the registry. */
export type UnitMatcher = Pick<UnitIndex, 'closest' | 'match'>;
type Match = ReturnType<UnitMatcher['match']>;

/**
 * Finds units by code or name: a unit's or plant's code, a unit's whole name, a plant's whole name, then names in which
 * every word of the input starts a word, then places in the same way, since Czech plants are filed under abbreviations. The
 * first of these that finds anything decides, but a unit's whole name also takes in sibling units sharing its `plantCode`
 * whose plant name matches the input, and a name that finds only plants without units goes on to units of that name and
 * stands for the plants when there are none, or when those belong to several. Units come as `newestOf()` gives them. A
 * record for a plant without units stands for the plant's units where it has any. When units belong to several plants the
 * answer is ambiguous, but plants that never list a unit, or only cancelled ones, give way to the others: they have no output.
 *
 * What finds nothing is looked for again with its Roman numerals as figures and its figures as Roman numerals: `ALMARAZ 1` is
 * also written "Almaraz I". That comes first where only the other way is a whole name, since "I" can be a letter as well.
 */
export function unitMatcher(
  records: readonly UnitRecord[],
  newestOf: (unitCode: string) => UnitRecord | undefined,
): UnitMatcher {
  const spellings = spellingsOf(records);
  const unitsOf = Map.groupBy(
    records.filter((record) => !isPlantOnly(record)),
    ({ plantCode }) => plantCode,
  );
  const codesOf = (record: UnitRecord): string[] =>
    (isPlantOnly(record) && unitsOf.get(record.plantCode)?.map(({ unitCode }) => unitCode)) || [
      record.unitCode,
    ];

  /** What the unit codes that each test finds come to. Takes no more of them than it needs. */
  const decide = (found: Iterable<ReadonlySet<string>>): Match => {
    let i = 0;
    let idle: Match | undefined;
    for (const codes of found) {
      const isByCode = i++ < 2;
      const units = [...codes]
        .flatMap((each) => newestOf(each) ?? [])
        .sort((a, b) => nameOf(a).localeCompare(nameOf(b), 'en', { numeric: true }));
      if (units.length === 0) continue;
      if (isByCode) return { kind: 'units', units };

      const plants = [...Map.groupBy(units, plantOf).values()];
      const working = plants.filter((plant) => plant.some(canProduce));
      const fitting = working.length > 0 ? working : plants;
      const match: Match = {
        kind: fitting.length === 1 ? 'units' : 'ambiguous',
        units: fitting.flat(),
      };
      if (!units.every(isPlantOnly)) return (match.kind === 'ambiguous' && idle) || match;
      idle ??= match;
    }
    return idle ?? { kind: 'none' };
  };

  const matchAmong = (some: readonly Spelling[], input: string): Match => {
    const tests = testsFor(input);
    const byPlant = tests[3];
    return decide(
      tests.entries().map(([i, test]) => {
        const hit = some.filter(test);
        if (i === 2 && hit.length > 0) {
          const plants = new Set(
            hit.flatMap(({ record: { plantCode } }) => (plantCode === null ? [] : [plantCode])),
          );
          if (plants.size > 0) {
            for (const spelling of some) {
              const { plantCode } = spelling.record;
              if (plantCode !== null && plants.has(plantCode) && byPlant(spelling)) {
                hit.push(spelling);
              }
            }
          }
        }
        return new Set(hit.flatMap(({ record }) => codesOf(record)));
      }),
    );
  };
  const isWhole = (input: string) =>
    testsFor(input)
      .slice(0, WHOLE_NAME_TESTS)
      .some((test) => spellings.some(test));
  const match: UnitMatcher['match'] = (input) => {
    const other = withOtherNumerals(input);
    if (other === input) return matchAmong(spellings, input);
    const isOtherFirst = !isWhole(input) && isWhole(other);
    const found = matchAmong(spellings, isOtherFirst ? other : input);
    return found.kind === 'none' ? matchAmong(spellings, isOtherFirst ? input : other) : found;
  };

  // Plants that share a word with the input. Then, since Italy's registry drops the vowels, plants with its consonants.
  let byOpening: ReadonlyMap<string, { spelling: Spelling }[]> | undefined;
  const closest: UnitMatcher['closest'] = (input) => {
    const [words = []] = waysToWrite(input);
    const telling = words.filter((word) => word.length > 3 && !WORD_FOR_UNIT.test(word));
    byOpening ??= Map.groupBy(
      spellings.flatMap((spelling) =>
        openingsOf(spelling).map((opening) => ({ opening, spelling })),
      ),
      ({ opening }) => opening,
    );
    const nearby = (word: string) =>
      (byOpening?.get(openingOf([word])) ?? []).map(({ spelling }) => spelling);
    const found = telling.flatMap((word) => {
      const named = matchAmong(nearby(word), word);
      return named.kind === 'none' ? [] : named.units;
    });
    if (found.length === 0) {
      const frames = telling.map(consonantsOf).filter((frame) => frame.length > 3);
      const isLike = ({ words: own }: Spelling) =>
        own.map(consonantsOf).some((word) => frames.some((frame) => word.includes(frame)));
      found.push(...spellings.filter(isLike).map(({ record }) => record));
    }
    return [...new Set(found.map((record) => record.plantName ?? nameOf(record)))].slice(0, 3);
  };

  return { closest, match };
}

/** "Almaraz I" as "Almaraz 1", and "Gode Wind 1" as "Gode Wind I". */
function withOtherNumerals(input: string): string {
  return input.replace(NUMERAL, (numeral) => {
    const at = ROMAN_NUMERALS.indexOf(numeral.toUpperCase());
    return at === -1 ? (ROMAN_NUMERALS[Number(numeral) - 1] ?? numeral) : String(at + 1);
  });
}

/** How many of `testsFor()` are for a code or a whole name. */
const WHOLE_NAME_TESTS = 4;

type SpellingTest = (spelling: Spelling) => boolean;

/** The ways to look for a name, in the order they are tried. The first two are by code. */
function testsFor(
  input: string,
): [SpellingTest, SpellingTest, SpellingTest, SpellingTest, SpellingTest, SpellingTest] {
  const code = input.trim().toUpperCase();
  const keys = new Set(waysToAsk(input).map((words) => words.join('')));
  keys.delete('');
  const isNamed = wordFilter(input);
  return [
    ({ record }) => record.unitCode === code,
    ({ record }) => record.plantCode === code,
    ({ unitKeys }) => unitKeys.some((key) => keys.has(key)),
    ({ plantKeys }) => plantKeys.some((key) => keys.has(key)),
    ({ words }) => isNamed(words),
    ({ placeWords }) => isNamed(placeWords),
  ];
}

/** A name's words as they are compared, once for each way its letters are written. */
function waysToWrite(name: string): string[][] {
  const written = name.normalize('NFC').toLowerCase();
  const inFull = written.replace(/[äöüøå]/g, (letter) => TWO_LETTERS.get(letter) ?? letter);
  return [...new Set([written, inFull])].map((text) =>
    normalizeName(text)
      .split(' ')
      .map((word) => (/^(?:saint|sankt|sint)$/.test(word) ? 'st' : word)),
  );
}

/**
 * What was asked for, as `waysToWrite()` gives it, and also without the word for a unit where a name is left: "Flamanville
 * unit 3" is filed as `FLAMANVILLE 3`. "Unit 3" stays as it is, since a number alone would be in the names of many plants.
 */
function waysToAsk(input: string): string[][] {
  return waysToWrite(input).flatMap((words) => {
    const rest = words.filter((word) => !WORD_FOR_UNIT.test(word));
    const isShorter = rest.length < words.length && !rest.every((word) => UNIT_NUMBER.test(word));
    return isShorter ? [words, rest] : [words];
  });
}

/** The first four letters of words that run on, which are all that a word of more letters needs to find a name. */
function openingOf(words: readonly string[]): string {
  let text = '';
  for (let i = 0; i < words.length && text.length < 4; i++) text += words[i];
  return text.slice(0, 4);
}

/** How a spelling's codes and names begin at each of their words. */
function openingsOf({ placeWords, record, words }: Spelling): string[] {
  const codes = [record.unitCode, record.plantCode ?? ''].map((code) =>
    openingOf([code.toLowerCase()]),
  );
  const names = [words, placeWords].flatMap((own) => own.map((_, i) => openingOf(own.slice(i))));
  return [...new Set([...codes, ...names])];
}

const consonantsOf = (word: string): string => word.replace(/[aeiouy]/g, '');

/**
 * Tests names for the input: every word of it starts a word, or it starts at a word and runs on, so that "nord link" finds
 * `NordLink`. Numbers, single letters and Roman numerals have to stand alone: "1" isn't in `Unit 12`, nor "B" in `Block A`.
 * A word for a unit may be missing from the name.
 */
export function nameFilter(
  input: string,
): (names: readonly (string | null | undefined)[]) => boolean {
  const isNamed = wordFilter(input);
  const known = new Map<string, boolean>();
  return (names) => {
    const written = names.join(' ');
    const before = known.get(written);
    if (before !== undefined) return before;
    const found = isNamed(waysToWrite(written).flat());
    known.set(written, found);
    return found;
  };
}

/** A unit's name, else its plant's, else its code. */
export function nameOf({ plantName, unitCode, unitName }: UnitRecord): string {
  return unitName ?? plantName ?? unitCode;
}

/** For a name that finds nothing: a sentence with the plants whose names are nearest, or nothing. Starts with a space. */
export function closestPlants(units: Pick<UnitIndex, 'closest'>, name: string): string {
  const closest = units.closest(name);
  if (closest.length === 0) return '';
  return ` The closest plant ${closest.length === 1 ? 'name is' : 'names are'} ${closest.join(', ')}.`;
}

/** Whether a record stands for a plant that lists no units. The registry gives such a plant's capacity and no more. */
export function isPlantOnly({ plantCode, unitCode }: UnitRecord): boolean {
  return unitCode === plantCode;
}

/** `nameFilter()` over the words of names, as `waysToWrite()` gives them. */
function wordFilter(input: string): (words: readonly string[]) => boolean {
  const filters = waysToAsk(input).map(filterFor);
  return (words) => filters.some((isNamed) => isNamed(words));
}

function filterFor(ofInput: readonly string[]): (words: readonly string[]) => boolean {
  const asked = ofInput.filter(Boolean);
  const key = asked.join('');
  if (key === '') return () => false;
  const runsOn = (words: readonly string[], from: number) => {
    let text = '';
    // One word more than the key fills, since a number may go on in it.
    for (let i = from; i < words.length && text.length <= key.length; i++) text += words[i];
    return startsWith(text, key, asked.at(-1));
  };
  const distinct = [...new Set(asked)];
  return (words) =>
    distinct.every((word) => words.some((each) => startsWith(each, word))) ||
    words.some((_, i) => runsOn(words, i));
}

/**
 * Whether a name goes on after `start`, whose last word is `lastWord`. What tells units apart has to stand alone: "1" doesn't
 * start `12`, nor "b" `block`, nor "ii" `iii`.
 */
function startsWith(text: string, start: string, lastWord = start): boolean {
  if (!text.startsWith(start)) return false;
  const rest = text.slice(start.length);
  if (/\d$/.test(lastWord)) return !/^\d/.test(rest);
  return !/^(?:\p{L}|[ivx]+)$/u.test(lastWord) || !/^\p{L}/u.test(rest);
}

/** Every way each unit is written, once: most records only differ in their dates and capacity. */
function spellingsOf(records: readonly UnitRecord[]): Spelling[] {
  const distinct = new Map(
    records.map((record) => [
      [record.unitCode, record.plantCode, record.unitName, record.plantName, record.location].join(
        '\t',
      ),
      record,
    ]),
  );
  // The units of a plant repeat its name and place.
  const read = new Map<string, string[][]>();
  const waysOf = (name: string | null) => {
    const ways = read.get(name ?? '') ?? waysToWrite(name ?? '');
    read.set(name ?? '', ways);
    return ways;
  };
  return [...distinct.values()].map((record) => {
    const unit = waysOf(record.unitName);
    const plant = waysOf(record.plantName);
    return {
      record,
      placeWords: waysOf(record.location).flat(),
      plantKeys: plant.map((words) => words.join('')),
      unitKeys: unit.map((words) => words.join('')),
      words: [...unit, ...plant].flat(),
    };
  });
}

/** What units of one plant share: the plant's name up to the part that numbers it, and the country. */
function plantOf(record: UnitRecord): string {
  const words = normalizeName(record.plantName ?? nameOf(record)).split(' ');
  const isOfUnit = (word: string) => UNIT_NUMBER.test(word) || WORD_FOR_UNIT.test(word);
  while (words.length > 1 && isOfUnit(words.at(-1) as string)) words.pop();
  const country = record.area ? areaByEic(record.area)?.country : undefined;
  return `${words.join(' ')}\t${country ?? ''}`;
}

function canProduce(record: UnitRecord): boolean {
  return !isPlantOnly(record) && record.status !== 'CANCELLED';
}
