/**
 * @fileoverview Shared formatting and span extraction for published-zero notes.
 * @module tests/mcp-server/tools/zero-notes
 */

import { describe, expect, it } from 'vitest';
import { timelineZeroSpan, timestampZeroSpan, zeroNote } from '@/mcp-server/tools/zero-notes.js';
import type { DatasetId, Timeline } from '@/services/types.js';
import { sec } from '../../services/series/series-of.js';

describe('zeroNote', () => {
  it('returns no note when no area is affected', () => {
    expect(zeroNote('load', [])).toEqual([]);
    expect(zeroNote('load', [undefined, undefined])).toEqual([]);
  });

  it('formats a single point without a range and a distinct pair with "to"', () => {
    expect(
      zeroNote('load_forecast', [
        { area: 'EE', first: '2026-11-08T15:15:00+02:00', last: '2026-11-08T15:15:00+02:00' },
      ]),
    ).toEqual([
      'Day-ahead load forecast: published 0 for EE (2026-11-08T15:15:00+02:00). A zero here is as published and can stand for a missing value, so means, totals, lows, changes or forecast errors that include it can be wrong.',
    ]);

    expect(
      zeroNote('load', [
        { area: 'MK', first: '2026-11-25T00:00:00+01:00', last: '2026-12-01T23:00:00+01:00' },
      ]),
    ).toEqual([
      'Actual total load: published 0 for MK (2026-11-25T00:00:00+01:00 to 2026-12-01T23:00:00+01:00). A zero here is as published and can stand for a missing value, so means, totals, lows, changes or forecast errors that include it can be wrong.',
    ]);
  });

  it('groups multiple areas into one note per dataset in order, skipping undefined entries', () => {
    expect(
      zeroNote('hydro_storage', [
        undefined,
        { area: 'GE', first: '2021-W01', last: '2026-W43' },
        undefined,
        { area: 'SI', first: '2025-W13', last: '2025-W13' },
      ]),
    ).toEqual([
      'Energy stored in reservoirs and hydro storage plants, by week: published 0 for GE (2021-W01 to 2026-W43), SI (2025-W13). A zero here is as published and can stand for a missing value, so means, totals, lows, changes or forecast errors that include it can be wrong.',
    ]);
  });

  it.each<[DatasetId, string]>([
    ['load', 'Actual total load'],
    ['load_forecast', 'Day-ahead load forecast'],
    ['load_forecast_long', 'Week-ahead, month-ahead and year-ahead load forecasts'],
    ['installed_capacity', 'Installed generating capacity by fuel'],
    ['hydro_storage', 'Energy stored in reservoirs and hydro storage plants, by week'],
    ['generation', 'Actual generation by fuel'],
  ])('names dataset %s by its canonical title', (dataset, title) => {
    const [note] = zeroNote(dataset, [{ area: 'SK', first: '2026', last: '2026' }]);
    expect(note).toBe(
      `${title}: published 0 for SK (2026). A zero here is as published and can stand for a missing value, so means, totals, lows, changes or forecast errors that include it can be wrong.`,
    );
  });
});

describe('timelineZeroSpan', () => {
  const timeline = (starts: string[], values: number[]): Timeline => ({
    start: Float64Array.from(starts, sec),
    minutes: Uint16Array.from(starts, () => 60),
    value: Float64Array.from(values),
  });

  it('returns undefined for non-zero, negative, or NaN values', () => {
    const t = timeline(
      ['2026-11-24T23:00Z', '2026-11-25T00:00Z', '2026-11-25T01:00Z'],
      [100, Number.NaN, -5],
    );
    expect(timelineZeroSpan('MK', t, 'Europe/Skopje')).toBeUndefined();
  });

  it('returns first and last zero interval formatted in the given time zone', () => {
    const single = timeline(['2026-11-08T13:00Z', '2026-11-08T13:15Z'], [850, 0]);
    expect(timelineZeroSpan('EE', single, 'Europe/Tallinn')).toEqual({
      area: 'EE',
      first: '2026-11-08T15:15:00+02:00',
      last: '2026-11-08T15:15:00+02:00',
    });

    const range = timeline(
      ['2026-11-24T23:00Z', '2026-11-25T00:00Z', '2026-11-25T01:00Z', '2026-11-25T02:00Z'],
      [0, 500, 0, 600],
    );
    expect(timelineZeroSpan('MK', range, 'Europe/Skopje')).toEqual({
      area: 'MK',
      first: '2026-11-25T00:00:00+01:00',
      last: '2026-11-25T02:00:00+01:00',
    });
  });
});

describe('timestampZeroSpan', () => {
  it('returns undefined when empty and earliest/latest regardless of input order', () => {
    expect(timestampZeroSpan('MD', [], 'Europe/Chisinau')).toBeUndefined();
    expect(
      timestampZeroSpan(
        'MD',
        [sec('2026-12-07T23:00Z'), sec('2026-12-07T22:00Z'), sec('2026-12-07T22:00Z')],
        'Europe/Chisinau',
      ),
    ).toEqual({
      area: 'MD',
      first: '2026-12-08T00:00:00+02:00',
      last: '2026-12-08T01:00:00+02:00',
    });
  });
});
