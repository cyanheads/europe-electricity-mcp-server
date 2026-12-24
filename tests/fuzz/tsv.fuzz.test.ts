/**
 * @fileoverview The parsers against slow and simple ones, on generated files.
 * @module tests/fuzz/tsv.fuzz.test
 */

import fc from 'fast-check';
import { expect, it } from 'vitest';
import { readSeries } from '@/services/cache/reader.js';
import { readTsv } from '@/services/cache/tsv.js';
import { loadRows } from '../helpers/load-text.js';
import { utc, valuesOf } from '../helpers/stored-values.js';
import { useTempDir } from '../helpers/temp-dir.js';

const dir = useTempDir();
/** A failure prints its own seed and path beside the smallest file that shows it. */
const RUNS = { seed: 20261224 };

const digits = (min: number, max: number) =>
  fc
    .array(fc.constantFrom(...'0123456789'), { minLength: min, maxLength: max })
    .map((all) => all.join(''));
const pad = (text: string, spaces: number) =>
  `${' '.repeat(spaces % 2)}${text}${' '.repeat(spaces >> 1)}`;

const numberCell = fc.oneof(
  { weight: 4, arbitrary: fc.double({ noNaN: true, noDefaultInfinity: true }).map(String) },
  {
    weight: 6,
    arbitrary: fc
      .tuple(
        fc.constantFrom('', '-', '+'),
        digits(0, 18),
        fc.constantFrom('', '.'),
        digits(0, 18),
        fc.nat(3),
      )
      .map(([sign, whole, point, rest, spaces]) => pad(`${sign}${whole}${point}${rest}`, spaces)),
  },
  {
    weight: 1,
    arbitrary: fc.constantFrom(
      '',
      ' ',
      '1e5',
      '1e400',
      '0x1f',
      '1_000',
      '1,5',
      'n/e',
      '--1',
      '1.2.3',
    ),
  },
);
const timeCell = fc.oneof(
  {
    weight: 6,
    arbitrary: fc
      .tuple(
        fc.date({ min: new Date('1900-01-01'), max: new Date('2199-12-31'), noInvalidDate: true }),
        fc.constantFrom('', '', '.5', '.123456'),
      )
      .map(([date, fraction]) => `${date.toISOString().slice(0, 19).replace('T', ' ')}${fraction}`),
  },
  {
    weight: 2,
    arbitrary: fc
      .tuple(...[13, 32, 25, 61, 61].map((max) => fc.integer({ min: 0, max })))
      .map(([month, day, hour, minute, second]) => {
        const two = (value = 0) => String(value).padStart(2, '0');
        return `2026-${two(month)}-${two(day)} ${two(hour)}:${two(minute)}:${two(second)}`;
      }),
  },
  { weight: 1, arbitrary: fc.constantFrom('', '  ', '2026-07-07', '2026-07-07T10:00:00', 'soon') },
);
const textCell = fc
  .array(fc.constantFrom(...'aZ09 "\'/\\,;éØ€🇪🇺\u00a0\ufeff\r'), { maxLength: 12 })
  .map((letters) => letters.join(''));
/** A number, a time and a text; now and then a cell more or less, or a blank line. */
const line = fc.oneof(
  {
    weight: 12,
    arbitrary: fc.tuple(numberCell, timeCell, textCell).map((cells) => cells.join('\t')),
  },
  { weight: 1, arbitrary: fc.array(textCell, { maxLength: 5 }).map((cells) => cells.join('\t')) },
);

/** What a row should give: `bad`, or its number, time and text. */
function expected(cells: readonly string[]): unknown {
  const [number = '', time = '', text = ''] = cells.map((cell) => cell.trim());
  const value = Number(number);
  const written = time.slice(0, 19);
  const date = new Date(`${written.replace(' ', 'T')}Z`);
  const isNumber = number === '' || (Number.isFinite(value) && !/[xob_]/i.test(number));
  const isTime =
    time === '' ||
    (/^(\..*)?$/.test(time.slice(19)) &&
      !Number.isNaN(date.getTime()) &&
      date.toISOString().slice(0, 19).replace('T', ' ') === written);
  if (cells.length !== 3 || !isNumber || !isTime) return 'bad';
  return [number === '' ? null : value + 0, time === '' ? null : date.getTime() / 1000, text];
}

