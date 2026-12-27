/**
 * @fileoverview Flows and schedules across an area's borders: signs, totals, which neighbours are listed, and borders that
 * are late, new or filed in one direction.
 * @module tests/mcp-server/tools/definitions/get-flows
 */

import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dataframeDescribe } from '@/mcp-server/tools/definitions/dataframe-describe.tool.js';
import { dataframeQuery } from '@/mcp-server/tools/definitions/dataframe-query.tool.js';
import { getFlows } from '@/mcp-server/tools/definitions/get-flows.tool.js';
import {
  eicOf,
  publishedFlows,
  publishedNetPositions,
} from '../../../fixtures/published/read-published.js';
import type { SeedSeries } from '../../../helpers/seed-cache.js';
import { missingFromText } from '../../../helpers/surfaces.js';
import { useTools } from '../../../helpers/use-tools.js';

type Values = readonly (number | null)[];
const times = (count: number, value: number | null) => Array<number | null>(count).fill(value);

/** Hourly power from one area to another. */
const flow = (from: string, to: string, start: string, values: Values): SeedSeries => ({
  area: eicOf(from),
  column: 'flow',
  dataset: 'flows',
  minutes: 60,
  partner: eicOf(to),
  start,
  values,
});
/** Both directions of a border. */
const border = (from: string, to: string, start: string, out: Values, back: Values) => [
  flow(from, to, start, out),
  flow(to, from, start, back),
];
const scheduled = (
  column: 'day_ahead' | 'total',
  from: string,
  to: string,
  values: Values,
): SeedSeries => ({
  ...flow(from, to, '2026-12-22T23:00Z', values),
  column,
  dataset: 'schedules',
});
const codesOf = (data: { borders: { code: string }[] }) => data.borders.map(({ code }) => code);

describe('France and Great Britain in July 2026, as published', () => {
  const tools = useTools({ series: publishedFlows() }, { now: '2026-12-24T05:00Z' });
  const july = { from: '2026-07-01T00:00Z', to: '2026-08-01T00:00Z' };

  it('share one border, which holds the three cables without listing them (T11)', async () => {
    const answer = await tools.call(getFlows, { area: 'France', ...july, limit: 744 });
    const { data } = answer;
    expect(data).toMatchObject({ outcome: 'complete', counterpart_level: 'country' });
    expect(data.borders).toEqual([
      {
        code: 'UK',
        name: 'United Kingdom',
        export_mwh: 2286329.9,
        import_mwh: 5442.4,
        net_mwh: 2280887.5,
        hours_exporting: 740,
        hours_importing: 4,
        peak_export: { value: 4082.9, start: '2026-07-08T20:00:00+02:00' },
        peak_import: { value: 1857.6, start: '2026-07-02T06:00:00+02:00' },
        newest: { start: '2026-08-01T01:00:00+02:00', net_mw: expect.any(Number) },
      },
    ]);
    expect(data.net_position).toEqual({
      net_mwh: 2280887.5,
      mean_mw: 3065.7,
      method: 'sum_of_borders',
    });
    expect(answer.text).not.toContain('IFA');
    expect(missingFromText(answer)).toEqual([]);
  });

  it.each([
    ['GB-IFA', 'GB_IFA', 1184453, 1963.8],
    ['GB_IFA2', 'GB_IFA2', 560450.9, 2189.6],
    ['GB ElecLink', 'GB_ElecLink', 541426, 1289],
    ['Great Britain', 'GB', 2286329.9, 5442.4],
  ])('have the flow of %s on its own when it is named', async (counterpart, code, out, back) => {
    const { data } = await tools.call(getFlows, { area: 'FR', counterpart, ...july, limit: 0 });
    expect(data.counterpart_level).toBe('price_zone');
    expect(data.borders).toMatchObject([{ code, export_mwh: out, import_mwh: back }]);
    // The net of one border isn't the country's position.
    expect(data.net_position).toBeNull();
  });

  it('are seen from the other side with the signs turned', async () => {
    const { data } = await tools.call(getFlows, { area: 'Great Britain', ...july, limit: 0 });
    expect(data.counterpart_level).toBe('price_zone');
    expect(data.borders).toMatchObject([
      {
        code: 'FR',
        export_mwh: 5442.4,
        import_mwh: 2286329.9,
        net_mwh: -2280887.5,
        hours_exporting: 4,
        hours_importing: 740,
      },
    ]);
  });

  it('are not sent to another basis for a time before the first file', async () => {
    const early = { area: 'France', from: '2013-05-01', to: '2013-05-02' };
    const { data } = await tools.call(getFlows, early);
    expect(data.outcome).toBe('not_reported');
    expect(data.notes).toEqual([
      'Physical flows across borders: the published data begins in 2014-04.',
    ]);
  });

  it('add up by day over all borders', async () => {
    const { data } = await tools.call(getFlows, {
      area: 'France',
      counterpart: 'total',
      from: '2026-07',
      to: '2026-07',
      resolution: 'day',
    });
    expect(data.rows).toHaveLength(31);
    // The first two hours of 1 July in Paris belong to June in UTC, whose file isn't there.
    expect(data.rows[0]).toEqual({
      counterpart: 'total',
      start: '2026-07-01T00:00:00+02:00',
      net_mw: 3401.4,
      export_mw: 3401.4,
      import_mw: 0,
      net_mwh: 74829.8,
      export_mwh: 74829.8,
      import_mwh: 0,
      unreported_intervals: 2,
    });
    expect(data.rows[30]).toEqual({
      counterpart: 'total',
      start: '2026-07-31T00:00:00+02:00',
      net_mw: 2219.5,
      export_mw: 2243.1,
      import_mw: 23.7,
      net_mwh: 53267.5,
      export_mwh: 53835.5,
      import_mwh: 568,
    });
  });
});

describe('borders published at different intervals', () => {
  const start = '2026-12-10T00:00Z';
  const tools = useTools(
    {
      series: [
        ...border('FR', 'ES', start, [60], [0]),
        ...border('FR', 'BE', start, times(4, 120), times(4, 0)).map((row) => ({
          ...row,
          minutes: 15,
        })),
      ],
    },
    { canvas: true, now: '2026-12-24T05:00Z' },
  );

  it('clips each border on its own grid and the total on the common grid', async () => {
    const args = {
      area: 'FR',
      from: '2026-12-10T00:14Z',
      to: '2026-12-10T00:31Z',
      resolution: 'native',
    };
    const borders = await tools.call(getFlows, args);
    expect(borders.data.rows).toMatchObject([
      { counterpart: 'BE', duration_minutes: 1 },
      { counterpart: 'ES', duration_minutes: 17 },
      { counterpart: 'BE', duration_minutes: 15 },
      { counterpart: 'BE', duration_minutes: 1 },
    ]);
    const total = await tools.call(getFlows, { ...args, counterpart: 'total', stage: true });
    expect(total.data.rows).toMatchObject([
      { duration_minutes: 1, net_mw: 180 },
      { duration_minutes: 15, net_mw: 180 },
      { duration_minutes: 1, net_mw: 180 },
    ]);
    expect(total.text).toContain('duration_minutes');
    expect(missingFromText(total)).toEqual([]);
    expect(total.data.net_position.net_mwh).toBe(51);
    const result = await tools.call(dataframeQuery, {
      sql: `select sum(net_mw * duration_minutes / 60) as mwh from ${total.data.staged.table}`,
    });
    expect(result.data.rows).toEqual([{ mwh: 51 }]);
  });
});

