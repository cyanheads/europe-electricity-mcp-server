/**
 * @fileoverview What named power plant units produced.
 * @module tests/mcp-server/tools/definitions/get-unit-generation
 */

import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dataframeQuery } from '@/mcp-server/tools/definitions/dataframe-query.tool.js';
import { getInstalledCapacity } from '@/mcp-server/tools/definitions/get-installed-capacity.tool.js';
import { getUnitGeneration } from '@/mcp-server/tools/definitions/get-unit-generation.tool.js';
import {
  eicOf,
  publishedUnitOutput,
  publishedUnits,
} from '../../../fixtures/published/read-published.js';
import type { Seed, SeedSeries } from '../../../helpers/seed-cache.js';
import { missingFromText } from '../../../helpers/surfaces.js';
import { useTools } from '../../../helpers/use-tools.js';
import { sec } from '../../../services/series/series-of.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

const CZ = '10YCZ-CEPS-----N';
const plant = (code: string, location: string) => ({
  area: CZ,
  fuel: 'lignite',
  location,
  plantCode: `P-${code}`,
  plantName: `${code}_______`,
  status: 'COMMISSIONED',
  unitCode: `U-${code}`,
  unitMw: 200,
  unitName: `${code}_G1____`,
});
const tools = useTools(
  {
    files: [{ dataset: 'unit_generation', period: '2026-12' }],
    units: [plant('EPC1', 'Počerady'), plant('EPC2', 'Počerady 2')],
  },
  { now: '2026-12-24T05:00Z' },
);

describe('a name that fits several plants', () => {
  it('lists them by code and place without loading their output', async () => {
    const { data, text } = await tools.call(getUnitGeneration, { units: ['Pocerady'], limit: 0 });
    expect(data.ambiguous).toEqual([
      {
        input: 'Pocerady',
        total_candidates: 2,
        candidates: [
          {
            area: 'CZ',
            code: 'P-EPC1',
            fuel: 'lignite',
            location: 'Počerady',
            name: 'EPC1_______',
          },
          {
            area: 'CZ',
            code: 'P-EPC2',
            fuel: 'lignite',
            location: 'Počerady 2',
            name: 'EPC2_______',
          },
        ],
      },
    ]);
    expect(data.outcome).toBe('partial');
    expect(text).toContain(
      '| Pocerady | EPC1\\_\\_\\_\\_\\_\\_\\_ | P-EPC1 | CZ | lignite | Počerady |',
    );
    expect(tools.loaded).toEqual(['units all']);
  });

  it('asks for the code of one of them, which settles it', async () => {
    const answer = await tools.call(getUnitGeneration, { units: ['Pocerady'], limit: 0 });
    expect(answer.data.notice).toBe('"Pocerady" fits 2 plants. Pass the code of the one you mean.');
    expect(missingFromText(answer)).toEqual([]);
    const { data } = await tools.call(getUnitGeneration, { units: ['P-EPC2'], to: '2026-12-18' });
    expect(data.ambiguous).toEqual([]);
    // The code of a unit isn't one of an area.
    expect(data.coverage).toMatchObject([{ unit: 'U-EPC2' }]);
    expect(data.coverage[0]).not.toHaveProperty('area');
  });
});

describe('unit batches', () => {
  const misses = Array.from({ length: 100 }, (_, i) => `Unknown ${i}`);

  it('returns unserved names even after a batch of misses and accepts them with the same window', async () => {
    const first = await tools.call(getUnitGeneration, {
      plants: [...misses, ' Unknown 0 ', ' Pocerady ', 'U-EPC2'],
      to: '2026-12-18',
    });
    expect(first.data.unresolved).toHaveLength(100);
    expect(first.data.ambiguous).toEqual([]);
    expect(first.data.remaining_units).toEqual(['Pocerady', 'U-EPC2']);
    expect(first.text).toContain('**remaining_units:** Pocerady, U-EPC2 ·');
    expect(first.text).toContain('U-EPC2');
    expect(first.data.notice).toContain('remaining_units');
    const next = await tools.call(getUnitGeneration, {
      units: first.data.remaining_units,
      ...first.data.window,
      candidates_limit: 1,
    });
    expect(next.data.ambiguous[0].total_candidates).toBe(2);
    expect(next.data.coverage[0].unit).toBe('U-EPC2');
    expect(next.data).not.toHaveProperty('remaining_units');
  });

  it('keeps each remaining name intact for replay from the text', async () => {
    const rest = ['Pocerady, 2', 'Unit [1] "A" | \\', 'U-EPC2'];
    const { data, text } = await tools.call(getUnitGeneration, { units: [...misses, ...rest] });
    expect(data.remaining_units).toEqual(rest);
    const list = text.split('**remaining_units:** ')[1]?.split(' · **ambiguous:**')[0];
    expect(JSON.parse(list?.replace(/\\(.)/g, '$1') ?? '')).toEqual(rest);
  });

  it('checks the entire list and returns a remainder only beyond 100', async () => {
    const names = ['Pocerady', ...misses.slice(1)];
    const call = (units: string[]) => tools.call(getUnitGeneration, { units });
    expect((await call(names)).data).not.toHaveProperty('remaining_units');
    expect((await call([...names, 'x'.repeat(201)])).error?.reason).toBe('invalid_arguments');
    const rest = Array.from({ length: 900 }, (_, i) => `Other ${i}`);
    expect((await call([...names, ...rest])).data.remaining_units).toEqual(rest);
  });
});

