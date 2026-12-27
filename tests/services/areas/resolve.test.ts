/**
 * @fileoverview What an area name means by what is read, what happens where areas begin and end, and what a wrong name suggests.
 * @module tests/services/areas/resolve
 */

import { describe, expect, it } from 'vitest';
import {
  areaByEic,
  publishedDates,
  publishedPart,
  resolveAreas,
} from '@/services/areas/resolve.js';
import type { AreaRecord, AreaUse, DatasetId, Span } from '@/services/types.js';
import { sec } from '../series/series-of.js';

const between = (from: string, to: string): Span => ({ from: sec(from), to: sec(to) });
/** All of 2026 in UTC, when every area in use has begun and the ended ones have ended. */
const IN_2026 = between('2026-01-01T00:00Z', '2027-01-01T00:00Z');
const iso = (at: number) => new Date(at * 1000).toISOString().slice(0, 16);

function codesOf(input: string, use: AreaUse, dataset?: DatasetId, window: Span = IN_2026) {
  const { areas } = resolveAreas([input], { use, window, ...(dataset && { dataset }) });
  return areas.map(({ record }) => record.code);
}
/** The one area a name means when it is read at the level of the whole country. */
const named = (input: string) => codesOf(input, 'national')[0];
const area = (code: string): AreaRecord => {
  const { areas } = resolveAreas([code], { use: 'national' });
  return areas[0]?.record as AreaRecord;
};

describe('a country by what is read (R1)', () => {
  it.each<[string, AreaUse, DatasetId, string[]]>([
    ['Norway', 'price', 'prices', ['NO1', 'NO2', 'NO2NSL', 'NO3', 'NO4', 'NO5']],
    ['Norway', 'national', 'load', ['NO']],
    ['Norway', 'flow', 'flows', ['NO']],
    ['Norway', 'imbalance', 'imbalance_prices', ['NO1', 'NO2', 'NO3', 'NO4', 'NO5']],
    ['Norway', 'reserve', 'contracted_reserves', ['NO1', 'NO2', 'NO3', 'NO4', 'NO5']],
    [
      'Germany',
      'reserve',
      'contracted_reserves',
      ['DE_50HzT', 'DE_Amprion', 'DE_LU', 'DE_TenneT_GER', 'DE_TransnetBW'],
    ],
    ['SCA|DE(Amprion)', 'reserve', 'contracted_reserves', ['DE_Amprion']],
    ['Sweden', 'reserve', 'contracted_reserves', ['SE', 'SE1', 'SE2', 'SE3', 'SE4']],
    ['SCA|SE', 'reserve', 'contracted_reserves', ['SE']],
    ['10YSE-1--------K', 'reserve', 'contracted_reserves', ['SE']],
    ['Denmark', 'reserve', 'contracted_reserves', ['DK1', 'DK2']],
    ['Ukraine', 'reserve', 'contracted_reserves', ['UA_IPS']],
    // Zones without a notice in the bundled files can file one any day, as NO3 and the North Sea Link zone.
    ['Norway', 'outage', 'generation_outages', ['NO1', 'NO2', 'NO2NSL', 'NO3', 'NO4', 'NO5']],
    ['Germany', 'price', 'prices', ['DE_LU']],
    ['Germany', 'national', 'generation', ['DE']],
    ['Germany', 'flow', 'flows', ['DE']],
    ['Germany', 'outage', 'generation_outages', ['DE_LU']],
    ['Germany', 'unit', 'units', ['DE_LU']],
    ['Germany', 'imbalance', 'imbalance_prices', ['DE']],
    ['Denmark', 'price', 'prices', ['DK1', 'DK2']],
    ['Denmark', 'national', 'load', ['DK']],
    ['Sweden', 'price', 'prices', ['SE1', 'SE2', 'SE3', 'SE4']],
    ['Luxembourg', 'price', 'prices', ['DE_LU']],
    ['Luxembourg', 'national', 'load', ['LU']],
    ['Ireland', 'price', 'prices', ['IE_SEM']],
    ['Ireland', 'national', 'load', ['IE']],
    ['Ukraine', 'price', 'prices', ['UA_IPS']],
    ['France', 'price', 'prices', ['FR']],
    ['France', 'national', 'generation', ['FR']],
    ['France', 'outage', 'generation_outages', ['FR']],
  ])('reads %s for %s as its areas', (input, use, dataset, codes) => {
    expect(codesOf(input, use, dataset).toSorted()).toEqual(codes);
  });

  it('gives Italy its price zones of the time, without the production poles that ended', () => {
    expect(codesOf('Italy', 'price', 'prices').toSorted()).toEqual([
      'IT-CNORTH',
      'IT-CSOUTH',
      'IT-Calabria',
      'IT-NORTH',
      'IT-SACOAC',
      'IT-SACODC',
      'IT-SOUTH',
      'IT-Sardinia',
      'IT-Sicily',
    ]);
  });

  it('gives Italy the seven zones that have an imbalance price (R18)', () => {
    expect(codesOf('Italy', 'imbalance', 'imbalance_prices').toSorted()).toEqual([
      'IT-CNORTH',
      'IT-CSOUTH',
      'IT-Calabria',
      'IT-NORTH',
      'IT-SOUTH',
      'IT-Sardinia',
      'IT-Sicily',
    ]);
  });

  it.each<[string, AreaUse, DatasetId]>([
    ['NO2', 'national', 'load'],
    ['DE_LU', 'national', 'load'],
    ['DE_Amprion', 'national', 'generation'],
    ['DE_TenneT_GER', 'outage', 'generation_outages'],
    ['DE_TransnetBW', 'imbalance', 'imbalance_volumes'],
    ['SE4', 'price', 'prices'],
  ])('reads the named area %s for %s as itself', (code, use, dataset) => {
    expect(codesOf(code, use, dataset)).toEqual([code]);
  });

  it('says how a country was read, and what a shared zone also covers', () => {
    const notes = (input: string, use: AreaUse) =>
      resolveAreas([input], { use, window: IN_2026 }).notes;
    expect(notes('Germany', 'outage')).toEqual([
      '"Germany" is read as DE_LU (Germany-Luxembourg), a price zone it shares with Luxembourg.',
    ]);
    expect(notes('luxemburg', 'price')).toEqual([
      '"luxemburg" is read as DE_LU (Germany-Luxembourg), a price zone it shares with Germany.',
    ]);
    expect(notes('Ireland', 'price')).toEqual([
      '"Ireland" is read as IE_SEM (Irish Single Electricity Market), a price zone it shares with Northern Ireland.',
    ]);
    expect(notes('Amprion', 'price')).toEqual([
      '"Amprion" is read as DE_LU (Germany-Luxembourg), a price zone it shares with Luxembourg.',
    ]);
    expect(notes('Norway', 'price')).toEqual([]);
    expect(notes('DE-LU', 'price')).toEqual([]);
    expect(notes('France', 'price')).toEqual([]);
  });
});