describe('the borders of a country', () => {
  // France has reported up to 04:00Z. Belgium is two hours behind.
  const START = '2026-12-23T04:00Z';
  const both = (from: string, to: string, out: number, back: number) =>
    border(from, to, START, times(24, out), times(24, back));
  const tools = useTools(
    {
      series: [
        ...both('FR', 'DE', 800, 100),
        // The same border again, by price zone and control area.
        ...both('FR', 'DE_LU', 800, 100),
        ...both('FR', 'DE_Amprion', 500, 60),
        ...border(
          'FR',
          'ES',
          START,
          [...times(12, 500), ...times(12, 0)],
          [...times(12, 0), ...times(12, 900)],
        ),
        ...border('FR', 'BE', START, times(22, 50), times(22, 0)),
        // Slovenia's border is filed in one direction.
        flow('HR', 'SI', START, times(24, 130)),
        ...both('HR', 'HU', 20, 70),
        // Norway is listed as a country by Denmark, and only by zone by Sweden and the Netherlands.
        ...both('DK', 'NO', 11, 1),
        ...both('SE4', 'DE_LU', 33, 3),
        ...both('NL', 'NO2', 44, 4),
        ...both('NL', 'BE', 5, 8),
        // A zone, and one of the cables inside it.
        ...both('DK1', 'GB', 90, 0),
        ...both('DK1', 'GB_IFA', 60, 0),
        // A link that opened on 10 December.
        ...border('PL', 'CZ', '2026-12-08T23:00Z', times(48, 100), times(48, 0)),
        ...border('PL', 'LT', '2026-12-10T00:00Z', times(23, 40), times(23, 0)),
        ...border('DK1', 'DE_AT_LU', '2018-09-29T22:00Z', times(24, 100), times(24, 0)),
        ...border('DK1', 'DE_LU', '2018-09-30T22:00Z', times(24, 300), times(24, 0)),
        ...border('DE', 'FR', '2018-09-29T22:00Z', times(48, 70), times(48, 10)),
        ...border('DE_LU', 'FR', '2018-09-30T22:00Z', times(24, 70), times(24, 20)),
      ],
    },
    { canvas: true, now: '2026-12-24T05:00Z' },
  );

  it('say whether it exports now, and to whom', async () => {
    const answer = await tools.call(getFlows, { area: 'France' });
    const { data } = answer;
    expect(data.window).toEqual({
      from: '2026-12-23T05:00:00+01:00',
      to: '2026-12-24T05:00:00+01:00',
    });
    // 700 to Germany, 50 to Belgium and 900 from Spain, in the newest hour that all three have.
    expect(data.latest).toEqual({ start: '2026-12-24T02:00:00+01:00', net_mw: -150 });
    expect(data.borders).toEqual([
      {
        code: 'DE',
        name: 'Germany',
        export_mwh: 19200,
        import_mwh: 2400,
        net_mwh: 16800,
        hours_exporting: 24,
        hours_importing: 0,
        peak_export: { value: 700, start: '2026-12-23T05:00:00+01:00' },
        newest: { start: '2026-12-24T04:00:00+01:00', net_mw: 700 },
      },
      {
        code: 'BE',
        name: 'Belgium',
        export_mwh: 1100,
        import_mwh: 0,
        net_mwh: 1100,
        hours_exporting: 22,
        hours_importing: 0,
        peak_export: { value: 50, start: '2026-12-23T05:00:00+01:00' },
        unreported_intervals: 2,
        newest: { start: '2026-12-24T02:00:00+01:00', net_mw: 50 },
      },
      {
        code: 'ES',
        name: 'Spain',
        export_mwh: 6000,
        import_mwh: 10800,
        net_mwh: -4800,
        hours_exporting: 12,
        hours_importing: 12,
        peak_export: { value: 500, start: '2026-12-23T05:00:00+01:00' },
        peak_import: { value: 900, start: '2026-12-23T17:00:00+01:00' },
        newest: { start: '2026-12-24T04:00:00+01:00', net_mw: -900 },
      },
    ]);
    // 22 hours of Germany and Belgium, and of Spain 12 exporting and 10 importing.
    expect(data.net_position).toEqual({
      net_mwh: 13500,
      mean_mw: 613.6,
      method: 'sum_of_borders',
    });
    expect(data.notes).toEqual([
      'Figures over all borders leave out 2 of 24 intervals, in which a border has no net flow. Intervals without one: BE (2).',
    ]);
    expect(data.outcome).toBe('partial');
    expect(
      data.coverage.map(({ area, intervals_present }: Record<string, unknown>) => [
        area,
        intervals_present,
      ]),
    ).toEqual([
      ['BE', 22],
      ['DE', 24],
      ['ES', 24],
    ]);
    expect(missingFromText(answer)).toEqual([]);
  });

  it('come in rows by start and then by code, positive when power leaves', async () => {
    const { data, text } = await tools.call(getFlows, { area: 'FR', limit: 3 });
    const start = '2026-12-23T05:00:00+01:00';
    expect(data.rows).toEqual([
      { counterpart: 'BE', start, net_mw: 50, export_mw: 50, import_mw: 0 },
      { counterpart: 'DE', start, net_mw: 700, export_mw: 800, import_mw: 100 },
      { counterpart: 'ES', start, net_mw: 500, export_mw: 500, import_mw: 0 },
    ]);
    expect(data.total_rows).toBe(70);
    expect(text).toContain(`| DE | ${start} | 700 | 800 | 100 |`);
    const last = await tools.call(getFlows, { area: 'FR', offset: 69 });
    expect(last.data.rows).toEqual([
      {
        counterpart: 'ES',
        start: '2026-12-24T04:00:00+01:00',
        net_mw: -900,
        export_mw: 0,
        import_mw: 900,
      },
    ]);
  });

  it('make one row per interval with "total", for the intervals that all of them reported', async () => {
    const answer = await tools.call(getFlows, { area: 'FR', counterpart: ' Total ' });
    const { data } = answer;
    expect(data.total_rows).toBe(22);
    expect(data.rows[0]).toEqual({
      counterpart: 'total',
      start: '2026-12-23T05:00:00+01:00',
      net_mw: 1250,
      export_mw: 1350,
      import_mw: 100,
    });
    expect(data.rows[21]).toMatchObject({ start: '2026-12-24T02:00:00+01:00', net_mw: -150 });
    expect(codesOf(data)).toEqual(['DE', 'BE', 'ES']);
    expect(missingFromText(answer)).toEqual([]);
  });

  it('page through every row once', async () => {
    const whole = await tools.call(getFlows, { area: 'FR', limit: 70 });
    expect(whole.data).not.toHaveProperty('next_offset');
    const first = await tools.call(getFlows, { area: 'FR', limit: 40 });
    const second = await tools.call(getFlows, {
      area: 'FR',
      ...first.data.window,
      offset: first.data.next_offset,
    });
    expect([...first.data.rows, ...second.data.rows]).toEqual(whole.data.rows);
    const past = await tools.call(getFlows, { area: 'FR', offset: 70 });
    expect(past.data).toMatchObject({
      rows: [],
      notice: 'offset 70 is past the end: there are 70 rows.',
    });
  });

  it('go to a table at published resolution', async () => {
    const answer = await tools.call(getFlows, {
      area: 'FR',
      counterpart: 'Spain',
      resolution: 'day',
      limit: 0,
      stage: true,
    });
    expect(answer.data.staged.row_count).toBe(24);
    expect(missingFromText(answer)).toEqual([]);
    const { data } = await tools.call(dataframeQuery, {
      sql: `select * exclude (start_utc) from ${answer.data.staged.table} order by start_utc desc limit 1`,
    });
    expect(data.rows).toEqual([
      {
        start_local: '2026-12-24T04:00:00+01:00',
        duration_minutes: 60,
        counterpart: 'ES',
        net_mw: -900,
        export_mw: 0,
        import_mw: 900,
      },
    ]);
  });

  it('give no net for a border filed in one direction, and say that the other is not zero', async () => {
    const answer = await tools.call(getFlows, { area: 'Croatia', limit: 2 });
    const { data } = answer;
    expect(data.borders).toEqual([
      expect.objectContaining({ code: 'HU', net_mwh: -1200, peak_import: expect.anything() }),
      { code: 'SI', name: 'Slovenia', export_mwh: 3120, unreported_intervals: 24 },
    ]);
    expect(data).toMatchObject({ latest: null, net_position: null });
    expect(data.rows[1]).toEqual({
      counterpart: 'SI',
      start: '2026-12-23T05:00:00+01:00',
      export_mw: 130,
    });
    expect(data.notes).toEqual([
      'One direction is missing for SI (exports only), so there is no net flow. The missing direction is not zero.',
      'Figures over all borders leave out 24 of 24 intervals, in which a border has no net flow. Intervals without one: SI (24).',
    ]);
    expect(missingFromText(answer)).toEqual([]);
  });

  it('are not called incomplete for hours that none of them has published yet', async () => {
    const notesOn = async (day: string) =>
      (await tools.call(getFlows, { area: 'FR', from: day, to: day, limit: 0 })).data.notes;
    expect(await notesOn('tomorrow')).toEqual([
      'Nothing is published for this window yet. When to expect it: About 3 hours after the interval ends.',
    ]);
    // Until five o'clock today, Belgium until three.
    expect(await notesOn('today')).toEqual([
      'Figures over all borders leave out 2 of 24 intervals, in which a border has no net flow. Intervals without one: BE (2).',
    ]);
    const early = { from: '2026-12-24T02:00', to: '2026-12-24T04:00', limit: 0 };
    expect((await tools.call(getFlows, { area: 'FR', ...early })).data.notes).toEqual([
      'Figures over all borders leave out 1 of 2 intervals, in which a border has no net flow. Intervals without one: BE (1).',
    ]);
    // A day on which all of them should have values and none has.
    expect(await notesOn('2026-12-10')).toEqual([
      'Figures over all borders leave out 24 of 24 intervals, in which a border has no net flow. Intervals without one: BE (24), DE (24), ES (24).',
    ]);
  });

  it('count a new link in the total from the day it opened', async () => {
    const { data } = await tools.call(getFlows, {
      area: 'PL',
      from: '2026-12-09',
      to: '2026-12-10',
      limit: 0,
    });
    // 48 hours at 100, and 23 at 40.
    expect(data.net_position).toMatchObject({ net_mwh: 5720 });
    // The hours before it opened aren't left out.
    expect(data.notes).toEqual([
      'Figures over all borders include these only from their first day with values: LT from 2026-12-10T01:00:00+01:00.',
    ]);
  });

  it.each([
    ['France', 'Germany', 'country', ['DE'], undefined],
    ['France', 'DE-LU', 'price_zone', ['DE_LU'], undefined],
    ['France', 'DE_Amprion', 'control_area', ['DE_Amprion'], undefined],
    [
      'SE4',
      'Germany',
      'price_zone',
      ['DE_LU'],
      'Germany is read as DE_LU: borders of SE4 are published by price zone.',
    ],
    [
      'Denmark',
      'NO2',
      'country',
      ['NO'],
      'NO2 is read as Norway, all of it: borders of DK are published by country. For NO2 alone pass a price zone as area.',
    ],
    [
      'Netherlands',
      'Norway',
      'price_zone',
      ['NO2'],
      'Norway is read as NO2: borders of NL are published by price zone.',
    ],
    [
      'Netherlands',
      undefined,
      'country',
      ['NO2', 'BE'],
      'Listed by zone or control area, because nothing is published by country: NO2 (Southern Norway).',
    ],
    [
      'France',
      'Portugal',
      'country',
      [],
      'No border between France and Portugal is published. France has: DE, ES, BE.',
    ],
  ])(
    'of %s with counterpart %s are listed by %s',
    async (area, counterpart, level, codes, note) => {
      const { data } = await tools.call(getFlows, { area, counterpart, limit: 0 });
      expect(data.counterpart_level).toBe(level);
      expect(codesOf(data)).toEqual(codes);
      if (note) expect(data.notes).toEqual([note]);
      else expect(data.notes).toEqual([]);
    },
  );

  it.each([
    ['Denmark', 'NO2', 'NO2 is read as Norway, all of it'],
    ['SE4', 'Germany', 'Germany is read as DE_LU'],
  ])('of %s say how %s is read also while a file is loading', async (area, counterpart, text) => {
    const call = { area, counterpart, from: '2026-11-30', to: '2026-12-23', limit: 0 };
    tools.setFile({ dataset: 'flows', period: '2026-11' }, 'loading');
    const { data } = await tools.call(getFlows, call);
    expect(data.outcome).toBe('loading');
    expect(data.notes).toEqual([expect.stringContaining(text)]);
    // Whether a border is published at all isn't known yet.
    const none = await tools.call(getFlows, { ...call, area: 'FR', counterpart: 'Portugal' });
    expect(none.data.notes).toEqual([]);
  });

  it('of a price zone leave out a neighbour that lies inside another listed one', async () => {
    const { data } = await tools.call(getFlows, { area: 'DK1', limit: 0 });
    expect(codesOf(data)).toEqual(['GB']);
    expect(data.net_position).toMatchObject({ net_mwh: 2160 });
  });

  it('refuse a counterpart that is no area, with near names', async () => {
    const { error } = await tools.call(getFlows, { area: 'FR', counterpart: 'Spian' });
    expect(error?.reason).toBe('area_not_found');
    expect(error?.message).toBe('No area matches "Spian" (closest: Spain).');
    expect(error?.hint).toContain('eurogrid_list_reference');
  });

  it('go from the old German zone to the new one on 1 October 2018, seen from a neighbour', async () => {
    const window = { from: '2018-09-30', to: '2018-10-01' };
    const answer = await tools.call(getFlows, { area: 'DK1', ...window, limit: 0 });
    expect(answer.data.coverage).toMatchObject([
      { area: 'DE_AT_LU', outcome: 'complete', intervals_expected: 24 },
      { area: 'DE_LU', outcome: 'complete', intervals_expected: 24 },
    ]);
    expect(answer.data.net_position).toMatchObject({ net_mwh: 9600 });
    expect(missingFromText(answer)).toEqual([]);
  });

  it('cover Germany by name on both days, and DE-LU by its code from the second on', async () => {
    const window = { from: '2018-09-30', to: '2018-10-01', limit: 0 };
    const country = await tools.call(getFlows, { area: 'Germany', ...window });
    expect(country.data.borders).toMatchObject([{ code: 'FR', export_mwh: 3360, import_mwh: 480 }]);
    expect(country.data.coverage).toMatchObject([{ intervals_expected: 48, outcome: 'complete' }]);

    const zone = await tools.call(getFlows, { area: 'DE-LU', ...window });
    expect(zone.data.borders).toMatchObject([
      { code: 'FR', export_mwh: 1680, import_mwh: 480 },
      { code: 'DK1', export_mwh: 0, import_mwh: 7200 },
    ]);
    expect(zone.data.coverage).toMatchObject([
      { area: 'DK1', intervals_expected: 24, outcome: 'complete' },
      { area: 'FR', intervals_expected: 24, outcome: 'complete' },
    ]);
    expect(zone.data.notes).toEqual([
      'DE_LU (Germany-Luxembourg) has data for "Physical flows across borders" only from 2018-10-01.',
      'For other dates ask for "Germany".',
    ]);
  });

  it('are none for an area without any published', async () => {
    const { data } = await tools.call(getFlows, { area: 'Cyprus' });
    expect(data).toMatchObject({
      outcome: 'not_reported',
      latest: null,
      net_position: null,
      borders: [],
      rows: [],
    });
  });
});

