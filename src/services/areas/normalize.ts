/**
 * @fileoverview The one way names are compared: areas (R1), units (R19) and reference filters.
 * @module services/areas/normalize
 */

/** Letters that Unicode doesn't take apart into a base letter and an accent. */
const PLAIN_LETTERS: ReadonlyMap<string, string> = new Map([
  ['ø', 'o'],
  ['æ', 'ae'],
  ['œ', 'oe'],
  ['ß', 'ss'],
  ['ł', 'l'],
  ['đ', 'd'],
  ['ð', 'd'],
  ['þ', 'th'],
  ['ı', 'i'],
  ['ə', 'e'],
]);
const PLAIN_LETTER = new RegExp(`[${[...PLAIN_LETTERS.keys()].join('')}]`, 'g');

/**
 * A name in lower case and without accents, with one space for each run of spaces, hyphens, underscores, slashes, quotes and
 * other punctuation: `GROHNDE-WUERGASSEN 2` is `grohnde wuergassen 2`. Its words are what a word search compares.
 */
export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(PLAIN_LETTER, (letter) => PLAIN_LETTERS.get(letter) ?? letter)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** The same without spaces, for names that must be equal as a whole: `DE-LU`, `de lu` and `DELU` are all `delu`. */
export function nameKey(name: string): string {
  return normalizeName(name).replaceAll(' ', '');
}