describe('names as people type them', () => {
  it.each([
    ['germany', 'DE'],
    ['GERMANY', 'DE'],
    ['  Germany ', 'DE'],
    ['“Germany”', 'DE'],
    ['Deutschland', 'DE'],
    ['DE-LU', 'DE_LU'],
    ['de_lu', 'DE_LU'],
    ['DE–LU', 'DE_LU'],
    ['DE/LU', 'DE_LU'],
    ['Germany/Luxembourg', 'DE_LU'],
    ['Germany–Luxembourg', 'DE_LU'],
    ['no2', 'NO2'],
    ['NO-2', 'NO2'],
    ['NO 2', 'NO2'],
    ['no_2', 'NO2'],
    ['Southern Norway', 'NO2'],
    ['Sør-Norge', 'NO2'],
    ['SOR-NORGE', 'NO2'],
    ['Sjælland', 'DK2'],
    ['Malmo', 'SE4'],
    ['the Netherlands', 'NL'],
    ['The Netherlands', 'NL'],
    ['Holland', 'NL'],
    ['NLD', 'NL'],
    ['Czech Republic', 'CZ'],
    ['Czechia', 'CZ'],
    ['Türkiye', 'TR'],
    ['Turkiye', 'TR'],
    ['Turkey', 'TR'],
    ['Bosnia & Herzegovina', 'BA'],
    ['Macedonia', 'MK'],
    ['Republic of Moldova', 'MD'],
    ['Kosova', 'XK'],
    ['Österreich', 'AT'],
    ['Osterreich', 'AT'],
    ['Oesterreich', 'AT'],
    ['Ελλάδα', 'GR'],
    ['Србија', 'RS'],
    ['Ireland and Northern Ireland', 'IE_SEM'],
    ['N. Ireland', 'NIE'],
    ['Great Britain', 'GB'],
    ['UK', 'UK'],
    ['United Kingdom', 'UK'],
    ['50Hertz', 'DE_50HzT'],
    ['North Sea Link', 'NO2NSL'],
    ['10YNO-2--------T', 'NO2'],
    ['10yno-2--------t', 'NO2'],
    ['10Y1001A1001A82H', 'DE_LU'],
    ['BZN|NO2', 'NO2'],
    ['bzn | DE-LU', 'DE_LU'],
    ['CTY|DE', 'DE'],
    ['Frankreich', 'FR'],
    ['ALLEMAGNE', 'DE'],
    ['Estland', 'EE'],
    ['Niemcy', 'DE'],
    ['Paesi Bassi', 'NL'],
    ['Pays-Bas', 'NL'],
    ['Țările de Jos', 'NL'],
    ['Ουγγαρία', 'HU'],
    ['CTY|Tyskland', 'DE'],
    ['Großbritannien', 'GB'],
    ['Grande-Bretagne', 'GB'],
    ['England', 'GB'],
    ['Nordirland', 'NIE'],
    ['DK-West', 'DK1'],
    ['DK East', 'DK2'],
    ['IT-CentroSud', 'IT-CSOUTH'],
    ['Italy Centro-Nord', 'IT-CNORTH'],
  ])('finds "%s"', (input, code) => {
    expect(named(input)).toBe(code);
    expect(named(input.normalize('NFD'))).toBe(code);
  });

  it('returns each name with the area it was found by, and an area named twice once', () => {
    const { areas } = resolveAreas(['no2', 'France', 'Southern Norway', '10YFR-RTE------C'], {
      use: 'price',
      window: IN_2026,
    });
    expect(areas.map(({ input, record }) => [input, record.code])).toEqual([
      ['no2', 'NO2'],
      ['France', 'FR'],
    ]);
  });

  it('takes DK as the country, and as the control area when the type or EIC code says so', () => {
    const eic = (input: string) => resolveAreas([input], { use: 'national' }).areas[0]?.record.eic;
    expect(eic('DK')).toBe('10Y1001A1001A65H');
    expect(eic('Denmark')).toBe('10Y1001A1001A65H');
    expect(eic('CTA|DK')).toBe('10Y1001A1001A796');
    expect(eic('10Y1001A1001A796')).toBe('10Y1001A1001A796');
  });

  it.each([
    ['France (FR)', 'FR'],
    ['Germany (DE)', 'DE'],
    ['Bosnia and Herz. (BA)', 'BA'],
    ['DE_LU (Germany-Luxembourg)', 'DE_LU'],
    ['NO2 (Southern Norway)', 'NO2'],
  ])('takes the label "%s"', (input, code) => {
    const { areas } = resolveAreas([input], { use: 'national' });
    expect(areas.map(({ record }) => record.code)).toEqual([code]);
  });

  it.each(['France (DE)', 'Atlantis (Norway)', 'Norway (Atlantis)', 'Atlantis (XX)'])(
    'does not guess what "%s" means',
    (input) => {
      expect(resolveAreas([input], { use: 'national' }).unresolved).toHaveLength(1);
    },
  );

  it('does not take a label whose type the area lacks', () => {
    const { areas, unresolved } = resolveAreas(['CTY|NO2', 'BZN|NO2', 'CTA|Tyskland'], {
      use: 'price',
    });
    expect(areas.map(({ record }) => record.code)).toEqual(['NO2']);
    expect(unresolved).toMatchObject([{ input: 'CTY|NO2' }, { input: 'CTA|Tyskland' }]);
  });
});