describe('a name that fits 26 plants', () => {
  const letters = Array.from({ length: 26 }, (_, i) => String.fromCharCode(97 + i));
  const many = useTools(
    {
      units: letters.map((letter) => ({
        ...plant(`N-${letter}`, 'Praha'),
        plantName: `Nord ${letter.repeat(3)}`,
      })),
    },
    { now: '2026-12-24T05:00Z' },
  );

  it('lists the first 25 and says how many there are', async () => {
    const { data } = await many.call(getUnitGeneration, { units: ['Nord'] });
    expect(data.ambiguous[0].total_candidates).toBe(26);
    expect(data.ambiguous[0].candidates).toHaveLength(25);
    expect(data.notice).toContain('"Nord" fits 26 plants, of which ambiguous lists 25.');
  });
});

describe('candidate limits', () => {
  const registry = useTools(
    {
      units: Array.from({ length: 1001 }, (_, i) => ({
        ...plant(`G-${i}`, 'Praha'),
        plantName: `Nord ${i}west`,
      })),
    },
    { now: '2026-12-24T05:00Z' },
  );
  const ask = (limit: number) =>
    registry.call(getUnitGeneration, {
      units: ['Nord', 'Praha'],
      candidates_limit: limit,
      limit: 0,
      offset: 25,
    });

  it('counts each name even with no candidates displayed', async () => {
    const answer = await ask(0);
    expect(answer.data.ambiguous).toEqual([
      { input: 'Nord', total_candidates: 1001, candidates: [] },
      { input: 'Praha', total_candidates: 1001, candidates: [] },
    ]);
    expect(answer.text).toContain('1001');
    expect(answer.data.notice).toContain('longer name');
  });

  it('clamps per name or refuses the call in strict mode', async () => {
    const { data } = await ask(1001);
    expect(data.notice).toContain('candidates_limit 1001 was lowered to 1000');
    for (const entry of data.ambiguous) expect(entry.candidates).toHaveLength(1000);
    vi.stubEnv('EUROGRID_CLAMP_LIMITS', 'false');
    expect((await ask(1001)).error?.reason).toBe('invalid_arguments');
    expect((await ask(-1)).error?.reason).toBe('invalid_arguments');
  });
});

describe('the published output of Flamanville in July 2026', () => {
  const published = useTools(
    {
      series: publishedUnitOutput(),
      units: publishedUnits().map((record) => ({ ...record, fuel: 'nuclear' })),
    },
    { now: '2026-08-10T05:00Z' },
  );
  const JULY = { from: '2026-07-01T00:00Z', to: '2026-08-01T00:00Z' };

  it('is held against the capacity registered then, not the later one', async () => {
    const answer = await published.call(getUnitGeneration, { units: ['Flamanville 3'], ...JULY });
    const { data } = answer;
    expect(data.outcome).toBe('complete');
    expect(data.summary).toEqual([
      {
        unit: 'FLAMANVILLE 3',
        code: '17W100P100P03639',
        plant: 'FLAMANVILLE 3',
        fuel: 'nuclear',
        area: 'FR',
        output_mwh: 778_931.2,
        // 3,115,724.84 MW summed over 2,976 quarter-hours, which is 1,046.9506 on average.
        mean_mw: 1047,
        peak: { value: 1570.58, start: '2026-07-01T06:30:00+02:00' },
        // Output is blank in 859 quarter-hours in which the unit drew power.
        hours_at_zero: 214.75,
        registered: [{ mw: 1620, from: '2024-05-21', to: '2026-09-22' }],
        share_of_registered: 0.6463,
        consumption_mwh: 13_280.8,
      },
    ]);
    expect(data.total_rows).toBe(744);
    expect(data.coverage).toMatchObject([
      { unit: '17W100P100P03639', interval_minutes: 15, intervals_present: 2976, gaps: [] },
    ]);
    expect(missingFromText(answer)).toEqual([]);
  });

  it('covers all three units when only the plant’s name is given', async () => {
    const { data } = await published.call(getUnitGeneration, {
      units: ['Flamanville'],
      from: '2026-07-01T00:00Z',
      to: '2026-07-02T00:00Z',
    });
    expect(data.summary.map(({ unit }: any) => unit)).toEqual([
      'FLAMANVILLE 1',
      'FLAMANVILLE 2',
      'FLAMANVILLE 3',
    ]);
    expect(data.rows.slice(0, 4).map(({ start, unit }: any) => [start, unit])).toEqual([
      ['2026-07-01T02:00:00+02:00', 'FLAMANVILLE 1'],
      ['2026-07-01T02:00:00+02:00', 'FLAMANVILLE 2'],
      ['2026-07-01T02:00:00+02:00', 'FLAMANVILLE 3'],
      ['2026-07-01T03:00:00+02:00', 'FLAMANVILLE 1'],
    ]);
    // 1,297.77, 1,297.03, 1,296.72 and 1,296.76 MW in the first four quarter-hours.
    expect(data.rows[0].output_mw).toBe(1297.1);
  });

  it('is found by the codes that the hint for an unknown name leads to', async () => {
    const sent = { units: ['Flamanvile'], ...JULY };
    const { error, text } = await published.call(getUnitGeneration, sent);
    expect(error?.reason).toBe('unit_not_found');
    expect(error?.message).toContain('"Flamanvile" (closest: FLAMANVILLE 1');
    expect(error?.hint).toContain('eurogrid_get_installed_capacity with by "unit"');
    expect(text).toContain('eurogrid_get_installed_capacity with by "unit"');

    const listed = await published.call(getInstalledCapacity, { by: 'unit', unit: 'Flaman' });
    const units = listed.data.rows.map((row: any) => row.unit_code);
    expect(units).toHaveLength(3);
    const { data } = await published.call(getUnitGeneration, { units, ...JULY, limit: 0 });
    expect(data.summary).toHaveLength(3);
  });
});

