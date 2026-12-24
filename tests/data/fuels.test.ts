/**
 * @fileoverview Fuels: the published names, and what callers write for them (R10).
 * @module tests/data/fuels
 */

import { z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it } from 'vitest';
import { FUELS, fuelFromPublished, resolveFuels } from '@/data/fuels.js';
import { toolDefinitions } from '@/mcp-server/tools/definitions/index.js';

/** Every `ProductionType` in the published files. */
const PUBLISHED = {
  Biomass: 'biomass',
  'Energy storage': 'energy_storage',
  'Fossil Brown coal/Lignite': 'lignite',
  'Fossil Coal-derived gas': 'coal_gas',
  'Fossil Gas': 'gas',
  'Fossil Hard coal': 'hard_coal',
  'Fossil Oil': 'oil',
  'Fossil Oil shale': 'oil_shale',
  'Fossil Peat': 'peat',
  Geothermal: 'geothermal',
  'Hydro Pumped Storage': 'pumped_storage',
  'Hydro Run-of-river and pondage': 'run_of_river',
  'Hydro Water Reservoir': 'reservoir_hydro',
  Marine: 'marine',
  Nuclear: 'nuclear',
  Other: 'other',
  'Other renewable': 'other_renewable',
  Solar: 'solar',
  Waste: 'waste',
  'Wind Offshore': 'wind_offshore',
  'Wind Onshore': 'wind_onshore',
};

describe('fuelFromPublished', () => {
  it('knows the 21 published types and no others', () => {
    const types = Object.keys(PUBLISHED);
    expect(Object.fromEntries(types.map((type) => [type, fuelFromPublished(type)]))).toEqual(
      PUBLISHED,
    );
    expect(FUELS).toHaveLength(21);
    expect(fuelFromPublished('Fusion')).toBeUndefined();
    expect(fuelFromPublished('constructor')).toBeUndefined();
  });
});

describe('resolveFuels', () => {
  it.each([
    ['wind', ['wind_offshore', 'wind_onshore']],
    ['hydro', ['pumped_storage', 'run_of_river', 'reservoir_hydro']],
    ['coal', ['lignite', 'hard_coal']],
    ['fossil', ['lignite', 'coal_gas', 'gas', 'hard_coal', 'oil', 'oil_shale', 'peat']],
    [
      'renewable',
      [
        'biomass',
        'geothermal',
        'run_of_river',
        'reservoir_hydro',
        'marine',
        'other_renewable',
        'solar',
        'wind_offshore',
        'wind_onshore',
      ],
    ],
  ])('takes the group %s for its fuels', (group, fuels) => {
    expect(resolveFuels([group]).fuels).toEqual(fuels);
  });

  it.each([
    ['Wind Onshore', 'wind_onshore'],
    ['wind-onshore', 'wind_onshore'],
    ['wind–onshore', 'wind_onshore'],
    ['Onshore wind', 'wind_onshore'],
    ['WIND_OFFSHORE', 'wind_offshore'],
    ['“solar”', 'solar'],
    ['natural gas', 'gas'],
    ['Fossil Gas', 'gas'],
    ['Brown coal', 'lignite'],
    ['Fossil Brown coal/Lignite', 'lignite'],
    ['run-of-river', 'run_of_river'],
    ['Hard Coal', 'hard_coal'],
    ['nuclear power', 'nuclear'],
    ['pumped hydro', 'pumped_storage'],
    ['batteries', 'energy_storage'],
    ['PV', 'solar'],
    ['solar PV', 'solar'],
    ['photovoltaics', 'solar'],
  ])('reads %s as %s', (input, fuel) => {
    expect(resolveFuels([input])).toEqual({ fuels: [fuel], unknown: [] });
  });

  it.each([
    ['hydroelectric', 'hydro'],
    ['Hydro power', 'hydro'],
    ['fossil fuels', 'fossil'],
    ['wind power', 'wind'],
    ['renewables', 'renewable'],
  ])('reads %s as the group %s', (input, group) => {
    expect(resolveFuels([input])).toEqual({ ...resolveFuels([group]), unknown: [] });
    expect(resolveFuels([input]).fuels.length).toBeGreaterThan(1);
  });

  it('lists each fuel once in the order of the table, whatever the order asked for', () => {
    expect(resolveFuels(['wind_onshore', 'solar', 'wind', 'biomass']).fuels).toEqual([
      'biomass',
      'solar',
      'wind_offshore',
      'wind_onshore',
    ]);
  });

  it('returns what it does not know as given, beside what it does', () => {
    expect(resolveFuels(['Fusion ', 'nuclear', '', '???'])).toEqual({
      fuels: ['nuclear'],
      unknown: ['Fusion ', '', '???'],
    });
  });

  it('leaves coal-derived gas out of coal and gas, which every tool that takes fuels says', () => {
    expect(resolveFuels(['gas', 'coal']).fuels).toEqual(['lignite', 'gas', 'hard_coal']);
    expect(resolveFuels(['coal_gas']).fuels).toEqual(['coal_gas']);
    const described = toolDefinitions.flatMap(({ input, name }) => {
      const field = input instanceof z.ZodObject ? input.shape.fuels : undefined;
      return field instanceof z.ZodType ? [[name, field.description]] : [];
    });
    expect(described.map(([name]) => name).sort()).toEqual([
      'eurogrid_get_generation',
      'eurogrid_get_installed_capacity',
      'eurogrid_search_outages',
    ]);
    for (const [, description] of described) {
      expect(description).toContain(
        '"coal" is hard coal and lignite, "gas" is natural gas; gas from coke ovens and steelworks is "coal_gas", in neither.',
      );
    }
  });

  it('never takes an unknown word for a fuel with a similar name', () => {
    expect(resolveFuels(['gases', 'win', 'oils', 'toString']).fuels).toEqual([]);
  });
});
