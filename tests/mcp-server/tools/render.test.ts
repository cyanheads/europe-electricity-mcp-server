/**
 * @fileoverview The text of an answer: where each field stands, tables and records, and published strings kept inert.
 * @module tests/mcp-server/tools/render.test
 */

import { describe, expect, it } from 'vitest';
import { formatAnswer } from '@/mcp-server/tools/render.js';
import { missingFromText } from '../../helpers/surfaces.js';

const textOf = (result: object, records?: string[]): string => {
  const blocks = formatAnswer(result, records && { records });
  expect(blocks).toHaveLength(1);
  const [block] = blocks;
  return block?.type === 'text' ? block.text : '';
};

describe('the order', () => {
  it('is outcome and notes, the tool’s own fields, then rows, coverage, areas and source', () => {
    const text = textOf({
      source: { credit: 'Source: X' },
      areas: [{ code: 'NO2' }],
      rows: [{ start: '2026-07-01' }],
      next_offset: 1,
      total_rows: 2,
      mine: 5,
      coverage: [{ area: 'NO2' }],
      staged: { row_count: 2 },
      notes: ['One | two', 'Three'],
      window: { from: '2026-07-01', to: '2026-07-02' },
      outcome: 'complete',
    });
    expect(text).toBe(
      [
        '**outcome:** complete · **window:** 2026-07-01 to 2026-07-02',
        '**notes**\n\n- One \\| two\n- Three',
        '**mine:** 5',
        '## rows',
        '| start |\n| --- |\n| 2026-07-01 |',
        '**total_rows:** 2 · **next_offset:** 1',
        '## staged',
        '**row_count:** 2',
        '## coverage',
        '| area |\n| --- |\n| NO2 |',
        '## areas',
        '| code |\n| --- |\n| NO2 |',
        '## source',
        '**credit:** Source: X',
      ].join('\n\n'),
    );
  });

  it('leaves out empty lists that open an answer, and says of others that they are empty', () => {
    const text = textOf({ outcome: 'complete', notes: [], unresolved: [], mine: [], rows: [] });
    expect(text).toBe('**outcome:** complete\n\n**mine:** none\n\n**rows:** none on this page');
  });
});