const DE = eicOf('DE_LU');
const FI = eicOf('FI');

/** Hourly values, given as runs of the same one. */
const runs = (...counts: readonly [hours: number, mw: number | null][]): (number | null)[] =>
  counts.flatMap(([hours, mw]) => Array.from({ length: hours }, () => mw));
const hourly = (
  item: string,
  column: 'consumption' | 'output',
  start: string,
  values: SeedSeries['values'],
  area = DE,
): SeedSeries => ({ area, column, dataset: 'unit_generation', item, minutes: 60, start, values });
const unit = (unitCode: string, unitName: string, more: object = {}) => ({
  area: DE,
  fuel: 'pumped_storage',
  location: 'Schwarzwald',
  plantCode: 'P-WEHR',
  plantName: 'Pumpspeicherwerk Wehr',
  status: 'COMMISSIONED',
  unitCode,
  unitMw: 200,
  unitName,
  ...more,
});
const DORN = { fuel: 'gas', location: 'Dornach', plantCode: 'P-DORN', plantName: 'Dorn' };

/** The values end with 18 December in Berlin: five days and a bit before the 24th. */
const MADE: Seed = {
  files: [{ dataset: 'unit_generation', period: '2026-11' }],
  series: [
    // Eight days at 10 MW, then a day of generating, pumping, standing still and generating again.
    hourly(
      'U-WEHR-1',
      'output',
      '2026-12-09T23:00Z',
      runs([192, 10], [4, 100], [12, null], [4, 0], [4, 50]),
    ),
    hourly('U-WEHR-1', 'consumption', '2026-12-18T03:00Z', runs([12, 80])),
    // Nothing at all from 05:00 to 08:00.
    hourly('U-WEHR-2', 'output', '2026-12-17T23:00Z', runs([5, 60], [3, null], [16, 20])),
    hourly('U-DORN-1', 'output', '2026-12-16T23:00Z', runs([48, 100])),
    hourly('U-KYMI', 'output', '2026-12-17T22:00Z', runs([24, 70]), FI),
  ],
  units: [
    unit('U-WEHR-2', 'Wehr 2'),
    unit('U-WEHR-1', 'Wehr 1'),
    unit('U-DORN-1', 'Dorn 1', { ...DORN, unitMw: 100, validTo: sec('2026-12-18T00:00Z') }),
    unit('U-DORN-1', 'Dorn 1', { ...DORN, unitMw: 400, validFrom: sec('2026-12-18T00:00Z') }),
    unit('U-DORN-2', 'Dorn 2', { ...DORN, status: 'DECOMMISSIONED' }),
    unit('U-STILL', 'Still | 1', { ...DORN, plantCode: 'P-STILL', plantName: 'Still' }),
    unit('P-SOLO', 'Solo', { ...DORN, plantCode: 'P-SOLO', plantName: 'Solo', location: 'Ulm' }),
    unit('U-KYMI', 'Kymi', {
      area: FI,
      location: 'Kouvola',
      plantCode: 'P-KYMI',
      plantName: 'Kymi',
      unitMw: null,
    }),
    ...Array.from({ length: 164 }, (_, i) =>
      unit(`U-GROSS-${i + 1}`, `Gross ${i + 1}`, {
        location: 'Emden',
        plantCode: 'P-GROSS',
        plantName: 'Gross',
      }),
    ),
  ],
};
const DAY18 = { from: '2026-12-18', to: '2026-12-18' };