describe('scheduled trade', () => {
  const position = (area: string, column: 'day_ahead' | 'total', value: number): SeedSeries => ({
    area: eicOf(area),
    column,
    dataset: 'net_positions',
    minutes: 60,
    start: '2026-12-22T23:00Z',
    values: times(24, value),
  });
  const tools = useTools(
    {
      series: [
        scheduled('day_ahead', 'AT', 'DE', times(24, 300)),
        scheduled('day_ahead', 'DE', 'AT', times(24, 1000)),
        scheduled('total', 'AT', 'DE', times(24, 410)),
        scheduled('total', 'DE', 'AT', times(24, 900)),
        position('AT', 'day_ahead', -650),
        position('AT', 'total', -480),
        scheduled('total', 'GR', 'BG', times(24, 60)),
        scheduled('total', 'BG', 'GR', times(24, 15)),
        ...publishedNetPositions(),
        {
          ...scheduled('day_ahead', 'NO1', 'NO2', times(1, 1)),
          start: '2026-07-07T10:00Z',
        },
        { ...scheduled('total', 'NO1', 'NO2', times(1, 1)), start: '2026-07-07T10:00Z' },
      ],
    },
    { now: '2026-12-24T05:00Z' },
  );
  const day = { from: '2026-12-23', to: '2026-12-23' };

  it.each([
    ['scheduled_day_ahead', -700, -15600, -650],
    ['scheduled total', -490, -11520, -480],
  ])(
    'has the net position as published, not the sum of the borders (%s)',
    async (basis, net, energy, mean) => {
      const answer = await tools.call(getFlows, { area: 'Austria', basis, ...day });
      const { data } = answer;
      expect(data.rows[0]).toMatchObject({ counterpart: 'DE', net_mw: net });
      expect(data.net_position).toEqual({ net_mwh: energy, mean_mw: mean, method: 'published' });
      expect(data.coverage).toMatchObject([
        { area: 'DE', dataset: 'schedules', outcome: 'complete' },
        { area: 'AT', dataset: 'net_positions', outcome: 'complete' },
      ]);
      expect(missingFromText(answer)).toEqual([]);
    },
  );

  it('keeps the net positions of Southeastern Norway in both of their resolutions apart (T10)', async () => {
    const hour = { area: 'NO1', from: '2026-07-07T10:00Z', to: '2026-07-07T11:00Z', limit: 0 };
    const dayAhead = await tools.call(getFlows, { ...hour, basis: 'scheduled_day_ahead' });
    const total = await tools.call(getFlows, { ...hour, basis: 'scheduled_total' });
    // Published as -1,308.175 and -1,306.5.
    expect(dayAhead.data.net_position).toMatchObject({ mean_mw: -1308.2, method: 'published' });
    expect(total.data.net_position).toMatchObject({ mean_mw: -1306.5, method: 'published' });
  });

  it('adds up the borders where no net position is published, and says so', async () => {
    const { data } = await tools.call(getFlows, {
      area: 'Greece',
      basis: 'scheduled_total',
      ...day,
      limit: 0,
    });
    // The day in Athens began an hour before the schedules do.
    expect(data.net_position).toMatchObject({ net_mwh: 1035, method: 'sum_of_borders' });
    expect(data.notes).toContain(
      'No net position is published for Greece in this window, so net_position adds up the borders.',
    );
  });

  it('names a basis that works where this one has nothing', async () => {
    const { data } = await tools.call(getFlows, {
      area: 'Greece',
      basis: 'scheduled_day_ahead',
      ...day,
    });
    expect(data.outcome).toBe('not_reported');
    expect(data.notes).toContain(
      'Nothing is published for Greece with basis "scheduled_day_ahead". Call again with basis "scheduled_total" or "physical".',
    );
    const again = await tools.call(getFlows, { area: 'Greece', basis: 'scheduled_total', ...day });
    expect(again.data.borders).toMatchObject([{ code: 'BG', net_mwh: 1035 }]);
  });

  it('loads only schedules and net_positions for scheduled_total and counterpart "total"', async () => {
    const totalDa = await tools.call(getFlows, {
      area: 'Austria',
      basis: 'scheduled_day_ahead',
      counterpart: 'total',
      ...day,
      limit: 1,
    });
    expect(totalDa.data.rows).toEqual([
      {
        counterpart: 'total',
        start: '2026-12-23T00:00:00+01:00',
        net_mw: -700,
        export_mw: 300,
        import_mw: 1000,
      },
    ]);
    expect(totalDa.data.borders[0]).not.toHaveProperty('hours_export_compared');
    expect(tools.loaded).toEqual(['schedules 2026-12', 'net_positions 2026-12']);

    const schedTotal = await tools.call(getFlows, {
      area: 'Austria',
      basis: 'scheduled_total',
      ...day,
      limit: 1,
    });
    expect(schedTotal.data.rows[0]).not.toHaveProperty('offered_export_mw');
    expect(schedTotal.data.borders[0]).not.toHaveProperty('hours_export_compared');
    expect(tools.loaded.every((f) => !f.startsWith('offered_capacity'))).toBe(true);
  });
});