describe('a name that matches nothing', () => {
  const closest = (input: string) => {
    const { areas, unresolved } = resolveAreas([input], { use: 'price' });
    expect(areas).toEqual([]);
    expect(unresolved).toHaveLength(1);
    return unresolved[0]?.closest;
  };

  it.each([
    ['Germny', ['Germany']],
    ['Belguim', ['Belgium']],
    ['Swedn', ['Sweden']],
    ['Nethrelands', ['Netherlands']],
    ['Portgual', ['Portugal']],
    ['Sapin', ['Spain']],
  ])('puts the intended area first for the typing error %s', (input, [first]) => {
    expect(closest(input)?.[0]).toBe(first);
  });

  it('offers the parts that match when the input is only a piece of several names', () => {
    expect(closest('Norw')).toHaveLength(3);
    expect(closest('Norw')?.every((name) => /norw/i.test(name))).toBe(true);
  });

  it('finds the area inside a longer phrase', () => {
    expect(closest('power prices in Poland')).toEqual(['Poland']);
  });

  it.each(['Atlantis', 'XX', 'Q9', '???', ''])('suggests nothing for "%s"', (input) => {
    expect(closest(input)).toEqual([]);
  });

  it('never offers one area under two of its names', () => {
    const names = closest('Italy Centre') ?? [];
    const codes = names.map((name) => named(name));
    expect(names.length).toBeGreaterThan(0);
    expect(new Set(codes).size).toBe(names.length);
  });

  it('keeps the names it knows beside the one it does not', () => {
    const { areas, unresolved } = resolveAreas(['France', 'Freedonia', 'Spain'], { use: 'price' });
    expect(areas.map(({ record }) => record.code)).toEqual(['FR', 'ES']);
    expect(unresolved.map(({ input }) => input)).toEqual(['Freedonia']);
  });
});