describe('a unit', () => {
  const made = useTools(MADE, { canvas: true, now: '2026-12-24T05:00Z' });
  const read = (args: Record<string, unknown>) => made.call(getUnitGeneration, args);

  it('is read over the newest seven published days when no date is given', async () => {
    const { data } = await read({ units: ['Wehr 1'] });
    expect(data.window).toEqual({ from: '2026-12-12', to: '2026-12-18' });
    expect(data).toMatchObject({ outcome: 'complete', total_rows: 168 });
    expect(data.rows[0].start).toBe('2026-12-12T00:00:00+01:00');
    // Six days of 24 times 10 MWh, and 600 MWh on the last.
    expect(data.summary[0].output_mwh).toBe(2040);
  });

  it('that pumps counts as producing nothing then, and its consumption stands apart', async () => {
    const answer = await read({ units: ['Wehr 1'], ...DAY18, resolution: 'native' });
    expect(answer.data.summary).toMatchObject([
      {
        output_mwh: 600,
        mean_mw: 25,
        peak: { value: 100, start: '2026-12-18T00:00:00+01:00' },
        hours_at_zero: 16,
        share_of_registered: 0.125,
        consumption_mwh: 960,
      },
    ]);
    const named = { unit: 'Wehr 1', code: 'U-WEHR-1' };
    expect(answer.data.rows.slice(3, 5)).toEqual([
      { ...named, start: '2026-12-18T03:00:00+01:00', duration_minutes: 60, output_mw: 100 },
      { ...named, start: '2026-12-18T04:00:00+01:00', duration_minutes: 60, consumption_mw: 80 },
    ]);
    expect(answer.data.rows[16]).toMatchObject({ output_mw: 0 });
    expect(missingFromText(answer)).toEqual([]);

    const daily = await read({ units: ['Wehr 1'], ...DAY18, resolution: 'day' });
    expect(daily.data.rows).toEqual([
      {
        ...named,
        start: '2026-12-18T00:00:00+01:00',
        output_mw: 25,
        consumption_mw: 40,
        output_mwh: 600,
      },
    ]);
  });

  it('with hours missing is partial, and its means leave them out', async () => {
    const answer = await read({ units: ['Wehr 2'], ...DAY18, resolution: 'day' });
    const { data } = answer;
    expect(data.outcome).toBe('partial');
    expect(data.coverage).toMatchObject([
      {
        unit: 'U-WEHR-2',
        dataset: 'unit_generation',
        outcome: 'partial',
        intervals_expected: 24,
        intervals_present: 21,
        newest: '2026-12-18T23:00:00+01:00',
        gaps: [
          {
            start: '2026-12-18T05:00:00+01:00',
            end: '2026-12-18T08:00:00+01:00',
            state: 'missing',
          },
        ],
      },
    ]);
    // Five hours at 60 MW and sixteen at 20: 620 MWh in 21 hours.
    expect(data.rows[0]).toMatchObject({ output_mw: 29.5, unreported_intervals: 3 });
    expect(data.summary[0]).toMatchObject({ output_mwh: 620, hours_at_zero: 0 });
    expect(missingFromText(answer)).toEqual([]);
  });

  it('whose capacity changed is held against each value while it held', async () => {
    const { data } = await read({ units: ['U-DORN-1'], from: '2026-12-17', to: '2026-12-18' });
    expect(data.summary[0].registered).toEqual([
      { mw: 100, from: '1970-01-01', to: '2026-12-18' },
      { mw: 400, from: '2026-12-18', to: null },
    ]);
    // 4,800 MWh over 25 hours at 100 MW and 23 at 400: the capacity changes at midnight UTC.
    expect(data.summary[0].share_of_registered).toBe(0.4103);
  });

  it('that was closed is left out of its plant, and a note says so', async () => {
    const { data } = await read({ units: ['Dorn'], ...DAY18 });
    expect(data.summary.map(({ code }: any) => code)).toEqual(['U-DORN-1']);
    expect(data.outcome).toBe('complete');
    expect(data.notes).toEqual([
      'Left out, because the registry has them as not in service or without units in this window, and no output is published: Dorn 2 (U-DORN-2).',
    ]);
    const alone = await read({ units: ['Dorn 2'], ...DAY18 });
    expect(alone.data.coverage).toMatchObject([{ unit: 'U-DORN-2', outcome: 'not_reported' }]);
    expect(alone.data.notes[0]).toContain('Not in service in this window');
  });

  it('that reports nothing is missing, not at zero', async () => {
    const answer = await read({ units: ['U-STILL'], ...DAY18 });
    expect(answer.data).toMatchObject({ outcome: 'missing_upstream', summary: [], rows: [] });
    expect(answer.data.coverage[0]).toMatchObject({ intervals_present: 0, newest: null });
    expect(missingFromText(answer)).toEqual([]);
    const later = await read({ units: ['U-STILL'], from: '2026-12-22', to: '2026-12-23' });
    expect(later.data.outcome).toBe('not_yet_published');
  });

  it('that is a plant registered without units has no output to report', async () => {
    const { data } = await read({ units: ['Solo'], ...DAY18 });
    expect(data.outcome).toBe('not_reported');
    expect(data.notes).toEqual([
      'Registered as a plant without units, while output is published by unit only: Solo (P-SOLO).',
    ]);
  });

  it('without a registered capacity has no share of it, in its own time', async () => {
    const { data } = await read({ units: ['Kymi'], ...DAY18 });
    expect(data.summary[0]).toMatchObject({ output_mwh: 1680, registered: [] });
    expect(data.summary[0]).not.toHaveProperty('share_of_registered');
    expect(data.notes[0]).toContain('no usable capacity in this window for Kymi (U-KYMI)');
    expect(data.rows[0].start).toBe('2026-12-18T00:00:00+02:00');
  });

  describe('is found', () => {
    it.each([
      ['by its name in any case', ['wehr 1']],
      ['by its name with a dash', ['Wehr–1']],
      ['by its code in any case', [' u-wehr-1 ']],
      ['in a list sent as one text', 'Wehr 1, , U-WEHR-1'],
    ])('%s, once', async (_what, units) => {
      const { data } = await read({ units, ...DAY18, limit: 0 });
      expect(data.summary.map(({ code }: any) => code)).toEqual(['U-WEHR-1']);
      expect(data.unresolved).toEqual([]);
    });

    it.each([
      ['its plant’s name', 'Pumpspeicherwerk Wehr'],
      ['its plant’s code', 'P-WEHR'],
      ['the place its plant stands in', 'Schwarzwald'],
    ])('by %s, with the plant’s other units', async (_what, named) => {
      const { data } = await read({ plant: named, ...DAY18, limit: 0 });
      expect(data.summary.map(({ code }: any) => code)).toEqual(['U-WEHR-1', 'U-WEHR-2']);
    });

    it('beside names that match nothing, which are listed', async () => {
      const answer = await read({ units: ['Kymi', 'Zzyzx'], ...DAY18, limit: 1 });
      expect(answer.data.unresolved).toEqual([{ input: 'Zzyzx', closest: [] }]);
      expect(answer.data.summary).toHaveLength(1);
      expect(missingFromText(answer)).toEqual([]);
    });
  });

  it.each([
    ['without a name', {}],
    ['with a blank name', { units: ' ' }],
    ['with 1001 names', { units: Array.from({ length: 1001 }, (_, i) => `Gross ${i + 1}`) }],
  ])('is not looked for %s', async (_what, args) => {
    expect((await read(args)).error?.reason).toBe('invalid_arguments');
  });

  it('is one of at most 15,000 unit-days, and the error says how many fit', async () => {
    const window = { from: '2026-06-18', to: '2026-09-17', limit: 0 };
    const { error } = await read({ units: ['Gross'], ...window });
    expect(error?.reason).toBe('request_too_large');
    expect(error?.message).toContain('164 units over 92 days');
    // 15,000 over 164 units is 91.5 days.
    expect(error?.hint).toBe('Send at most 91 days for these names.');
    expect(made.loaded).toEqual(['units all']);

    const shorter = await read({ units: ['Gross'], ...window, from: '2026-06-19' });
    expect(shorter.data.coverage).toHaveLength(164);
  });

  it('is read with 99 others over the longest window', async () => {
    const window = { from: '2026-06-18', to: '2026-09-17', limit: 0 };
    const some = Array.from({ length: 100 }, (_, i) => `U-GROSS-${i + 1}`);
    expect((await read({ units: some, ...window })).data.coverage).toHaveLength(100);
  });

  it('is read over at most 92 days', async () => {
    const units = ['Wehr 1'];
    expect((await read({ units, from: '2026-09-18', to: '2026-12-18' })).error).toBeUndefined();
    const { error } = await read({ units, from: '2026-09-17', to: '2026-12-18' });
    expect(error?.reason).toBe('window_too_long');
  });

  it('has its rows in pages that together are the whole', async () => {
    const args = { units: ['Wehr 1', 'Wehr 2'], ...DAY18 };
    const whole = await read(args);
    expect(whole.data.total_rows).toBe(45);
    const rows: unknown[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const { data } = await read({ ...args, limit: 20, offset });
      rows.push(...data.rows);
      if (data.next_offset) expect(data.notice).toContain(`pass offset ${data.next_offset}`);
      offset = data.next_offset;
    }
    expect(rows).toEqual(whole.data.rows);
    const past = await read({ ...args, offset: 45 });
    expect(past.data.notice).toBe('offset 45 is past the end: there are 45 rows.');
  });

  it('comes with at most 8,000 rows', async () => {
    const args = { units: ['Wehr 1'], ...DAY18 };
    expect((await read({ ...args, limit: 8000 })).data.notice).toBeUndefined();
    expect((await read({ ...args, limit: 8001 })).data.notice).toContain('was lowered to 8000');
    vi.stubEnv('EUROGRID_CLAMP_LIMITS', 'false');
    expect((await read({ ...args, limit: 8001 })).error?.reason).toBe('invalid_arguments');
  });

  it('is answered with what is there while a file is loading', async () => {
    made.setFile({ dataset: 'unit_generation', period: '2026-11' }, 'loading');
    const answer = await read({ units: ['Wehr 1'], from: '2026-11-30', to: '2026-12-18' });
    expect(answer.data).toMatchObject({
      outcome: 'loading',
      pending_files: ['unit_generation 2026-11'],
      total_rows: 216,
    });
    expect(answer.data.notice).toContain('Repeat the same call to continue');
    expect(missingFromText(answer)).toEqual([]);
  });

  it('fails when its output could not be loaded', async () => {
    const failed = serviceUnavailable('No answer.', { reason: 'upstream_unavailable' });
    made.setFile({ dataset: 'unit_generation', period: '2026-12' }, { failed });
    const { error } = await read({ units: ['Wehr 1'], ...DAY18 });
    expect(error?.reason).toBe('upstream_unavailable');
  });

  it('has its published intervals staged for SQL, whatever the row size', async () => {
    const { data } = await read({
      units: ['Wehr 1'],
      ...DAY18,
      resolution: 'day',
      limit: 0,
      stage: true,
    });
    expect(data.staged.row_count).toBe(24);
    const { data: answer } = await made.call(dataframeQuery, {
      sql: `SELECT * FROM ${data.staged.table} ORDER BY start_utc LIMIT 1 OFFSET 4`,
    });
    expect(answer.rows).toEqual([
      {
        start_utc: '2026-12-18 03:00:00',
        start_local: '2026-12-18T04:00:00+01:00',
        duration_minutes: 60,
        unit: 'Wehr 1',
        code: 'U-WEHR-1',
        output_mw: null,
        consumption_mw: 80,
      },
    ]);
  });

  it('is no longer read once the call is cancelled', async () => {
    const stop = new AbortController();
    const call = getUnitGeneration.handler(
      getUnitGeneration.input.parse({ units: ['Gross'], ...DAY18 }),
      createMockContext({ errors: getUnitGeneration.errors, signal: stop.signal }),
    );
    // Ahead of the turn in which the first unit is handed over.
    setImmediate(() => stop.abort(new Error('stopped by the caller')));
    await expect(call).rejects.toThrow('stopped by the caller');
  });
});