describe('offered day-ahead transfer capacity', () => {
  const sched = (
    from: string,
    to: string,
    start: string,
    values: Values,
    minutes = 15,
    column: 'day_ahead' | 'total' = 'day_ahead',
  ): SeedSeries => ({
    area: eicOf(from),
    column,
    dataset: 'schedules',
    minutes,
    partner: eicOf(to),
    start,
    values,
  });
  const offer = (
    from: string,
    to: string,
    start: string,
    values: Values,
    minutes = 15,
  ): SeedSeries => ({
    area: eicOf(from),
    column: 'offered',
    dataset: 'offered_capacity',
    minutes,
    partner: eicOf(to),
    start,
    values,
  });

  const START = '2026-12-01T00:00Z';
  const tools = useTools(
    {
      series: [
        // FR <-> ES (15-min): 4 scheduled intervals + 5th interval with offer only (no schedule).
        sched('FR', 'ES', START, [1800, 1800.25, 1200, 500, null]),
        sched('ES', 'FR', START, [1450.25, 1450, 0, 0, null]),
        offer('FR', 'ES', START, [1800, 1800, 1800, 0, 1800]),
        offer('ES', 'FR', START, [1450.25, 1500, 0, null, 1450]),
        // FR <-> UK: schedules on UK, offer only on GB_IFA cable (must NOT substitute or sum).
        sched('FR', 'UK', START, [900, 900, 900, 900]),
        sched('UK', 'FR', START, [0, 0, 0, 0]),
        offer('FR', 'GB_IFA', START, [1000, 1000, 1000, 1000]),
        // FR <-> ES total schedules for staging comparison
        sched('FR', 'ES', START, [1800, 1800, 1200, 500], 15, 'total'),
        sched('ES', 'FR', START, [1450, 1450, 0, 0], 15, 'total'),
        // GR <-> BG: PT15M schedules with PT60M offers (regrid expansion).
        sched('GR', 'BG', START, [1415, 1415, 1420, 1000, 1467, 1467, 1467, 1467], 15),
        sched('BG', 'GR', START, [0, 0, 0, 0, 0, 0, 0, 0], 15),
        offer('GR', 'BG', START, [1415, 1467], 60),
        // NO2 <-> DE_LU: positive export offers never hit/exceeded; zero-only import offers.
        sched('NO2', 'DE_LU', START, [500, 600, 700, 800]),
        sched('DE_LU', 'NO2', START, [0, 0, 0, 0]),
        offer('NO2', 'DE_LU', START, [1312, 1312, 1312, 1312]),
        offer('DE_LU', 'NO2', START, [0, 0, 0, 0]),
        // An offer without a matching schedule cannot be reached by a follow-up call.
        sched('DE', 'FR', START, [400, 400], 60),
        sched('FR', 'DE', START, [100, 100], 60),
        offer('DE_LU', 'FR', START, [1500, 1500], 60),
        sched('NO', 'DK', START, [200, 200], 60),
        sched('DK', 'NO', START, [50, 50], 60),
        sched('SE', 'DK', START, [300, 300], 60),
        sched('DK', 'SE', START, [100, 100], 60),
        // IT-NORTH & IT-SOUTH: internal offer on IT-NORTH->IT-CNORTH, external offer on IT->FR only.
        sched('IT-NORTH', 'IT-CNORTH', START, [2000, 2000], 60),
        sched('IT-CNORTH', 'IT-NORTH', START, [0, 0], 60),
        offer('IT-NORTH', 'IT-CNORTH', START, [4052, 4052], 60),
        sched('IT-NORTH', 'FR', START, [100, 100], 60),
        sched('FR', 'IT-NORTH', START, [1500, 1500], 60),
        offer('FR', 'IT', START, [3775, 3775], 60),
        sched('IT-SOUTH', 'GR', START, [100, 100], 60),
        sched('GR', 'IT-SOUTH', START, [200, 200], 60),
        // Pre-2014-12 and across 2014-12 boundary (schedules begin 2014-09; offers begin 2014-12).
        sched('FR', 'ES', '2014-10-01T00:00Z', [500, 500], 60),
        sched('ES', 'FR', '2014-10-01T00:00Z', [100, 100], 60),
        sched('FR', 'ES', '2014-11-30T23:00Z', [600, 700], 60),
        sched('ES', 'FR', '2014-11-30T23:00Z', [100, 100], 60),
        offer('FR', 'ES', '2014-12-01T00:00Z', [700], 60),
        // Two-month span (Nov + Dec 2026) for partial failure test.
        sched('FR', 'ES', '2026-11-30T23:00Z', [1000], 60),
        sched('ES', 'FR', '2026-11-30T23:00Z', [0], 60),
        offer('FR', 'ES', '2026-11-30T23:00Z', [1000], 60),
      ],
    },
    { canvas: true, now: '2026-12-24T05:00Z' },
  );
  const hour = { from: '2026-12-01T00:00Z', to: '2026-12-01T02:00Z' };

  it('adds offered fields, unrounded native values, rounded hourly means, and border comparison hours', async () => {
    const native = await tools.call(getFlows, {
      area: 'FR',
      counterpart: 'ES',
      basis: 'scheduled_day_ahead',
      ...hour,
      resolution: 'native',
    });
    // Interval 4 has an offer without a schedule and must not inflate total_rows.
    expect(native.data.total_rows).toBe(4);
    expect(native.data.outcome).toBe('partial');
    expect(native.data.pending_files).toEqual([]);
    expect(native.data.coverage.map(({ dataset }: { dataset: string }) => dataset)).toEqual([
      'schedules',
    ]);
    expect(native.data.source.datasets.map(({ id }: { id: string }) => id)).toEqual([
      'schedules',
      'offered_capacity',
    ]);
    expect(native.data.borders).toMatchObject([
      {
        code: 'ES',
        hours_export_compared: 0.75,
        hours_export_at_offer: 0.25,
        hours_export_above_offer: 0.25,
        hours_import_compared: 0.5,
        hours_import_at_offer: 0.25,
        hours_import_above_offer: 0,
      },
    ]);
    expect(native.data.rows).toEqual([
      {
        counterpart: 'ES',
        start: '2026-12-01T01:00:00+01:00',
        duration_minutes: 15,
        net_mw: 349.8,
        export_mw: 1800,
        import_mw: 1450.25,
        offered_export_mw: 1800,
        offered_import_mw: 1450.25,
      },
      {
        counterpart: 'ES',
        start: '2026-12-01T01:15:00+01:00',
        duration_minutes: 15,
        net_mw: 350.3,
        export_mw: 1800.25,
        import_mw: 1450,
        offered_export_mw: 1800,
        offered_import_mw: 1500,
      },
      {
        counterpart: 'ES',
        start: '2026-12-01T01:30:00+01:00',
        duration_minutes: 15,
        net_mw: 1200,
        export_mw: 1200,
        import_mw: 0,
        offered_export_mw: 1800,
        offered_import_mw: 0,
      },
      {
        counterpart: 'ES',
        start: '2026-12-01T01:45:00+01:00',
        duration_minutes: 15,
        net_mw: 500,
        export_mw: 500,
        import_mw: 0,
        offered_export_mw: 0,
      },
    ]);
    expect(missingFromText(native)).toEqual([]);

    // Coarser resolution rounds time-weighted means with roundPower:
    // export offer mean = (1800+1800+1800+0)/4 = 1350; import offer mean = (1450.25+1500+0)/3 = 983.4167 -> 983.4.
    const hourly = await tools.call(getFlows, {
      area: 'FR',
      counterpart: 'ES',
      basis: 'scheduled_day_ahead',
      ...hour,
      resolution: 'hour',
    });
    expect(hourly.data.rows).toEqual([
      {
        counterpart: 'ES',
        start: '2026-12-01T01:00:00+01:00',
        net_mw: 600,
        export_mw: 1325.1,
        import_mw: 725.1,
        offered_export_mw: 1350,
        offered_import_mw: 983.4,
      },
    ]);
    expect(missingFromText(hourly)).toEqual([]);
  });

  it('aligns PT60M offers onto PT15M schedules (GR-BG)', async () => {
    const answer = await tools.call(getFlows, {
      area: 'GR',
      counterpart: 'BG',
      basis: 'scheduled_day_ahead',
      ...hour,
      resolution: 'native',
    });
    expect(answer.data.borders).toMatchObject([
      {
        code: 'BG',
        hours_export_compared: 2,
        hours_export_at_offer: 1.5,
        hours_export_above_offer: 0.25,
      },
    ]);
    // Import has no offers, so all three hours_import_* fields are omitted.
    expect(answer.data.borders[0]).not.toHaveProperty('hours_import_compared');
    expect(
      answer.data.rows.map((r: { offered_export_mw?: number }) => r.offered_export_mw),
    ).toEqual([1415, 1415, 1415, 1415, 1467, 1467, 1467, 1467]);
    expect(missingFromText(answer)).toEqual([]);
  });

  it('shows 0 for at_offer/above_offer when positive offers are not hit and omits zero-only direction stats', async () => {
    const { data } = await tools.call(getFlows, {
      area: 'NO2',
      counterpart: 'DE_LU',
      basis: 'scheduled_day_ahead',
      from: '2026-12-01T00:00Z',
      to: '2026-12-01T01:00Z',
      resolution: 'native',
    });
    expect(data.borders[0]).toMatchObject({
      code: 'DE_LU',
      hours_export_compared: 1,
      hours_export_at_offer: 0,
      hours_export_above_offer: 0,
    });
    expect(data.borders[0]).not.toHaveProperty('hours_import_compared');
    expect(data.rows[0]).toMatchObject({ offered_export_mw: 1312, offered_import_mw: 0 });
  });

  it('matches exact EIC pairs only and skips offers without a corresponding schedule', async () => {
    // FR has ES (with offers) and DE, IT-NORTH (stand-in), UK (offer on GB_IFA only -> must not substitute, no level hint).
    const fr = await tools.call(getFlows, {
      area: 'FR',
      basis: 'scheduled_day_ahead',
      from: '2026-12-01T00:00Z',
      to: '2026-12-01T01:00Z',
      limit: 0,
    });
    const uk = fr.data.borders.find((b: { code: string }) => b.code === 'UK');
    expect(uk).not.toHaveProperty('hours_export_compared');
    expect(fr.data.notes).toContain(
      'No offered day-ahead transfer capacity is published for DE, IT-NORTH, UK in this window.',
    );
    expect(missingFromText(fr)).toEqual([]);

    for (const [area, missingCode] of [
      ['DE', 'FR'],
      ['NO', 'DK'],
      ['DK', 'NO, SE'],
      ['SE', 'DK'],
    ] as const) {
      const { data } = await tools.call(getFlows, {
        area,
        basis: 'scheduled_day_ahead',
        from: '2026-12-01T00:00Z',
        to: '2026-12-01T02:00Z',
        limit: 0,
      });
      expect(data.notes).toContain(
        `No offered day-ahead transfer capacity is published for ${missingCode} in this window.`,
      );
    }

    const itNorth = await tools.call(getFlows, {
      area: 'IT-NORTH',
      basis: 'scheduled_day_ahead',
      from: '2026-12-01T00:00Z',
      to: '2026-12-01T02:00Z',
      limit: 0,
    });
    expect(
      itNorth.data.borders.find((b: { code: string }) => b.code === 'IT-CNORTH'),
    ).toMatchObject({ hours_export_compared: 2, hours_export_at_offer: 0 });
    expect(itNorth.data.notes).toContain(
      'No offered day-ahead transfer capacity is published for FR in this window.',
    );

    const itSouth = await tools.call(getFlows, {
      area: 'IT-SOUTH',
      basis: 'scheduled_day_ahead',
      from: '2026-12-01T00:00Z',
      to: '2026-12-01T02:00Z',
      limit: 0,
    });
    expect(itSouth.data.notes).toContain(
      'No offered day-ahead transfer capacity is published for GR in this window.',
    );
  });

  it('stages offered columns only for scheduled_day_ahead by border, and never blocks stage when offered is pending', async () => {
    const da = await tools.call(getFlows, {
      area: 'FR',
      counterpart: 'ES',
      basis: 'scheduled_day_ahead',
      ...hour,
      limit: 0,
      stage: true,
    });
    const daCols = await tools.call(dataframeDescribe, { table: da.data.staged.table });
    expect(daCols.data.tables[0].columns.map((c: { name: string }) => c.name)).toEqual([
      'start_utc',
      'start_local',
      'duration_minutes',
      'counterpart',
      'net_mw',
      'export_mw',
      'import_mw',
      'offered_export_mw',
      'offered_import_mw',
    ]);
    const daRows = await tools.call(dataframeQuery, {
      sql: `select offered_export_mw, offered_import_mw from ${da.data.staged.table} order by start_utc`,
    });
    expect(daRows.data.rows).toEqual([
      { offered_export_mw: 1800, offered_import_mw: 1450.25 },
      { offered_export_mw: 1800, offered_import_mw: 1500 },
      { offered_export_mw: 1800, offered_import_mw: 0 },
      { offered_export_mw: 0, offered_import_mw: null },
    ]);

    const total = await tools.call(getFlows, {
      area: 'FR',
      counterpart: 'total',
      basis: 'scheduled_day_ahead',
      ...hour,
      limit: 0,
      stage: true,
    });
    const totalCols = await tools.call(dataframeDescribe, { table: total.data.staged.table });
    expect(totalCols.data.tables[0].columns.map((c: { name: string }) => c.name)).toEqual([
      'start_utc',
      'start_local',
      'duration_minutes',
      'counterpart',
      'net_mw',
      'export_mw',
      'import_mw',
    ]);

    const schedTotal = await tools.call(getFlows, {
      area: 'FR',
      counterpart: 'ES',
      basis: 'scheduled_total',
      ...hour,
      limit: 0,
      stage: true,
    });
    const schedTotalCols = await tools.call(dataframeDescribe, {
      table: schedTotal.data.staged.table,
    });
    expect(schedTotalCols.data.tables[0].columns.map((c: { name: string }) => c.name)).toEqual([
      'start_utc',
      'start_local',
      'duration_minutes',
      'counterpart',
      'net_mw',
      'export_mw',
      'import_mw',
    ]);

    // Pending offered_capacity does not block staging or change outcome/pending_files.
    tools.setFile({ dataset: 'offered_capacity', period: '2026-12' }, 'loading');
    const whileLoading = await tools.call(getFlows, {
      area: 'FR',
      counterpart: 'ES',
      basis: 'scheduled_day_ahead',
      from: '2026-12-01T00:00Z',
      to: '2026-12-01T01:00Z',
      limit: 1,
      stage: true,
    });
    expect(whileLoading.data.outcome).toBe('complete');
    expect(whileLoading.data.pending_files).toEqual([]);
    expect(whileLoading.data.staged.row_count).toBe(4);
    expect(whileLoading.data.rows[0]).not.toHaveProperty('offered_export_mw');
    expect(whileLoading.data.notes).toContain(
      'Offered day-ahead transfer capacity (2026-12) was still loading, so offered fields are left out for those periods. Repeat the call to include them.',
    );
    expect(missingFromText(whileLoading)).toEqual([]);
  });

  it('degrades cleanly on failed, partially failed, stale, or unsettled required files', async () => {
    const failed = serviceUnavailable('platform down', { reason: 'upstream_unavailable' });
    tools.setFile({ dataset: 'offered_capacity', period: '2026-12' }, { failed });
    const allFailed = await tools.call(getFlows, {
      area: 'FR',
      counterpart: 'ES',
      basis: 'scheduled_day_ahead',
      from: '2026-12-01T00:00Z',
      to: '2026-12-01T01:00Z',
      limit: 1,
    });
    expect(allFailed.error).toBeUndefined();
    expect(allFailed.data.outcome).toBe('complete');
    expect(allFailed.data.pending_files).toEqual([]);
    expect(allFailed.data.rows[0]).not.toHaveProperty('offered_export_mw');
    expect(allFailed.data.notes).toContain(
      'Offered day-ahead transfer capacity could not be loaded: platform down',
    );
    expect(missingFromText(allFailed)).toEqual([]);

    // Partial failure across Nov + Dec 2026: Nov ready, Dec failed.
    const partial = await tools.call(getFlows, {
      area: 'FR',
      counterpart: 'ES',
      basis: 'scheduled_day_ahead',
      from: '2026-11-30T23:00Z',
      to: '2026-12-01T01:00Z',
      resolution: 'native',
    });
    expect(partial.data.outcome).toBe('complete');
    expect(partial.data.pending_files).toEqual([]);
    expect(partial.data.rows[0]).toMatchObject({ offered_export_mw: 1000 });
    expect(partial.data.rows[1]).not.toHaveProperty('offered_export_mw');
    expect(partial.data.notes).toContain(
      'Offered day-ahead transfer capacity, 2026-12, could not be loaded: platform down',
    );
    expect(partial.data.source.datasets.map(({ id }: { id: string }) => id)).toEqual([
      'schedules',
      'offered_capacity',
    ]);

    // Stale offered_capacity surfaces stale_since and stale note.
    tools.setFile(
      { dataset: 'offered_capacity', period: '2026-12' },
      { stale: 'A newer one was still loading. Repeat the call to get it.' },
    );
    const stale = await tools.call(getFlows, {
      area: 'FR',
      counterpart: 'ES',
      basis: 'scheduled_day_ahead',
      from: '2026-12-01T00:00Z',
      to: '2026-12-01T01:00Z',
      limit: 1,
    });
    const offeredSource = stale.data.source.datasets.find(
      ({ id }: { id: string }) => id === 'offered_capacity',
    );
    expect(offeredSource).toMatchObject({ stale_since: expect.any(String) });
    expect(stale.data.notes.some((n: string) => n.includes('A newer one was still loading'))).toBe(
      true,
    );

    // One month absent (2027-01 unstored) and another pending (2026-12 loading), with no ready offered files: both notes appear.
    tools.setFile({ dataset: 'offered_capacity', period: '2026-12' }, 'loading');
    const absentAndPending = await tools.call(getFlows, {
      area: 'FR',
      counterpart: 'ES',
      basis: 'scheduled_day_ahead',
      from: '2026-12-01T00:00Z',
      to: '2027-01-01T01:00Z',
      limit: 1,
    });
    expect(absentAndPending.data.pending_files).toEqual([]);
    expect(absentAndPending.data.notes).toContain(
      'Offered day-ahead transfer capacity (2026-12) was still loading, so offered fields are left out for those periods. Repeat the call to include them.',
    );
    expect(absentAndPending.data.notes).toContain(
      'No offered day-ahead transfer capacity file is published for 2027-01.',
    );
  });

  it('skips offered_capacity completely while required schedules are still loading', async () => {
    tools.setFile({ dataset: 'schedules', period: '2026-12' }, 'loading');
    const unsettled = await tools.call(getFlows, {
      area: 'FR',
      counterpart: 'ES',
      basis: 'scheduled_day_ahead',
      from: '2026-12-01T00:00Z',
      to: '2026-12-01T01:00Z',
      limit: 1,
    });
    expect(unsettled.data.outcome).toBe('loading');
    expect(unsettled.data.pending_files).toEqual(['schedules 2026-12']);
    expect(tools.loaded.filter((f) => f.startsWith('offered_capacity'))).toEqual([]);
  });

  it('skips pre-2014-12 months without loading them and notes when offered capacity begins', async () => {
    const before = await tools.call(getFlows, {
      area: 'FR',
      counterpart: 'ES',
      basis: 'scheduled_day_ahead',
      from: '2014-10-01T00:00Z',
      to: '2014-10-01T02:00Z',
      limit: 1,
    });
    expect(tools.loaded).toEqual(['schedules 2014-10']);
    expect(before.data.notes).toEqual([
      'Offered day-ahead transfer capacity: the published data begins in 2014-12.',
    ]);
    expect(before.data.rows[0]).not.toHaveProperty('offered_export_mw');

    const across = await tools.call(getFlows, {
      area: 'FR',
      counterpart: 'ES',
      basis: 'scheduled_day_ahead',
      from: '2014-11-30T23:00Z',
      to: '2014-12-01T01:00Z',
      resolution: 'native',
    });
    expect(tools.loaded).toContain('offered_capacity 2014-12');
    expect(tools.loaded).not.toContain('offered_capacity 2014-11');
    expect(across.data.notes).toEqual([
      'Offered day-ahead transfer capacity: the published data begins in 2014-12.',
    ]);
    expect(across.data.rows[0]).not.toHaveProperty('offered_export_mw');
    expect(across.data.rows[1]).toMatchObject({ export_mw: 700, offered_export_mw: 700 });
    expect(across.data.borders[0]).toMatchObject({
      hours_export_compared: 1,
      hours_export_at_offer: 1,
      hours_export_above_offer: 0,
    });
  });
});