describe('a list', () => {
  it('is a table with a column for each field any entry has, in their order', () => {
    const rows = [
      { a: 1, c: 0 },
      { a: 2, b: -0.5, c: null },
    ];
    expect(textOf({ rows })).toBe(
      '## rows\n\n| a | b | c |\n| --- | --- | --- |\n| 1 |  | 0 |\n| 2 | -0.5 | null |',
    );
  });

  it('writes a point and a pair of bounds in one cell, and other objects field by field', () => {
    const rows = [
      {
        peak: { value: 5, start: '2026-07-01T12:00:00+02:00' },
        span: { from: '2026-07-01', to: null },
        earlier: { min: 1, years: [2024, 2025] },
      },
    ];
    expect(textOf({ rows })).toBe(
      '## rows\n\n| peak | span | earlier.min | earlier.years |\n| --- | --- | --- | --- |\n| 5 at 2026-07-01T12:00:00+02:00 | 2026-07-01 to null | 1 | 2024, 2025 |',
    );
  });

  it('keeps every field of an object that only looks like a point or a pair of bounds', () => {
    const rows = [{ peak: { value: 5, start: '01:00', mw: 7 }, span: { from: 1, to: 2, step: 3 } }];
    expect(textOf({ rows })).toBe(
      '## rows\n\n| peak.value | peak.start | peak.mw | span.from | span.to | span.step |\n| --- | --- | --- | --- | --- | --- |\n| 5 | 01:00 | 7 | 1 | 2 | 3 |',
    );
  });

  it('inside an object of a list is a table of its own as well', () => {
    const rows = [{ area: 'NO2', detail: { n: 1, steps: [{ mw: 5 }, { mw: 6 }] } }];
    expect(textOf({ rows })).toBe(
      [
        '## rows',
        '| area | detail.n |\n| --- | --- |\n| NO2 | 1 |',
        '### rows.detail.steps',
        '| area | mw |\n| --- | --- |\n| NO2 | 5 |\n| NO2 | 6 |',
      ].join('\n\n'),
    );
  });

  it('inside a list is a table of its own that says whose entries they are', () => {
    const coverage = [
      { area: 'NO2', dataset: 'load', gaps: [{ start: '01:00', area: 'x' }] },
      { area: 'NO2', dataset: 'prices', gaps: [] },
      { area: 'DK1', dataset: 'load', gaps: [{ start: '02:00' }, { start: '03:00' }] },
    ];
    expect(textOf({ coverage })).toBe(
      [
        '## coverage',
        '| area | dataset |\n| --- | --- |\n| NO2 | load |\n| NO2 | prices |\n| DK1 | load |',
        '### coverage.gaps',
        '| area | dataset | start | coverage.gaps.area |\n| --- | --- | --- | --- |\n| NO2 | load | 01:00 | x |\n| DK1 | load | 02:00 |  |\n| DK1 | load | 03:00 |  |',
      ].join('\n\n'),
    );
  });

  it('is written entry by entry when named as records, long text on a line of its own', () => {
    const long = 'x'.repeat(81);
    const rows = [
      {
        id: 'A-1',
        mw: 0,
        reason: 'y'.repeat(80),
        comment: long,
        steps: [{ start: '01:00', mw: 5 }],
      },
      { id: 'A-2' },
    ];
    expect(textOf({ rows }, ['rows'])).toBe(
      [
        '## rows',
        '### id: A-1',
        `**mw:** 0 · **reason:** ${'y'.repeat(80)}`,
        `**comment:** ${long}`,
        '**steps**',
        '| start | mw |\n| --- | --- |\n| 01:00 | 5 |',
        '### id: A-2',
      ].join('\n\n'),
    );
  });

  it('with a line break in a cell becomes records, since a table row ends there', () => {
    const text = textOf({
      rows: [
        { id: 1, words: 'one\ntwo | three' },
        { id: 2, words: 'four' },
      ],
    });
    expect(text).not.toContain('| --- |');
    expect(text).toContain('### id: 1');
    expect(text).toMatch(/\*\*words:\*\* one\\?\s*\n?.*two \\\| three/);
    expect(text).toContain('**words:** four');
    // A break in the first field, which then is no heading, a break of another kind or one inside a list of texts count too.
    const first = textOf({ rows: [{ words: 'a\nb', n: 1 }] });
    expect(first).not.toContain('| --- |');
    expect(first).toContain('**words:** a');
    expect(first).not.toContain('### words');
    expect(textOf({ rows: [{ n: 1, words: 'a\rb' }] })).not.toContain('| --- |');
    expect(textOf({ rows: [{ n: 1, words: ['a', 'b\nc'] }] })).not.toContain('| --- |');
  });
});