describe('units of several kinds', () => {
  const PT = eicOf('PT');
  const FR = eicOf('FR');
  const BERG = { location: 'Bergen', plantCode: 'P-BERG', plantName: 'Kraftwerk Berg' };
  const alone = (name: string) => ({
    location: null,
    plantCode: `P-${name}`,
    plantName: name,
  });
  const several = useTools(
    {
      files: [{ dataset: 'unit_generation', period: '2026-11' }],
      series: [
        hourly('U-BERG-1', 'output', '2025-12-31T22:00Z', runs([24, 50])),
        hourly('U-BERG-1', 'output', '2026-11-30T23:00Z', runs([24, 50])),
        hourly('U-BERG-1', 'output', '2026-12-17T23:00Z', runs([24, 50])),
        hourly('U-BERG-1', 'consumption', '2026-12-17T23:00Z', runs([24, 0])),
        // Two days newer than Berg 1, and in another area of the same clock.
        hourly('U-BERG-2', 'output', '2026-12-18T23:00Z', runs([48, 10]), eicOf('NL')),
        hourly('U-PORTO', 'output', '2026-11-30T23:00Z', runs([1, 900], [24, 30], [1, 900]), PT),
        hourly('U-GONE', 'output', '2026-12-17T23:00Z', runs([24, 40])),
      ],
      units: [
        // The registry repeats a capacity in a new record each year, and once inside another.
        unit('U-BERG-1', 'Berg 1', { ...BERG, validTo: sec('2026-01-01T00:00Z') }),
        unit('U-BERG-1', 'Berg 1', { ...BERG, validFrom: sec('2026-01-01T00:00Z') }),
        unit('U-BERG-2', 'Berg 2', BERG),
        unit('U-BERG-2', 'Berg 2', {
          ...BERG,
          validFrom: sec('2026-12-19T00:00Z'),
          validTo: sec('2026-12-20T00:00Z'),
        }),
        unit('U-PORTO', 'Porto', { ...alone('Porto'), area: PT }),
        unit('U-GONE', 'Gone', { ...alone('Gone'), status: 'DECOMMISSIONED' }),
        unit('U-SHUT', 'Shut', { ...alone('Shut'), status: 'DECOMMISSIONED' }),
        unit('U-MUTE', 'Mute', { ...alone('Mute'), unitMw: null }),
        unit('P-SOLO', 'Solo', { ...alone('Solo'), plantCode: 'P-SOLO' }),
        unit('U-AVON-DE', 'Avon 1', { ...alone('Avon'), plantCode: 'P-AVON-DE' }),
        unit('U-AVON-FR', 'Avon 2', { ...alone('Avon'), area: FR, plantCode: 'P-AVON-FR' }),
      ],
    },
    { now: '2026-12-24T05:00Z' },
  );
  const read = async (args: Record<string, unknown>) =>
    (await several.call(getUnitGeneration, args)).data;
  const UNITS = { dataset: 'units', period: 'all' } as const;
  const DECEMBER = { dataset: 'unit_generation', period: '2026-12' } as const;

  it('are read to the newest value that any of them has, and late ones are called late', async () => {
    const both = await read({ units: ['Berg 1', 'Berg 2'] });
    expect(both.window).toEqual({ from: '2026-12-14', to: '2026-12-20' });
    expect(both.notes).toEqual([]);
    const { notes, window } = await read({ units: ['Berg 1'] });
    expect(window).toEqual({ from: '2026-12-12', to: '2026-12-18' });
    // The hour from midnight was due five days and two hours after its end.
    expect(notes).toEqual([
      'Newer values are overdue. The newest published interval ended at 2026-12-19T00:00:00+01:00.',
    ]);
  });

  it('without a recent value come with the advice to name a window', async () => {
    expect((await read({ units: ['Mute'] })).notes).toEqual([
      'Nothing recent is published for U-MUTE. Ask for an earlier time.',
    ]);
  });

  it('are read over the same date in the clock of each', async () => {
    const args = { units: ['Porto', 'Berg 1'], from: '2026-12-01', to: '2026-12-01' };
    const { coverage, rows, summary } = await read({ ...args, limit: 2 });
    expect(rows.map(({ start }: any) => start)).toEqual([
      '2026-12-01T00:00:00+01:00',
      '2026-12-01T00:00:00+00:00',
    ]);
    expect(summary.map((each: any) => [each.unit, each.output_mwh])).toEqual([
      ['Porto', 720],
      ['Berg 1', 1200],
    ]);
    expect(coverage).toMatchObject([
      { unit: 'U-PORTO', outcome: 'complete', intervals_expected: 24 },
      { unit: 'U-BERG-1', outcome: 'complete', intervals_expected: 24 },
    ]);
    // The German day begins in November, by UTC.
    expect(several.loaded).toEqual([
      'units all',
      'unit_generation 2026-11',
      'unit_generation 2026-12',
    ]);
  });

  it('have the capacity that stayed the same as one entry', async () => {
    const registered = [{ mw: 200, from: '1970-01-01', to: null }];
    const newYear = await read({ units: ['Berg 1'], from: '2025-12-31', to: '2026-01-01' });
    expect(newYear.summary).toMatchObject([{ unit: 'Berg 1', registered }]);
    const inside = await read({ units: ['Berg 2'], to: '2026-12-19' });
    expect(inside.summary).toMatchObject([{ unit: 'Berg 2', registered }]);
  });

  it('are summed up with the name of their plant, and consumption only where there was any', async () => {
    const { rows, summary } = await read({ units: ['Berg 1'], ...DAY18, limit: 1 });
    expect(summary[0]).toMatchObject({ unit: 'Berg 1', plant: 'Kraftwerk Berg' });
    expect(summary[0]).not.toHaveProperty('consumption_mwh');
    expect(rows).toEqual([
      { unit: 'Berg 1', code: 'U-BERG-1', start: '2026-12-18T00:00:00+01:00', output_mw: 50 },
    ]);
  });

  it('that share a plant name in two countries are two candidates', async () => {
    const { ambiguous, notice } = await read({ units: ['Avon'] });
    expect(ambiguous[0].candidates.map(({ code }: any) => code)).toEqual([
      'P-AVON-DE',
      'P-AVON-FR',
    ]);
    expect(notice).toBe('"Avon" fits 2 plants. Pass the code of the one you mean.');
  });

  it('stay in the answer with published output, whatever the registry says of them', async () => {
    const { notes, summary } = await read({ units: ['Berg 1', 'Gone', 'Solo'], ...DAY18 });
    expect(summary.map(({ code }: any) => code)).toEqual(['U-BERG-1', 'U-GONE']);
    expect(notes).toEqual([
      expect.stringMatching(/^Left out, .* no output is published: Solo \(P-SOLO\)\.$/),
      expect.stringMatching(
        /^The registry has no usable capacity in this window for Gone \(U-GONE\)/,
      ),
    ]);
  });

  it('without output have no gaps when closed, and no note on their capacity', async () => {
    const shut = await read({ units: ['Shut'], ...DAY18 });
    expect(shut.coverage).toMatchObject([
      { outcome: 'not_reported', intervals_expected: 0, gaps: [] },
    ]);
    const mute = await read({ units: ['Mute'], ...DAY18 });
    expect(mute.coverage).toMatchObject([{ outcome: 'missing_upstream' }]);
    expect(mute.notes).toEqual([]);
  });

  describe('while a file is on its way', () => {
    it('are not called closed or silent before their output is loaded', async () => {
      several.setFile(DECEMBER, 'loading');
      for (const units of [['Shut'], ['Solo']]) {
        const { coverage, notes, outcome } = await read({ units, ...DAY18 });
        expect([outcome, coverage[0].outcome, notes]).toEqual(['loading', 'loading', []]);
      }
    });

    it('are not called late before the newest month is loaded', async () => {
      several.setFile(DECEMBER, 'loading');
      const { notes, outcome } = await read({ units: ['Berg 1'] });
      expect([outcome, notes]).toEqual(['loading', []]);
    });

    it('have no missing hours where a month failed', async () => {
      const failed = serviceUnavailable('No answer.', { reason: 'upstream_unavailable' });
      several.setFile({ dataset: 'unit_generation', period: '2026-11' }, { failed });
      const { coverage, outcome } = await read({
        units: ['Berg 1'],
        from: '2026-11-30',
        to: '2026-12-01',
      });
      expect(outcome).toBe('loading');
      expect(coverage[0].gaps.map(({ state }: any) => state)).not.toContain('missing');
    });

    it('are not called unknown before the registry is loaded, and their output loads beside it', async () => {
      several.setFile(UNITS, 'loading');
      const { data, error } = await several.call(getUnitGeneration, { units: ['Zzyzx'], ...DAY18 });
      expect(error).toBeUndefined();
      expect(data).toMatchObject({ outcome: 'loading', pending_files: ['units all'] });
      expect(several.loaded).toEqual(['units all', 'unit_generation 2026-12']);
    });
  });
});