describe('offered-capacity counterpart and country-only level hints', () => {
  const sched = (from: string, to: string, start: string, values: Values): SeedSeries => ({
    area: eicOf(from),
    column: 'day_ahead',
    dataset: 'schedules',
    minutes: 60,
    partner: eicOf(to),
    start,
    values,
  });
  const offer = (from: string, to: string, start: string, values: Values): SeedSeries => ({
    area: eicOf(from),
    column: 'offered',
    dataset: 'offered_capacity',
    minutes: 60,
    partner: eicOf(to),
    start,
    values,
  });
  const pair = (a: string, b: string, start: string) => [
    sched(a, b, start, [200, 200]),
    sched(b, a, start, [50, 50]),
  ];

  const START = '2026-12-10T00:00Z';
  const GAP = '2026-12-10T04:00Z';
  const tools = useTools(
    {
      series: [
        // PL borders: LT & SE4 have offers; CZ, DE, SE, SK, UA do not.
        ...pair('PL', 'LT', START),
        offer('PL', 'LT', START, [500, 500]),
        ...pair('PL', 'SE', START),
        ...pair('PL', 'SE4', START),
        offer('PL', 'SE4', START, [600, 600]),
        ...pair('PL', 'CZ', START),
        ...pair('PL', 'DE', START),
        ...pair('PL', 'SK', START),
        ...pair('PL', 'UA', START),
        // NL borders: NO2 has offers; BE, DE, DK, NO, UK do not.
        ...pair('NL', 'BE', START),
        ...pair('NL', 'DE', START),
        ...pair('NL', 'DK', START),
        ...pair('NL', 'NO', START),
        ...pair('NL', 'NO2', START),
        offer('NL', 'NO2', START, [700, 700]),
        ...pair('NL', 'UK', START),
        // FI borders: EE has offers; NO4 and SE do not.
        ...pair('FI', 'EE', START),
        offer('FI', 'EE', START, [1000, 1000]),
        ...pair('FI', 'NO4', START),
        ...pair('FI', 'SE', START),
        offer('SE1', 'FI', GAP, [10]),
        offer('FI', 'SE3', START, [null]),
        // LT <-> SE / SE4
        ...pair('LT', 'SE', START),
        ...pair('LT', 'SE4', START),
        offer('LT', 'SE4', START, [700, 700]),
        // GB (BZN) <-> NO / NO2 and UK (CTY-only) <-> NO / FR
        ...pair('GB', 'NO', START),
        ...pair('GB', 'NO2', START),
        offer('GB', 'NO2', START, [1400, 1400]),
        ...pair('UK', 'NO', START),
        ...pair('UK', 'FR', START),
        // Country-only DE <-> NO and LU <-> DE
        ...pair('DE', 'NO', START),
        ...pair('LU', 'DE', START),
        // FR <-> CH (non-hinted), FR <-> IT / IT-NORTH, AT <-> IT-NORTH, GR <-> IT-SOUTH
        ...pair('FR', 'CH', START),
        ...pair('FR', 'IT', START),
        offer('FR', 'IT', START, [3000, 3000]),
        ...pair('FR', 'IT-NORTH', START),
        ...pair('AT', 'IT-NORTH', START),
        ...pair('AT', 'IT', START),
        offer('IT', 'AT', START, [0, 0]),
        ...pair('GR', 'IT', START),
        offer('GR', 'IT', START, [200, 300]),
        ...pair('GR', 'IT-SOUTH', START),
        // Internal Italian border IT-NORTH <-> IT-CNORTH: offer at START, absent at GAP.
        ...pair('IT-NORTH', 'IT-CNORTH', START),
        offer('IT-NORTH', 'IT-CNORTH', START, [4000, 4000]),
        ...pair('IT-NORTH', 'IT-CNORTH', GAP),
      ],
    },
    { now: '2026-12-24T05:00Z' },
  );
  const window = { from: '2026-12-10T00:00Z', to: '2026-12-10T02:00Z', limit: 0 };

  it('returns offered capacity with no missing note when counterpart matches published level', async () => {
    for (const [area, counterpart] of [
      ['PL', 'SE4'],
      ['NL', 'NO2'],
      ['LT', 'SE4'],
      ['GB', 'NO2'],
      ['FR', 'Italy'],
    ] as const) {
      const answer = await tools.call(getFlows, {
        area,
        counterpart,
        basis: 'scheduled_day_ahead',
        ...window,
      });
      expect(answer.data.borders[0]).toMatchObject({ hours_export_compared: 2 });
      expect(answer.data.notes).toEqual([]);
      expect(missingFromText(answer)).toEqual([]);
    }
  });

  it('leaves non-hinted borders without level hints', async () => {
    for (const [area, counterpart, code] of [
      ['FI', 'SE', 'SE'],
      ['FR', 'CH', 'CH'],
      ['NL', 'BE', 'BE'],
      ['NL', 'UK', 'UK'],
      ['UK', 'FR', 'FR'],
    ] as const) {
      const answer = await tools.call(getFlows, {
        area,
        counterpart,
        basis: 'scheduled_day_ahead',
        ...window,
      });
      expect(answer.data.notes).toEqual([
        `No offered day-ahead transfer capacity is published for ${code} in this window.`,
      ]);
      expect(missingFromText(answer)).toEqual([]);
    }
  });

  it('names the specific counterpart with a usable offer', async () => {
    for (const [area, counterpart, code] of [
      ['PL', 'Sweden', 'SE'],
      ['NL', 'Norway', 'NO'],
      ['LT', 'Sweden', 'SE'],
      ['GB', 'Norway', 'NO'],
    ] as const) {
      const answer = await tools.call(getFlows, {
        area,
        counterpart,
        basis: 'scheduled_day_ahead',
        ...window,
      });
      expect(answer.data.notes).toEqual([
        `No offered day-ahead transfer capacity is published for ${code} in this window. For ${code}, pass ${code === 'SE' ? 'SE4' : 'NO2'} as counterpart.`,
      ]);
      expect(missingFromText(answer)).toEqual([]);
    }
  });

  it('scopes omitted-counterpart price-zone hints to DE, NO, DK and SE only', async () => {
    for (const [area, missingList, hinted] of [
      ['PL', 'CZ, DE, SE, SK, UA', ' For SE, pass SE4 as counterpart.'],
      ['NL', 'BE, DE, DK, NO, UK', ' For NO, pass NO2 as counterpart.'],
      ['FI', 'NO4, SE', ''],
    ] as const) {
      const answer = await tools.call(getFlows, {
        area,
        basis: 'scheduled_day_ahead',
        ...window,
      });
      expect(answer.data.notes).toContain(
        `No offered day-ahead transfer capacity is published for ${missingList} in this window.${hinted}`,
      );
      expect(missingFromText(answer)).toEqual([]);
    }
  });

  it('advises "Italy" as counterpart for external IT-NORTH/IT-SOUTH borders and never on internal Italian borders', async () => {
    for (const [area, counterpart, code] of [
      ['FR', 'IT-NORTH', 'IT-NORTH'],
      ['AT', 'IT-NORTH', 'IT-NORTH'],
      ['GR', 'IT-SOUTH', 'IT-SOUTH'],
    ] as const) {
      const answer = await tools.call(getFlows, {
        area,
        counterpart,
        basis: 'scheduled_day_ahead',
        ...window,
      });
      expect(answer.data.notes).toEqual([
        `No offered day-ahead transfer capacity is published for ${code} in this window. For ${code}, pass "Italy" as counterpart.`,
      ]);
      expect(missingFromText(answer)).toEqual([]);
    }

    const gapWindow = { from: '2026-12-10T04:00Z', to: '2026-12-10T06:00Z', limit: 0 };
    const fromNorth = await tools.call(getFlows, {
      area: 'IT-NORTH',
      counterpart: 'IT-CNORTH',
      basis: 'scheduled_day_ahead',
      ...gapWindow,
    });
    expect(fromNorth.data.notes).toEqual([
      'No offered day-ahead transfer capacity is published for IT-CNORTH in this window.',
    ]);
    expect(missingFromText(fromNorth)).toEqual([]);

    const fromCentral = await tools.call(getFlows, {
      area: 'IT-CNORTH',
      counterpart: 'IT-NORTH',
      basis: 'scheduled_day_ahead',
      ...gapWindow,
    });
    expect(fromCentral.data.notes).toEqual([
      'No offered day-ahead transfer capacity is published for IT-NORTH in this window.',
    ]);
    expect(missingFromText(fromCentral)).toEqual([]);
  });

  it('names the alternate area and any necessary counterpart together', async () => {
    for (const [area, counterpart, missingList] of [
      ['DE', 'NO', 'NO'],
      ['UK', 'NO', 'NO'],
      ['UK', undefined, 'FR, NL, NO'],
      ['LU', 'DE', 'DE'],
    ] as const) {
      const answer = await tools.call(getFlows, {
        area,
        ...(counterpart !== undefined && { counterpart }),
        basis: 'scheduled_day_ahead',
        ...window,
      });
      const hint = area === 'UK' ? ' For NO, pass GB as area and NO2 as counterpart.' : '';
      expect(answer.data.notes).toContain(
        `No offered day-ahead transfer capacity is published for ${missingList} in this window.${hint}`,
      );
      expect(missingFromText(answer)).toEqual([]);
    }
  });
});

