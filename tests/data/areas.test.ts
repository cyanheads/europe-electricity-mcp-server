/**
 * @fileoverview The area table: every name leads to one area, and what areas say of each other agrees.
 * @module tests/data/areas
 */

import { describe, expect, it } from 'vitest';
import { AREAS } from '@/data/areas.generated.js';
import { DATASETS } from '@/data/datasets.js';
import { nameKey } from '@/services/areas/normalize.js';
import { resolveAreas } from '@/services/areas/resolve.js';
import { toLocal } from '@/services/time/zones.js';
import type { AreaRecord } from '@/services/types.js';
import { CURATED_AREAS, OPENED_BORDERS } from '../../scripts/areas.curated.js';

const byEic = new Map(AREAS.map((area) => [area.eic, area]));
const codeOf = (eic: string) => byEic.get(eic)?.code ?? `unknown ${eic}`;
const label = ({ code, eic }: AreaRecord) => `${code} ${eic}`;
/** The country of Denmark and its control area share a map code, which means the country. */
const DANISH_CONTROL_AREA = '10Y1001A1001A796';

/** Check character of an energy identification code, from the first 15. */
function checkCharacter(eic: string): string {
  const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-';
  const sum = [...eic.slice(0, 15)].reduce(
    (total, char, i) => total + alphabet.indexOf(char) * (16 - i),
    0,
  );
  return alphabet[36 - ((sum - 1) % 37)] as string;
}

/** The fields of the hand-written table that the generated one takes over as they are. */
const own = (area: Partial<AreaRecord>) => ({
  aliases: area.aliases?.toSorted(),
  code: area.code,
  country: area.country,
  from: area.from,
  marketZone: area.marketZone ?? 'Europe/Brussels',
  name: area.name,
  note: area.note,
  published: area.published,
  timeZone: area.timeZone,
  to: area.to,
});

describe('the generated table', () => {
  it('holds what the hand-written one says', () => {
    expect(AREAS.map(({ eic }) => eic).toSorted()).toEqual(
      CURATED_AREAS.map(({ eic }) => eic).toSorted(),
    );
    for (const { neighbours: _n, parent: _p, zones: _z, ...area } of CURATED_AREAS) {
      expect(own(byEic.get(area.eic) as AreaRecord)).toEqual(own(area as Partial<AreaRecord>));
    }
  });

  it('dates each border that opened later on both sides', () => {
    const zoneOf = (code: string) =>
      AREAS.find((area) => area.code === code && area.types.includes('BZN')) as AreaRecord;
    for (const { from, zones } of OPENED_BORDERS) {
      const [a, b] = [zoneOf(zones[0]), zoneOf(zones[1])];
      expect([a.neighbourSince?.[b.eic], b.neighbourSince?.[a.eic]]).toEqual([from, from]);
    }
  });
});

describe('area codes and names', () => {
  it('uses a unique join key even when the platform shares a map code', () => {
    expect(new Set(AREAS.map(({ code }) => code)).size).toBe(AREAS.length);
    const national = resolveAreas(['CTY|DK', 'CTA|DK', 'DK_CTA'], { use: 'national' });
    expect(national.unresolved).toEqual([]);
    expect(national.areas.map(({ record }) => [record.code, record.eic])).toEqual([
      ['DK', '10Y1001A1001A65H'],
      ['DK_CTA', DANISH_CONTROL_AREA],
    ]);
    const prices = resolveAreas(['DK_CTA'], { use: 'price' });
    expect(prices.areas.map(({ record }) => record.code)).toEqual(['DK1', 'DK2']);
  });

  it('has valid EIC codes, each once', () => {
    expect(AREAS.filter(({ eic }) => eic.length !== 16 || eic[15] !== checkCharacter(eic))).toEqual(
      [],
    );
    expect(byEic.size).toBe(AREAS.length);
  });

  it('leads from every code, name, alias and EIC code to its own area', () => {
    const astray = AREAS.flatMap((area) =>
      [area.code, area.name, area.eic, ...area.aliases].flatMap((text) => {
        const found = resolveAreas([text], { use: 'national' }).areas.map(
          ({ record }) => record.eic,
        );
        return found.length === 1 && found[0] === area.eic ? [] : [`${text} of ${area.eic}`];
      }),
    );
    expect(astray).toEqual([`DK of ${DANISH_CONTROL_AREA}`]);
  });

  it('gives no two areas the same name, except the map code DK', () => {
    const owners = new Map<string, Set<string>>();
    for (const area of AREAS) {
      for (const text of [area.code, area.name, area.eic, ...area.aliases]) {
        const key = nameKey(text);
        owners.set(key, (owners.get(key) ?? new Set()).add(area.eic));
      }
    }
    expect([...owners].filter(([, eics]) => eics.size > 1).map(([key]) => key)).toEqual(['dk']);
  });

  it('is sorted by code', () => {
    const codes = AREAS.map(({ code }) => code);
    expect(codes).toEqual(codes.toSorted());
  });
});

