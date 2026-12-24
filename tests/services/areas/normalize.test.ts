/**
 * @fileoverview How names are compared: case, accents, punctuation and spaces.
 * @module tests/services/areas/normalize
 */

import { describe, expect, it } from 'vitest';
import { nameKey, normalizeName } from '@/services/areas/normalize.js';

describe('normalizeName', () => {
  it.each([
    ['GROHNDE-WUERGASSEN 2', 'grohnde wuergassen 2'],
    ['TTG/380/GROHNDE_WUERGASSEN/2', 'ttg 380 grohnde wuergassen 2'],
    ['  St.  Alban\t1 ', 'st alban 1'],
    ['Côte d’Or', 'cote d or'],
    ["Côte d'Or", 'cote d or'],
    ['“Moorburg”', 'moorburg'],
    ['Emsland – Nord', 'emsland nord'],
    ['Emsland—Nord', 'emsland nord'],
    ['Bosnia & Herzegovina', 'bosnia herzegovina'],
    ['Vest\u00a0Norge', 'vest norge'],
    ['', ''],
    [' - ', ''],
  ])('reads "%s" as "%s"', (name, normal) => {
    expect(normalizeName(name)).toBe(normal);
  });

  it.each([
    ['Österreich', 'osterreich'],
    ['Sør-Norge', 'sor norge'],
    ['Sjælland', 'sjaelland'],
    ['Straße', 'strasse'],
    ['Łódź', 'lodz'],
    ['Đerdap', 'derdap'],
    ['Þjórsá', 'thjorsa'],
    ['Kıbrıs', 'kibris'],
    ['Azərbaycan', 'azerbaycan'],
    ['Œuvre', 'oeuvre'],
    ['İzmir', 'izmir'],
    ['ﬁn', 'fin'],
  ])('writes %s in plain letters, composed or not', (name, plain) => {
    expect(normalizeName(name.normalize('NFC'))).toBe(plain);
    expect(normalizeName(name.normalize('NFD'))).toBe(plain);
    expect(normalizeName(name.toUpperCase())).toBe(plain);
  });

  it('keeps letters of other scripts', () => {
    expect(normalizeName('Ελλάδα')).toBe('ελλαδα');
    expect(normalizeName('СРБИЈА')).toBe('србија');
  });
});

describe('nameKey', () => {
  it.each(['DE-LU', 'de lu', 'DELU', 'De_Lu', 'DE/LU', 'DE–LU'])('gives %s one key', (name) => {
    expect(nameKey(name)).toBe('delu');
  });

  it('keeps names with other letters or numbers apart', () => {
    expect(new Set(['NO1', 'NO2', 'NO 21', 'NO', 'SE1'].map(nameKey)).size).toBe(5);
  });
});