describe('the newest seven days', () => {
  const spring = useTools(
    {
      series: [hourly('U-BERG', 'output', '2026-03-24T23:00Z', runs([167, 50]))],
      units: [unit('U-BERG', 'Berg')],
    },
    { now: '2026-04-04T05:00Z' },
  );

  it('are seven dates when the clocks went forward in between', async () => {
    const { data } = await spring.call(getUnitGeneration, { units: ['Berg'] });
    expect(data.window).toEqual({ from: '2026-03-25', to: '2026-03-31' });
    expect(data).toMatchObject({ outcome: 'complete', total_rows: 167 });
  });
});

describe('a plant with a retired unit sharing its name', () => {
  const AT = eicOf('AT');
  const HAUSLING = {
    area: AT,
    fuel: 'pumped_storage',
    location: 'Zillertal',
    plantCode: 'P-HAUSLING',
    plantName: 'Häusling',
  };
  const retired = useTools(
    {
      series: [
        hourly('U-HAUSLING-OLD', 'output', '2024-06-14T22:00Z', runs([24, 150]), AT),
        hourly('U-HAUSLING-11', 'output', '2026-12-17T23:00Z', runs([24, 90]), AT),
        hourly('U-HAUSLING-12', 'output', '2026-12-17T23:00Z', runs([24, 12]), AT),
      ],
      units: [
        unit('U-HAUSLING-OLD', 'Häusling', {
          ...HAUSLING,
          status: 'COMMISSIONED',
          unitMw: 420,
          validFrom: sec('2011-07-01T00:00Z'),
          validTo: sec('2024-12-12T00:00Z'),
        }),
        unit('U-HAUSLING-OLD', 'Häusling', {
          ...HAUSLING,
          status: 'DECOMMISSIONED',
          unitMw: 420,
          validFrom: sec('2024-12-12T00:00Z'),
          validTo: null,
        }),
        unit('U-HAUSLING-11', 'Haeusling TU 11', {
          ...HAUSLING,
          status: 'COMMISSIONED',
          unitMw: 210,
          validFrom: sec('2024-12-12T00:00Z'),
          validTo: null,
        }),
        unit('U-HAUSLING-12', 'Haeusling TU 12', {
          ...HAUSLING,
          status: 'COMMISSIONED',
          unitMw: 210,
          validFrom: sec('2024-12-12T00:00Z'),
          validTo: null,
        }),
      ],
    },
    { now: '2026-12-24T05:00Z' },
  );

  it('drops the silent retired unit with a note and returns active siblings in a current window', async () => {
    const answer = await retired.call(getUnitGeneration, {
      units: ['Häusling'],
      from: '2026-12-18',
      to: '2026-12-18',
      resolution: 'day',
    });
    expect(answer.data.outcome).toBe('complete');
    expect(answer.data.summary.map(({ code, output_mwh }: any) => [code, output_mwh])).toEqual([
      ['U-HAUSLING-11', 2160],
      ['U-HAUSLING-12', 288],
    ]);
    expect(answer.data.notes).toEqual([
      'Left out, because the registry has them as not in service or without units in this window, and no output is published: Häusling (U-HAUSLING-OLD).',
    ]);
    expect(missingFromText(answer)).toEqual([]);
  });

  it('still returns the retired unit’s output in a historical window when it was in service', async () => {
    const answer = await retired.call(getUnitGeneration, {
      units: ['Häusling'],
      from: '2024-06-15',
      to: '2024-06-15',
      resolution: 'day',
    });
    expect(answer.data.outcome).toBe('complete');
    expect(answer.data.summary.map(({ code, output_mwh }: any) => [code, output_mwh])).toEqual([
      ['U-HAUSLING-OLD', 3600],
    ]);
    expect(answer.data.notes).toEqual([
      'Left out, because the registry has them as not in service or without units in this window, and no output is published: Haeusling TU 11 (U-HAUSLING-11), Haeusling TU 12 (U-HAUSLING-12).',
    ]);
    expect(missingFromText(answer)).toEqual([]);
  });
});

