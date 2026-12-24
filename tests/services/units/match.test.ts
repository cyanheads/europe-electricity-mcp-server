/**
 * @fileoverview Finding units by plant and unit names, as people type them (R19).
 * @module tests/services/units/match
 */

import { describe, expect, it } from 'vitest';
import type { UnitRecord } from '@/services/types.js';
import { nameFilter } from '@/services/units/match.js';
import { createUnitIndex } from '@/services/units/registry.js';
import { eicOf } from '../../fixtures/published/read-published.js';
import { unitOf } from '../outages/notice-of.js';

/** A unit by name, plant and zone. Its code is its name with a U, and the plant's code the plant's with a P. */
const unit = (unitName: string, plantName: string, own: Partial<UnitRecord> = {}) =>
  unitOf({
    area: eicOf('DE_LU'),
    plantCode: `P ${plantName}`.toUpperCase(),
    plantName,
    unitCode: `U ${unitName}`.toUpperCase(),
    unitName,
    ...own,
  });
function find(records: UnitRecord[], input: string) {
  const found = createUnitIndex(records).match(input);
  return found.kind === 'none'
    ? 'none'
    : [found.kind, ...found.units.map(({ unitName }) => unitName)];
}

const REGISTRY = [
  unit('Moorburg 10', 'Moorburg'),
  unit('Moorburg 2', 'Moorburg'),
  unit('Moorburg 1', 'Moorburg'),
  unit('Block A', 'Kühtai'),
  unit('Maschine 1', 'Silz'),
  unit('Maschine 1', 'Imst', { unitCode: 'U IMST 1' }),
  unit('GROHNDE', 'Grohnde-Süd'),
];