describe('area clocks', () => {
  it('names time zones the runtime knows', () => {
    const zones = new Set(AREAS.flatMap(({ marketZone, timeZone }) => [marketZone, timeZone]));
    for (const zone of zones) expect(() => toLocal(1_783_375_200, zone)).not.toThrow();
  });

  it('has its own market day only in Cyprus, Great Britain, Moldova and Ukraine (R4)', () => {
    const own = AREAS.filter(({ marketZone }) => marketZone !== 'Europe/Brussels');
    expect(own.map(({ code, marketZone }) => [code, marketZone])).toEqual([
      ['CY', 'Asia/Nicosia'],
      ['GB', 'Europe/London'],
      ['MD', 'Europe/Chisinau'],
      ['UA', 'Europe/Kyiv'],
      ['UA_BEI', 'Europe/Kyiv'],
      ['UA_DobTPP', 'Europe/Kyiv'],
      ['UA_IPS', 'Europe/Kyiv'],
      ['UK', 'Europe/London'],
    ]);
  });
});

describe('what areas say of each other', () => {
  it('lists neighbours that are price zones, both ways, and never the zone itself', () => {
    const wrong = AREAS.flatMap((area) =>
      area.neighbours.flatMap((eic) => {
        const other = byEic.get(eic);
        const isMutual = other?.neighbours.includes(area.eic);
        const isZone = other?.types.includes('BZN') && area.types.includes('BZN');
        return isMutual && isZone && eic !== area.eic ? [] : [`${area.code} and ${codeOf(eic)}`];
      }),
    );
    expect(wrong).toEqual([]);
  });

  it.each([
    ['DE_LU', ['AT', 'BE', 'CH', 'CZ', 'DK1', 'DK2', 'FR', 'NL', 'NO2', 'PL', 'SE4']],
    ['NO2', ['DE_LU', 'DK1', 'GB', 'NL', 'NO1', 'NO5']],
    ['PT', ['ES']],
    ['HU', ['AT', 'DE_AT_LU', 'HR', 'RO', 'RS', 'SI', 'SK', 'UA_IPS']],
    ['CY', []],
  ])('knows the borders of %s', (code, neighbours) => {
    const area = AREAS.find((each) => each.code === code);
    expect(area?.neighbours.map(codeOf)).toEqual(neighbours);
  });

  it('dates a border that opened late the same way on both sides', () => {
    for (const area of AREAS) {
      for (const [eic, since] of Object.entries(area.neighbourSince ?? {})) {
        expect(area.neighbours, `${area.code} and ${codeOf(eic)}`).toContain(eic);
        expect(byEic.get(eic)?.neighbourSince?.[area.eic]).toBe(since);
        expect(new Date(since).toISOString().slice(0, 10)).toBe(since);
      }
    }
  });

  it('refers to parents and price zones that exist', () => {
    for (const area of AREAS) {
      if (area.parent) expect(byEic.has(area.parent), label(area)).toBe(true);
      expect(area.parent, label(area)).not.toBe(area.eic);
      for (const zone of area.zones ?? []) {
        expect(byEic.get(zone)?.types, `${codeOf(zone)} in ${label(area)}`).toContain('BZN');
      }
    }
  });

  it('puts every zone of a country that publishes prices among the zones of that country', () => {
    const lost = AREAS.filter(({ parent, reports }) => parent && reports.includes('prices')).filter(
      ({ eic, parent }) => {
        const country = byEic.get(parent as string);
        return country?.types.includes('CTY') && !country.zones?.includes(eic);
      },
    );
    expect(lost.map(label)).toEqual([]);
  });

  it('ends the German-Austrian zone on the day its successors begin (R3)', () => {
    const old = AREAS.find(({ code }) => code === 'DE_AT_LU');
    const now = AREAS.find(({ code }) => code === 'DE_LU');
    const austria = AREAS.find(({ code }) => code === 'AT');
    expect([old?.to, now?.from, austria?.published?.prices?.from]).toEqual([
      '2018-10-01',
      '2018-10-01',
      '2018-10-01',
    ]);
  });
});

describe('what areas publish', () => {
  it('names known datasets once each, and dates in order', () => {
    for (const area of AREAS) {
      expect(new Set(area.reports).size, label(area)).toBe(area.reports.length);
      expect(Object.keys(DATASETS), label(area)).toEqual(expect.arrayContaining([...area.reports]));
      const ranges = [area, ...Object.values(area.published ?? {})];
      for (const { from, to } of ranges) {
        for (const date of [from, to]) {
          if (date) expect(new Date(date).toISOString().slice(0, 10)).toBe(date);
        }
        if (from && to) expect(from < to, label(area)).toBe(true);
      }
    }
  });

  it('has dates of their own only for datasets the area publishes', () => {
    const stray = AREAS.flatMap(({ code, published = {}, reports }) =>
      Object.keys(published)
        .filter((id) => !reports.some((own) => own === id))
        .map((id) => [code, id]),
    );
    expect(stray).toEqual([]);
  });
});
