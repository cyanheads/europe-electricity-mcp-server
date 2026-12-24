/**
 * @fileoverview Series set beside each other, and areas that hold the same power.
 * @module tests/services/series/side-by-side
 */

import { describe, expect, it } from 'vitest';
import { resolveAreas } from '@/services/areas/resolve.js';
import { difference, overlapNotes, regrid, wholeMonths } from '@/services/series/side-by-side.js';
import { toTimeline } from '@/services/series/timeline.js';
import type { AreaRecord } from '@/services/types.js';
import { listed, sec, seriesOf, timelineOf } from './series-of.js';

describe('two series on common intervals', () => {
  it('are subtracted on the finest intervals either of them has', () => {
    const load = seriesOf({ minutes: 60, start: '2026-07-07T10:00Z', values: [500, 700] });
    const wind = seriesOf({ minutes: 15, start: '2026-07-07T10:00Z', values: [10, 20, null, 40] });
    const window = { from: sec('2026-07-07T10:00Z'), to: sec('2026-07-07T12:00Z') };
    const grid = toTimeline([load, wind], window);
    const rest = difference(
      regrid(toTimeline([load], window), grid),
      regrid(toTimeline([wind], window), grid),
    );
    expect([...rest.minutes]).toEqual([15, 15, 15, 15, 60]);
    expect(listed(rest.value)).toEqual([490, 480, null, 460, null]);
    expect([...rest.start]).toEqual([...grid.start]);
  });
});

describe('wholeMonths', () => {
  it('widens a window to the UTC months it touches, over a turn of the year', () => {
    expect(wholeMonths({ from: sec('2025-12-31T23:00Z'), to: sec('2026-02-01T00:00Z') })).toEqual([
      { from: sec('2025-12-01T00:00Z'), to: sec('2026-01-01T00:00Z') },
      { from: sec('2026-01-01T00:00Z'), to: sec('2026-02-01T00:00Z') },
    ]);
  });
});

describe('overlapNotes', () => {
  const areas = (...codes: string[]) =>
    codes.map((code) => resolveAreas([code], { use: 'national' }).areas[0]?.record as AreaRecord);

  it('says which listed area lies in another listed one (R2)', () => {
    expect(overlapNotes(areas('DE_LU', 'FR', 'DE'))).toEqual([
      "DE_LU lies in Germany, which is listed too. The same power is in both, so don't add them up.",
    ]);
    expect(overlapNotes(areas('NO', 'NO2', 'NO5'))).toHaveLength(2);
  });

  it('looks past a parent that is not listed', () => {
    expect(overlapNotes(areas('GB_IFA', 'UK'))).toEqual([
      expect.stringMatching(/^GB_IFA lies in United Kingdom,/),
    ]);
  });

  it('says nothing about areas beside each other', () => {
    expect(overlapNotes(areas('NO1', 'NO2', 'SE3', 'FR'))).toEqual([]);
  });
});

it('keeps a value where the grid has the same intervals', () => {
  const t = timelineOf('2026-07-07T10:00Z', 15, [1, null, 3]);
  expect(listed(regrid(t, t).value)).toEqual([1, null, 3]);
});