describe('match', () => {
  it('gives all units of a plant, numbers in order', () => {
    expect(find(REGISTRY, 'Moorburg')).toEqual([
      'units',
      'Moorburg 1',
      'Moorburg 2',
      'Moorburg 10',
    ]);
  });

  it('takes a number for the whole number', () => {
    expect(find(REGISTRY, 'Moorburg 1')).toEqual(['units', 'Moorburg 1']);
    expect(find(REGISTRY, 'Moorburg 3')).toBe('none');
  });

  it.each([
    'Kühtai',
    'Ku\u0308htai',
    'KUHTAI',
    'kühtai',
    '“Kühtai”',
    'küht',
    'P KÜHTAI',
    'Kühtai block a',
    'Block A – Kühtai',
  ])('finds the unit of a plant by "%s"', (input) => {
    expect(find(REGISTRY, input)).toEqual(['units', 'Block A']);
  });

  it('gives the candidates of a unit name that two plants share', () => {
    expect(find(REGISTRY, 'Maschine 1')).toEqual(['ambiguous', 'Maschine 1', 'Maschine 1']);
    expect(find(REGISTRY, 'Maschine 1 Silz')).toEqual(['units', 'Maschine 1']);
  });

  it("puts a unit's whole name before a plant's, and a plant's before words of names", () => {
    const records = [
      unit('Alpha', 'Beta'),
      unit('Gamma 1', 'Alpha'),
      unit('Delta 1', 'Gamma'),
      unit('Gamma 1', 'Gamma Nord', { unitCode: 'U NORD' }),
    ];
    expect(find(records, 'alpha')).toEqual(['units', 'Alpha']);
    expect(find(records, 'gamma')).toEqual(['units', 'Delta 1']);
  });

  it('counts plants numbered one by one as one', () => {
    const records = ['1', 'II', 'C', 'Block 4'].map((n) => unit(`Irsching ${n}`, `Irsching ${n}`));
    expect(find(records, 'irsching')).toHaveLength(5);
    expect(find(records, 'irsching')[0]).toBe('units');
    expect(find([...records, unit('Irsching Süd 1', 'Irsching Süd')], 'irsching')[0]).toBe(
      'ambiguous',
    );
  });

  it('keeps plants of one name in two countries apart', () => {
    const records = [
      unit('Avon 1', 'Avon'),
      unit('Avon 2', 'Avon', { area: eicOf('FR'), plantCode: 'P AVON FR' }),
    ];
    expect(find(records, 'avon')).toEqual(['ambiguous', 'Avon 1', 'Avon 2']);
  });

  it.each<[string, Partial<UnitRecord>]>([
    ['registered without units', { plantCode: 'SAME', unitCode: 'SAME' }],
    ['cancelled', { status: 'CANCELLED' }],
  ])('lets a plant that is %s give way to one with units', (_, own) => {
    const idle = unit('Herne Alt', 'Herne Alt', own);
    expect(find([idle, unit('Herne 4', 'Herne Neu')], 'herne')).toEqual(['units', 'Herne 4']);
    expect(find([idle], 'herne')).toEqual(['units', 'Herne Alt']);
  });

  it('goes past a plant without units to the units of its name, and takes it when there are none', () => {
    const hydro = unit('Fessenheim', 'FESSENHEIM', { plantCode: 'HYDRO', unitCode: 'HYDRO' });
    const reactors = [1, 2].map((n) => unit(`FESSENHEIM ${n}`, `FESSENHEIM ${n}`));
    const other = unit('Kembs', 'KEMBS', { plantCode: 'KEMBS', unitCode: 'KEMBS' });
    const records = [hydro, ...reactors, other];
    expect(find(records, 'fessenheim')).toEqual([
      'units',
      'Fessenheim',
      'FESSENHEIM 1',
      'FESSENHEIM 2',
    ]);
    expect(find(records, 'Fessenheim 2')).toEqual(['units', 'FESSENHEIM 2']);
    // Its code can mean nothing else.
    expect(find(records, 'hydro')).toEqual(['units', 'Fessenheim']);
    expect(find(records, 'Kembs')).toEqual(['units', 'Kembs']);

    const heat = unit('EC Żerań', 'EC Żerań', { plantCode: 'Z', unitCode: 'Z' });
    const gas = unit('EC Żerań BGP', 'EC Żerań 2');
    expect(find([heat, gas], 'EC Zeran')).toEqual(['units', 'EC Żerań', 'EC Żerań BGP']);
    // Of plants without units, the one with exactly that name.
    const second = unit('EC Żerań Nowa', 'EC Żerań Nowa', { plantCode: 'EC2', unitCode: 'EC2' });
    expect(find([heat, second], 'EC Zeran')).toEqual(['units', 'EC Żerań']);
    // Units of several other plants don't say which one was meant, and the whole name does.
    const west = unit('EC Żerań West 1', 'EC Żerań West');
    expect(find([heat, gas, west], 'EC Zeran')).toEqual(['units', 'EC Żerań']);
  });

  it('finds the units of a plant that was once registered without units, by its name and by its code', () => {
    const plant = { plantCode: 'P', plantName: 'Arcos 3' };
    const records = [
      unit('Arcos 3', 'Arcos 3', { ...plant, unitCode: 'P', validFrom: 1000, validTo: 2000 }),
      unit('ARC3TG1', 'Arcos 3', plant),
      unit('ARC3TG2', 'Arcos 3', plant),
    ];
    for (const input of ['Arcos 3', 'arcos', 'P']) {
      expect(find(records, input)).toEqual(['units', 'ARC3TG1', 'ARC3TG2']);
    }
  });

  it.each([
    ['Voelklingen', 'Völklingen'],
    ['Völklingen', 'Voelklingen'],
    ['Voelklingen', 'Vo\u0308lklingen'],
    ['Jänschwalde', 'Jaenschwalde'],
    ['Roedsand', 'Rødsand'],
    ['Aabenraa', 'Åbenrå'],
    ['ST ALBAN', 'Saint-Alban'],
    ['Saint-Ouen', 'St. Ouen'],
    ['Sankt Andrä', 'St Andrae'],
  ])('finds a plant filed as "%s" by "%s"', (filed, input) => {
    const records = [unit(`${filed} 1`, filed), unit('Dolna Odra 1', 'Dolna Odra')];
    expect(find(records, input)).toEqual(['units', `${filed} 1`]);
    expect(find(records, `${input} 1`)).toEqual(['units', `${filed} 1`]);
  });

  it('does not take the letters oe, ue or ae for one letter where no name spells them so', () => {
    const records = [unit('DOEL 1', 'DOEL'), unit('Dolna Odra 1', 'Dolna Odra')];
    expect(find(records, 'Doel')).toEqual(['units', 'DOEL 1']);
  });

  it('finds a plant filed under an abbreviation by its place, after every name', () => {
    const temelin = [1, 2].map((n) =>
      unit(`ETEM_G${n}____`, 'ETEM_______', { location: 'Temelín' }),
    );
    expect(find(temelin, 'Temelin')).toEqual(['units', 'ETEM_G1____', 'ETEM_G2____']);
    expect(find([...temelin, unit('Temelín Süd 1', 'Temelín Süd')], 'Temelin')).toEqual([
      'units',
      'Temelín Süd 1',
    ]);
    const pocerady = ['EPC1', 'EPC2'].map((name) => unit(name, name, { location: 'Počerady' }));
    expect(find(pocerady, 'Počerady')).toEqual(['ambiguous', 'EPC1', 'EPC2']);
  });

  it.each([
    ['Flamanville unit 3', 'FLAMANVILLE 3'],
    ['Flamanville 3', 'FLAMANVILLE 3'],
    ['Flamanville Reactor 1', 'FLAMANVILLE 1'],
    ['block F Neurath', 'Neurath F'],
    ['Neurath blok F', 'Neurath F'],
    ['Neurath Block G', 'Neurath Block G'],
    ['Aghada unit 1', 'Aghada Unit 1'],
    ['Aghada 1', 'Aghada Unit 1'],
  ])('finds the unit "%s" however the registry numbers it', (input, unitName) => {
    const records = [
      ...[1, 2, 3].map((n) => unit(`FLAMANVILLE ${n}`, `FLAMANVILLE ${n}`)),
      unit('Neurath A', 'Neurath'),
      unit('Neurath F', 'Neurath'),
      unit('Neurath Block G', 'Neurath'),
      unit('Aghada Unit 1', 'Aghada Prod'),
      unit('Aghada Unit 2', 'Aghada Prod'),
    ];
    expect(find(records, input)).toEqual(['units', unitName]);
  });

  it.each([
    ['Almaraz I', 'ALMARAZ 1'],
    ['Almaraz unit II', 'ALMARAZ 2'],
    ['Dimitrios 5', 'AGIOS DIMITRIOS V'],
    ['Riffgrund 2', 'Riffgrund II'],
    // Its plant is filed as `CASTEJO2 I`, and the other one is the unit with that number.
    ['Castejon I', 'CASTEJON 1'],
    // A letter of another plant's unit, where a plant has the number.
    ['Borssele I', 'Borssele 1'],
    // As written, where that finds something.
    ['Coo I', 'COO 4 T'],
    ['Coo 1', 'COO 1 T'],
  ])('reads "%s" in Roman numerals and in figures', (input, unitName) => {
    const records = [
      ...[1, 2].map((n) => unit(`ALMARAZ ${n}`, `ALMARAZ ${n}`)),
      ...['IV', 'V'].map((n) => unit(`AGIOS DIMITRIOS ${n}`, 'AGIOS DIMITRIOS')),
      ...['I', 'II', 'III'].map((n) => unit(`Riffgrund ${n}`, `Riffgrund ${n}`)),
      unit('CASTEJON 1', 'CASTEJO1 H'),
      unit('CASTEJON 2', 'CASTEJO2 I'),
      unit('Borssele 1', 'Borssele 1', { plantCode: 'B1', unitCode: 'B1' }),
      unit('Blauwwind String I', 'Borssele Windfarm III and IV'),
      unit('COO 4 T', 'COO I T'),
      unit('COO 1 T', 'COO T'),
    ];
    expect(find(records, input)).toEqual(['units', unitName]);
  });

  it('does not take "unit", "block" or "reactor" for a plant, nor a number after one for any plant', () => {
    const records = [unit('Nord 3', 'Nord'), unit('Block 3', 'Kaskade')];
    expect(find(records, 'unit 3')).toBe('none');
    expect(find(records, 'reactor')).toBe('none');
    expect(find(records, 'block 3')).toEqual(['units', 'Block 3']);
    expect(find(records, 'Nord unit 4')).toBe('none');
  });

  it('counts plants numbered one by one as one, with and without a word for the unit', () => {
    const records = [
      unit('Wola blok 7', 'Wola blok 7'),
      unit('Wola 8', 'Wola 8'),
      unit('Forsmark 1', 'Forsmark 1'),
      unit('Forsmark Reactor 2', 'Forsmark Reactor 2'),
    ];
    expect(find(records, 'Wola')).toEqual(['units', 'Wola 8', 'Wola blok 7']);
    expect(find(records, 'Forsmark')).toEqual(['units', 'Forsmark 1', 'Forsmark Reactor 2']);
  });

  it('gives a renamed unit under both names, with its newest record', () => {
    const records = [
      unit('Scholven B', 'Scholven', { unitCode: 'X', validTo: 1000 }),
      unit('Buer B', 'Buer', { unitCode: 'X', validFrom: 1000 }),
    ];
    expect(find(records, 'Scholven')).toEqual(['units', 'Buer B']);
    expect(find(records, 'Buer')).toEqual(['units', 'Buer B']);
  });

  it.each(['', '  ', '–', '???', 'Atlantis', 'oorburg'])('finds nothing for "%s"', (input) => {
    expect(find([...REGISTRY, unitOf({ unitCode: 'U NAMELESS' })], input)).toBe('none');
  });

  it('takes a code in any case and with spaces around it, for all it stands for', () => {
    const records = [
      unit('Alpha 1', 'Alpha', { plantCode: '17W-P', unitCode: '17W-1' }),
      unit('Beta 1', 'Beta', { plantCode: '17W-P', unitCode: '17W-2' }),
    ];
    expect(find(records, ' 17w-2 ')).toEqual(['units', 'Beta 1']);
    // One plant by its code, whatever its units say it is called.
    expect(find(records, ' 17w-p ')).toEqual(['units', 'Alpha 1', 'Beta 1']);
  });

  it('counts a closed plant as one that can be meant', () => {
    const closed = unit('Herne Alt', 'Herne Alt', { status: 'DECOMMISSIONED' });
    expect(find([closed, unit('Herne 4', 'Herne Neu')], 'herne')[0]).toBe('ambiguous');
  });
});