describe('gaps_limit wiring', () => {
  const patchy = [200, null, 200, null, 200, null, 200, null, ...Array(16).fill(200)];
  const gapTools = useTools(
    {
      units: [plant('EPC1', 'Počerady'), plant('EPC2', 'Počerady 2')],
      series: [
        {
          area: CZ,
          column: 'output',
          dataset: 'unit_generation',
          item: 'U-EPC1',
          minutes: 60,
          start: '2026-12-17T23:00Z',
          values: patchy,
        },
        {
          area: CZ,
          column: 'output',
          dataset: 'unit_generation',
          item: 'U-EPC2',
          minutes: 60,
          start: '2026-12-17T23:00Z',
          values: Array(24).fill(200),
        },
      ],
    },
    { now: '2026-12-24T05:00Z' },
  );

  it('cuts unit coverage gaps, keeps gaps_total on unit-keyed entries, and emits gapsNotice', async () => {
    const answer = await gapTools.call(getUnitGeneration, {
      units: ['U-EPC1', 'U-EPC2'],
      from: '2026-12-18',
      to: '2026-12-18',
      limit: 0,
      gaps_limit: 1,
    });
    const epc1 = answer.data.coverage.find(({ unit }: { unit: string }) => unit === 'U-EPC1');
    const epc2 = answer.data.coverage.find(({ unit }: { unit: string }) => unit === 'U-EPC2');
    expect(epc1.gaps).toHaveLength(1);
    expect(epc1.gaps_total).toBe(4);
    expect(epc1).not.toHaveProperty('area');
    expect(epc2).not.toHaveProperty('gaps_total');
    expect(answer.data.notice).toBe(
      'Coverage lists 1 of 4 gaps. For all of them, pass gaps_limit 4.',
    );
    expect(missingFromText(answer)).toEqual([]);
  });
});
