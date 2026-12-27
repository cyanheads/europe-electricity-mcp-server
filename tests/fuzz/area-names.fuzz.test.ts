/**
 * @fileoverview Every name of the area table in many spellings, and suggestions for any other text.
 * @module tests/fuzz/area-names
 */

import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { AREAS } from '@/data/areas.generated.js';
import { resolveAreas } from '@/services/areas/resolve.js';

/** Every name with its area. The code DK is left out: it means the country and not the control area. */
const NAMES = AREAS.flatMap((area) =>
  [area.code, area.name, ...area.aliases]
    .filter((text) => text !== 'DK')
    .map((text) => ({ eic: area.eic, text })),
);
const areasOf = (input: string) =>
  resolveAreas([input], { use: 'national' }).areas.map(({ record }) => record.eic);

it('finds an area by its name in any case, accent form, separator and quotes', async () => {
  const separator = fc.constantFrom(' ', '-', '_', '–', '—', '/', '  ', '\u00a0', '');
  const around = fc.constantFrom(
    ['', ''],
    ['"', '"'],
    ['“', '”'],
    ['‘', '’'],
    [' ', ' '],
    ['(', ')'],
  );
  const form = fc.constantFrom('NFC', 'NFD');
  await fc.assert(
    fc.property(
      fc.constantFrom(...NAMES),
      separator,
      around,
      form,
      fc.iterator(fc.boolean(), { minLength: Number.POSITIVE_INFINITY }),
      ({ eic, text }, between, [open, close], unicode, capitals) => {
        const typed = [...text.replace(/[\s_-]+/g, between)]
          .map((char) =>
            capitals.next().value ? char.toLocaleUpperCase('en') : char.toLowerCase(),
          )
          .join('')
          .normalize(unicode);
        expect(areasOf(`${open}${typed}${close}`), typed).toEqual([eic]);
      },
    ),
    { numRuns: 2000 },
  );
});

it('answers any text with areas or with at most three names that work', async () => {
  const pieces = fc
    .array(fc.constantFrom(...NAMES.flatMap(({ text }) => text.split(/[\s_-]+/))), { maxLength: 3 })
    .map((words) => words.join(' '));
  const cut = fc
    .tuple(fc.constantFrom(...NAMES), fc.nat({ max: 30 }))
    .map(([{ text }, at]) => text.slice(0, at) + text.slice(at + 1));
  await fc.assert(
    fc.property(fc.oneof(fc.string({ unit: 'grapheme' }), pieces, cut), (input) => {
      const { areas, unresolved } = resolveAreas([input], { use: 'national' });
      expect(areas.length + unresolved.length).toBe(1);
      for (const { closest } of unresolved) {
        expect(closest.length).toBeLessThanOrEqual(3);
        expect(new Set(closest.flatMap(areasOf)).size, input).toBe(closest.length);
      }
    }),
    { numRuns: 1000 },
  );
});