describe('closest', () => {
  const index = createUnitIndex([
    ...REGISTRY,
    unit('BRNDSSUDCE_1', 'IM_S16BSCRUP_BRNDSSUDCE_1'),
    unit('TRRVLDLIGA_5', 'IM_S12TRRVUP_TRRVLDLIGA_5'),
    unit('TRRVLDLIGA_6', 'IM_S12TRRVUP_TRRVLDLIGA_6'),
    unit('CSSNO_1', 'IM_CSSNO_1'),
  ]);

  it.each([
    ['Moorburg West', ['Moorburg']],
    ['Silz Nord', ['Silz']],
    // Four consonants tell enough, three don't.
    ['Cassano', ['IM_CSSNO_1']],
    ['Torre', []],
    ['Kraftwerk Silz Maschine 9', ['Silz', 'Imst']],
    ['Brindisi', ['IM_S16BSCRUP_BRNDSSUDCE_1']],
    ['Torrevaldaliga Nord', ['IM_S12TRRVUP_TRRVLDLIGA_5', 'IM_S12TRRVUP_TRRVLDLIGA_6']],
    ['Atlantis', []],
    ['Aue', []],
    ['', []],
  ])('for "%s" offers %j', (input, names) => {
    expect(index.closest(input)).toEqual(names);
  });

  it('offers no plant that only shares the word for a unit', () => {
    const records = [unit('Aghada Unit 1', 'Aghada'), unit('Block 07 Linz', 'Linz')];
    const { closest } = createUnitIndex(records);
    expect(closest('Atlantis unit 1')).toEqual([]);
    expect(closest('Atlantis Block 07')).toEqual([]);
    expect(closest('Aghada West unit 9')).toEqual(['Aghada']);
  });

  it('offers at most three', () => {
    const many = [1, 2, 3, 4].map((n) => unit(`Block ${n}`, `Nordwerk ${'ABCD'[n - 1]}x`));
    expect(createUnitIndex(many).closest('Nordwerk Zz')).toHaveLength(3);
  });

  it('looks through no more of the registry for a name of many words', () => {
    let reads = 0;
    const counted = REGISTRY.map((record) => ({
      ...record,
      get unitCode() {
        reads++;
        return record.unitCode;
      },
    }));
    const { closest } = createUnitIndex(counted);
    const readsOf = (name: string) => {
      reads = 0;
      expect(closest(name)).toEqual([]);
      return reads;
    };
    readsOf('Atlantis');
    const ofOne = readsOf('Atlantis');
    expect(readsOf('Atlantis Lemuria Avalon Thule Camelot Ophir Eldorado Agartha')).toBe(ofOne);
  });
});