describe('a published string', () => {
  it.each([
    ['a pipe', 'a|b', /[^\\]\|b/],
    ['bold text', '**a**', /[^\\]\*a/],
    ['code', '`a`', /[^\\]`a/],
    ['a link', '[a](https://x.test)', /[^\\]\[a/],
    ['HTML', '<script>a</script>', /[^\\]<script/],
    ['a heading after a break', 'a\n# b', /\n# b/],
    ['a list item after a break', 'a\n- b', /\n- b/],
  ])('with %s stays text', (_what, written, live) => {
    const text = textOf({ mine: written });
    expect(text).not.toMatch(live);
    expect(text.replace(/\\/g, '')).toContain(written.split('\n')[0]);
  });

  it('that is a web address can be followed, unless it holds more than that', () => {
    expect(textOf({ url: 'https://example.test/a_b?c=1' })).toBe(
      '**url:** <https://example.test/a_b?c=1>',
    );
    expect(textOf({ url: 'https://example.test/ <b>' })).not.toMatch(/(?<!\\)<b>/);
    expect(textOf({ url: 'javascript:alert(1)' })).not.toContain('<javascript');
    expect(textOf({ rows: [{ url: 'https://example.test/a|b' }] })).toContain('a\\|b');
    expect(textOf({ url: 'https://example.test/<b>' })).not.toMatch(/(?<!\\)<b>/);
  });

  it('may be the name of a column or a key', () => {
    const text = textOf({ rows: [{ 'a|b': 1, '<i>': 2 }] });
    expect(text).toContain('a\\|b');
    expect(text).not.toMatch(/(?<!\\)<i>/);
  });

  it('is inert inside a mixed list as well', () => {
    const text = textOf({ rows: [{ list: [{ tag: '<b>|' }, 1, null] }] });
    expect(text).not.toMatch(/(?<!\\)<b>/);
    expect(text).toContain('null');
  });
});

it('writes null, false and 0 as what they are', () => {
  expect(textOf({ a: null, b: false, c: 0, d: undefined })).toBe(
    '**a:** null · **b:** false · **c:** 0',
  );
});

describe('coverage with and without gaps_total', () => {
  const baseEntry = {
    area: 'FR',
    dataset: 'load',
    outcome: 'partial',
    interval_minutes: 60,
    intervals_expected: 24,
    intervals_present: 20,
    newest: '2026-07-01T23:00:00+02:00',
  };

  it('omits the gaps_total column on uncut coverage and passes missingFromText (characterization)', () => {
    const data = {
      outcome: 'partial',
      coverage: [
        {
          ...baseEntry,
          gaps: [
            {
              start: '2026-07-01T01:00:00+02:00',
              end: '2026-07-01T02:00:00+02:00',
              state: 'missing',
            },
          ],
        },
        { ...baseEntry, area: 'ES', outcome: 'complete', intervals_present: 24, gaps: [] },
      ],
    };
    const text = textOf(data);
    expect(text).not.toContain('gaps_total');
    expect(text).toContain('### coverage.gaps');
    expect(missingFromText({ data, text })).toEqual([]);
  });

  it('renders gaps_total in ## coverage for cut entries, blank for uncut ones, and omits ### coverage.gaps when all gaps are empty', () => {
    const cut = {
      outcome: 'partial',
      coverage: [
        {
          ...baseEntry,
          gaps: [
            {
              start: '2026-07-01T01:00:00+02:00',
              end: '2026-07-01T02:00:00+02:00',
              state: 'missing',
            },
          ],
          gaps_total: 12,
        },
        { ...baseEntry, area: 'ES', outcome: 'complete', intervals_present: 24, gaps: [] },
      ],
    };
    const cutText = textOf(cut);
    expect(cutText).toContain(
      '| area | dataset | outcome | interval_minutes | intervals_expected | intervals_present | newest | gaps_total |',
    );
    expect(cutText).toContain(
      '| FR | load | partial | 60 | 24 | 20 | 2026-07-01T23:00:00+02:00 | 12 |',
    );
    expect(cutText).toContain(
      '| ES | load | complete | 60 | 24 | 24 | 2026-07-01T23:00:00+02:00 |  |',
    );
    expect(cutText).toContain('### coverage.gaps');
    expect(missingFromText({ data: cut, text: cutText })).toEqual([]);

    const zero = {
      outcome: 'partial',
      coverage: [
        { ...baseEntry, gaps: [], gaps_total: 12 },
        { ...baseEntry, area: 'ES', outcome: 'complete', intervals_present: 24, gaps: [] },
      ],
    };
    const zeroText = textOf(zero);
    expect(zeroText).toContain(
      '| FR | load | partial | 60 | 24 | 20 | 2026-07-01T23:00:00+02:00 | 12 |',
    );
    expect(zeroText).not.toContain('### coverage.gaps');
    expect(missingFromText({ data: zero, text: zeroText })).toEqual([]);

    const byUnit = {
      outcome: 'partial',
      coverage: [
        { unit: 'U-1', dataset: 'unit_generation', outcome: 'partial', gaps: [], gaps_total: 5 },
      ],
    };
    const unitText = textOf(byUnit);
    expect(unitText).toContain('| unit | dataset | outcome | gaps_total |');
    expect(unitText).toContain('| U-1 | unit_generation | partial | 5 |');
    expect(missingFromText({ data: byUnit, text: unitText })).toEqual([]);
  });
});