describe('limits', () => {
  const tools = useTools(
    {
      series: [
        ...border('FR', 'ES', '2025-01-01T00:00Z', times(4100, 5), times(4100, 1)),
        ...border('FR', 'BE', '2025-01-01T00:00Z', times(4100, 7), times(4100, 2)),
      ],
    },
    { now: '2026-12-24T05:00Z' },
  );
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('are 8,000 rows, to which a larger limit is lowered', async () => {
    vi.stubEnv('EUROGRID_CLAMP_LIMITS', 'true');
    const call = { area: 'FR', from: '2025-01-02', to: '2025-06-30' };
    const at = await tools.call(getFlows, { ...call, limit: 8000 });
    expect(at.data.rows).toHaveLength(8000);
    expect(at.data.notice ?? '').not.toContain('lowered');
    const past = await tools.call(getFlows, { ...call, limit: 8001 });
    expect(past.data.rows).toHaveLength(8000);
    expect(past.data.notice).toContain('limit 8001 was lowered to 8000');

    vi.stubEnv('EUROGRID_CLAMP_LIMITS', 'false');
    const refused = await tools.call(getFlows, { ...call, limit: 8001 });
    expect(refused.error?.message).toContain('8000');
  });

  it('are 366 days', async () => {
    const year = { area: 'FR', from: '2025-01-01', to: '2026-01-01', limit: 0 };
    const at = await tools.call(getFlows, year);
    expect(at.error).toBeUndefined();
    const past = await tools.call(getFlows, { ...year, to: '2026-01-02' });
    expect(past.error?.reason).toBe('window_too_long');
    expect(past.error?.hint).toContain('from 2025-01-01 to 2026-01-01');
  });
});

describe('gaps_limit wiring', () => {
  const patchy = [100, null, 100, null, 100, null, 100, null, ...times(16, 100)];
  const gapTools = useTools(
    {
      series: [
        ...border('FR', 'ES', '2026-12-22T23:00Z', patchy, times(24, 50)),
        ...border('FR', 'BE', '2026-12-22T23:00Z', times(24, 80), times(24, 40)),
      ],
    },
    { now: '2026-12-24T05:00Z' },
  );

  it('cuts border gaps with gaps_limit and emits gapsNotice', async () => {
    const answer = await gapTools.call(getFlows, {
      area: 'FR',
      from: '2026-12-23',
      to: '2026-12-23',
      limit: 0,
      gaps_limit: 1,
    });
    const es = answer.data.coverage.find(({ area }: { area: string }) => area === 'ES');
    const be = answer.data.coverage.find(({ area }: { area: string }) => area === 'BE');
    expect(es.gaps).toHaveLength(1);
    expect(es.gaps_total).toBe(4);
    expect(be).not.toHaveProperty('gaps_total');
    expect(answer.data.notice).toBe(
      'Coverage lists 1 of 4 gaps. For all of them, pass gaps_limit 4.',
    );
    expect(missingFromText(answer)).toEqual([]);
  });
});