describe('zones that were split or joined (R3)', () => {
  const spans = (input: string, use: AreaUse, dataset: DatasetId, window: Span) =>
    resolveAreas([input], { use, dataset, window }).areas.map(({ record, span }) => [
      record.code,
      span && iso(span.from),
      span && iso(span.to),
    ]);
  const splitWeek = between('2018-09-27T22:00Z', '2018-10-04T22:00Z');

  it.each(['Germany', 'Austria', 'Luxembourg'])(
    'gives %s both zones around 1 October 2018, each for its own days',
    (country) => {
      const now = country === 'Austria' ? 'AT' : 'DE_LU';
      expect(spans(country, 'price', 'prices', splitWeek).toSorted()).toEqual(
        [
          [now, '2018-09-30T22:00', '2018-10-04T22:00'],
          ['DE_AT_LU', '2018-09-27T22:00', '2018-09-30T22:00'],
        ].toSorted(),
      );
    },
  );

  it('gives one zone on either side of the split', () => {
    const lastDay = between('2018-09-29T22:00Z', '2018-09-30T22:00Z');
    const firstDay = between('2018-09-30T22:00Z', '2018-10-01T22:00Z');
    expect(spans('Germany', 'price', 'prices', lastDay).map(([code]) => code)).toEqual([
      'DE_AT_LU',
    ]);
    expect(spans('Germany', 'price', 'prices', firstDay).map(([code]) => code)).toEqual(['DE_LU']);
  });

  it('gives German imbalance prices under the zone until 21 June 2022 and the country after', () => {
    const window = between('2022-06-19T22:00Z', '2022-06-23T22:00Z');
    expect(spans('Germany', 'imbalance', 'imbalance_prices', window).toSorted()).toEqual([
      ['DE', '2022-06-21T22:00', '2022-06-23T22:00'],
      ['DE_LU', '2022-06-19T22:00', '2022-06-21T22:00'],
    ]);
    expect(codesOf('Germany', 'imbalance', 'imbalance_prices')).toEqual(['DE']);
    const before = between('2022-06-01T22:00Z', '2022-06-02T22:00Z');
    expect(codesOf('Germany', 'imbalance', 'imbalance_prices', before)).toEqual(['DE_LU']);
  });

  it('returns a named area that never published in the window, without a span and with its dates', () => {
    const { areas, notes } = resolveAreas(['DE-LU'], {
      use: 'price',
      dataset: 'prices',
      window: between('2017-01-01T00:00Z', '2017-02-01T00:00Z'),
    });
    expect(areas).toMatchObject([{ input: 'DE-LU', record: { code: 'DE_LU' } }]);
    expect(areas[0]?.span).toBeUndefined();
    expect(notes).toEqual([
      'DE_LU (Germany-Luxembourg) has data for "Day-ahead and intraday prices" only from 2018-10-01.',
      'For other dates ask for "Germany".',
    ]);
  });

  it.each([
    ['price', 'prices', '"Day-ahead and intraday prices"'],
    ['flow', 'flows', '"Physical flows across borders"'],
  ] as const)(
    'points to the country when a zone covers a part of the window, for %s',
    (use, dataset, title) => {
      const { areas, notes } = resolveAreas(['DE-LU'], { use, dataset, window: splitWeek });
      expect(areas[0]?.span).toEqual(between('2018-09-30T22:00Z', '2018-10-04T22:00Z'));
      expect(notes).toEqual([
        `DE_LU (Germany-Luxembourg) has data for ${title} only from 2018-10-01.`,
        'For other dates ask for "Germany".',
      ]);
    },
  );

  it("ends Great Britain's prices with 2020 and says until when", () => {
    const { areas, notes } = resolveAreas(['GB'], {
      use: 'price',
      dataset: 'prices',
      window: between('2020-12-30T00:00Z', '2021-01-03T00:00Z'),
    });
    expect(areas[0]?.span).toEqual(between('2020-12-30T00:00Z', '2021-01-01T00:00Z'));
    expect(notes).toContain(
      'GB (Great Britain) has data for "Day-ahead and intraday prices" only until 2020-12-31.',
    );
  });

  it('says nothing about dates that lie outside the window', () => {
    expect(
      resolveAreas(['DE-LU', 'AT'], { use: 'price', dataset: 'prices', window: IN_2026 }).notes,
    ).toEqual([]);
  });

  it('points to the country when it publishes a dataset that the zone does not', () => {
    const { notes } = resolveAreas(['DE-LU'], {
      use: 'imbalance',
      dataset: 'imbalance_volumes',
      window: IN_2026,
    });
    expect(notes.join(' ')).not.toContain('"Germany" does.');
    const italy = resolveAreas(['IT-NORTH'], {
      use: 'imbalance',
      dataset: 'imbalance_volumes',
      window: IN_2026,
    });
    expect(italy.notes).toEqual([
      'IT-NORTH (Northern Italy) doesn\'t publish "Total imbalance volumes" now. "Italy" does.',
    ]);
  });

  it('adds the note an area has on the dataset, and only on that one', () => {
    const notes = (dataset: DatasetId) =>
      resolveAreas(['UK'], { use: 'national', dataset, window: IN_2026 }).notes.join(' ');
    expect(notes('generation')).toContain('Northern Ireland');
    expect(notes('flows')).not.toContain('Northern Ireland');
  });
});