it('the row reader agrees with a split at every tab, on any file cut into any chunks', async () => {
  let compared = 0;
  await fc.assert(
    fc.asyncProperty(
      fc.array(line, { minLength: 1, maxLength: 30 }),
      fc.constantFrom('\n', '\r\n'),
      fc.boolean(),
      fc.array(fc.nat(), { maxLength: 6 }),
      async (lines, eol, ended, cuts) => {
        const bytes = Buffer.from(
          ['n', 't', 'x'].join('\t') + eol + lines.join(eol) + (ended ? eol : ''),
        );
        const at = [
          0,
          ...cuts.map((cut) => cut % (bytes.length + 1)).sort((a, b) => a - b),
          bytes.length,
        ];
        const chunks = at.slice(1).map((end, i) => bytes.subarray(at[i], end));

        const rows: unknown[] = [];
        // Adding zero turns -0 into 0, here and in the expected value.
        const orNull = (value: number) => (Number.isNaN(value) ? null : value + 0);
        const counts = await readTsv(
          (async function* () {
            yield* chunks;
          })(),
          () => (row) => {
            // In this order, a bad cell anywhere leaves nothing behind.
            const read = [orNull(row.number(0)), orNull(row.time(1)), row.text(2)];
            rows.push(read);
          },
        );

        const whole = lines
          .map((one) => (eol === '\r\n' || !one.endsWith('\r') ? one : one.slice(0, -1)))
          .map((one, i) =>
            i === lines.length - 1 && !ended && one.endsWith('\r') ? one.slice(0, -1) : one,
          )
          .filter((one) => one !== '');
        const wanted = whole.map((one) => expected(one.split('\t')));
        const good = wanted.filter((row) => row !== 'bad');
        expect(rows).toEqual(good);
        expect(counts).toEqual({ rows: good.length, badRows: wanted.length - good.length });
        compared += good.length;
      },
    ),
    { ...RUNS, numRuns: 1000 },
  );
  // Most rows are readable, so this doesn't pass by refusing them.
  expect(compared).toBeGreaterThan(4000);
});

it('a file of rows in any order gives the newest value of each interval', async () => {
  const START = utc('2026-07-07 00:00');
  const row = fc.record({
    area: fc.constantFrom('A', 'B'),
    column: fc.constantFrom('ActualGenerationOutput[MW]', 'ActualConsumption[MW]'),
    fuel: fc.constantFrom('Solar', 'Fossil Gas'),
    minutes: fc.constantFrom(15, 30, 60),
    slot: fc.nat(5),
    updated: fc.nat(3),
    value: fc.option(fc.integer({ min: -50, max: 50 }), { freq: 5, nil: null }),
  });
  let compared = 0;
  await fc.assert(
    fc.asyncProperty(fc.array(row, { minLength: 80, maxLength: 120 }), async (rows) => {
      const newest = new Map<string, { updated: number; value: number }>();
      let gaveWay = 0;
      for (const { area, column, fuel, minutes, slot, updated, value } of rows) {
        if (value === null) continue;
        // The slots from 22:00 on cross midnight.
        const start = new Date((START - 7200 + slot * minutes * 60) * 1000).toISOString();
        const key = [area, column, fuel, minutes, start.slice(0, 16).replace('T', ' ')].join('|');
        const known = newest.get(key);
        if (known) gaveWay++;
        if (!known || updated >= known.updated) newest.set(key, { updated, value });
      }
      const published = rows.map(({ area, column, fuel, minutes, slot, updated, value }) => ({
        'DateTime(UTC)': new Date((START - 7200 + slot * minutes * 60) * 1000)
          .toISOString()
          .slice(0, 19)
          .replace('T', ' '),
        ResolutionCode: `PT${minutes}M`,
        AreaCode: area,
        ProductionType: fuel,
        [column]: value ?? '',
        'UpdateTime(UTC)': `2026-07-10 00:00:0${updated}`,
      }));
      const file = { dataset: 'generation', period: '2026-07' } as const;
      const names = { consumption: 'ActualConsumption[MW]', output: 'ActualGenerationOutput[MW]' };
      const fuels: Record<string, string> = { gas: 'Fossil Gas', solar: 'Solar' };
      await loadRows(dir(), file, published, (db, reply) => {
        const span = { from: utc('2026-07-01'), to: utc('2026-08-01') };
        const stored = readSeries(db, {
          dataset: 'generation',
          columns: ['output', 'consumption'],
          span,
        });
        const found = stored.flatMap((series) =>
          Object.entries(valuesOf(series)).map(([start, value]) => {
            const column = names[series.column as keyof typeof names];
            return [
              [series.area, column, fuels[series.item ?? ''], series.minutes, start].join('|'),
              value,
            ];
          }),
        );
        expect(Object.fromEntries(found)).toEqual(
          Object.fromEntries([...newest].map(([key, { value }]) => [key, value])),
        );
        expect(reply.duplicates).toBe(gaveWay);
        compared += found.length;
      });
    }),
    { ...RUNS, numRuns: 40 },
  );
  expect(compared).toBeGreaterThan(2000);
});