describe('nameFilter', () => {
  it.each([
    ['Völklingen', 'KW Voelklingen', true],
    ['Saint Alban', 'ST ALBAN 2', true],
    ['nord link', 'Nordlink (Tonstad-Wilster)', true],
    ['NordLink', 'Nordlink (Tonstad-Wilster)', true],
    ['wilster tonstad', 'Nordlink (Tonstad-Wilster)', true],
    ['grohnde–würgassen 2', 'TTG/380/GROHNDE-WURGASSEN/2', true],
    ['grohnde wuergassen', 'TTG/380/GROHNDE-WUERGASSEN/2', true],
    ['link', 'Nordlink (Tonstad-Wilster)', false],
    ['1', 'Unit 12', false],
    ['unit 1', 'Unit 12', false],
    ['unit1', 'Unit 1 Nord', true],
    ['unit1', 'Unit 12', false],
    ['unit1', 'Unit 1 2', false],
    ['unit 12', 'Unit 12', true],
    ['unit 1', 'Unit 1B', true],
    ['Jänschwalde Block B', 'KW Jänschwalde Block B', true],
    ['Jänschwalde Block B', 'KW Jänschwalde Block A', false],
    ['Moorburg B', 'Moorburg B2', true],
    ['Bełchatów I', 'Bełchatów II', false],
    ['Bełchatów II', 'Bełchatów III', false],
    ['Bełchatów II', 'Bełchatów II B', true],
    ['Bełchatów XI', 'Bełchatów XII', false],
    ['Doel unit 4', 'DOEL 4', true],
    ['Doel unit 4', 'DOEL 3', false],
    ['unit 4', 'DOEL 4', false],
    ['suedlink', 'Trasse Sued Link', true],
    ['sued link', 'Trasse Suedlink', true],
    ['', 'Unit 12', false],
  ])('looks for "%s" in "%s": %s', (input, name, found) => {
    const isNamed = nameFilter(input);
    expect(isNamed([name])).toBe(found);
    // The answer for a name is kept.
    expect(isNamed([name])).toBe(found);
  });

  it('reads several names as one and skips missing ones', () => {
    expect(nameFilter('unit a gas')([null, 'Unit A', undefined, 'Gasworks'])).toBe(true);
    expect(nameFilter('unit')([null, undefined])).toBe(false);
  });
});