describe('every area, when none is named', () => {
  const all = (use: AreaUse, dataset: DatasetId, window = IN_2026) =>
    resolveAreas(undefined, { use, dataset, window }).areas;

  it('lists each price zone once, without countries, closed zones and zones without prices', () => {
    const codes = all('price', 'prices').map(({ record }) => record.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes).toEqual(expect.arrayContaining(['DE_LU', 'AT', 'NO2', 'NO2NSL', 'UA_IPS']));
    for (const absent of ['DE', 'NO', 'DE_AT_LU', 'GB', 'IT-Rossano', 'BA', 'DE_Amprion']) {
      expect(codes).not.toContain(absent);
    }
  });

  it('lists countries for national figures', () => {
    const codes = all('national', 'load').map(({ record }) => record.code);
    expect(codes).toEqual(expect.arrayContaining(['DE', 'NO', 'FR', 'DK']));
    expect(codes).not.toContain('DE_LU');
    expect(codes).not.toContain('NO2');
  });

  it('lists the old zone and its successors around a split', () => {
    const window = between('2018-09-30T00:00Z', '2018-10-02T00:00Z');
    const codes = all('price', 'prices', window).map(({ record }) => record.code);
    expect(codes).toEqual(expect.arrayContaining(['DE_AT_LU', 'DE_LU', 'AT']));
  });

  it('gives no input and the span of each', () => {
    const [first] = all('price', 'prices');
    expect(first?.input).toBeNull();
    expect(first?.span).toEqual(IN_2026);
  });

  it('leaves out an ended area when there is no window', () => {
    const codes = resolveAreas(undefined, { use: 'price', dataset: 'prices' }).areas.map(
      ({ record }) => record.code,
    );
    expect(codes).toContain('DE_LU');
    expect(codes).not.toContain('GB');
    expect(codes).not.toContain('DE_AT_LU');
  });
});

describe('publishedPart', () => {
  it('uses the dates of the dataset where the area has its own', () => {
    const austria = area('AT');
    const window = between('2018-09-01T00:00Z', '2018-11-01T00:00Z');
    expect(publishedPart(austria, window, 'prices')?.from).toBe(sec('2018-09-30T22:00Z'));
    expect(publishedPart(austria, window, 'load')).toEqual(window);
    expect(publishedDates(austria, 'prices')).toEqual({ from: '2018-10-01' });
  });

  it('is undefined for a window that ends as the area begins, and not one second later', () => {
    const zone = area('DE-LU');
    const from = sec('2018-09-01T00:00Z');
    const begin = sec('2018-09-30T22:00Z');
    expect(publishedPart(zone, { from, to: begin })).toBeUndefined();
    expect(publishedPart(zone, { from, to: begin + 1 })).toEqual({ from: begin, to: begin + 1 });
  });
});

describe('areaByEic', () => {
  it('finds an area by its exact code', () => {
    expect(areaByEic('10YNO-2--------T')?.code).toBe('NO2');
    expect(areaByEic('NO2')).toBeUndefined();
  });
});
