/**
 * @fileoverview The dataset table against the names of the published files.
 * @module tests/data/datasets
 */

import { describe, expect, it } from 'vitest';
import { DATASETS, SITUATION_VALUES, STATUS_VALUES } from '@/data/datasets.js';

describe('DATASETS', () => {
  it.each([
    ['prices', 'EnergyPrices_12.1.D'],
    ['load', 'ActualTotalLoad_6.1.A'],
    ['load_forecast', 'DayAheadTotalLoadForecast_6.1.B'],
    ['load_forecast_long', 'TotalLoadForecast_6.1.C_D_E'],
    ['wind_solar_forecast', 'GenerationForecastsForWindAndSolar_14.1.D'],
    ['generation', 'AggregatedGenerationPerType_16.1.B_C'],
    ['installed_capacity', 'InstalledGenerationCapacityAggregated_14.1.A'],
    ['units', 'ProductionAndGenerationUnits'],
    ['unit_generation', 'ActualGenerationOutputPerGenerationUnit_16.1.A'],
    ['flows', 'PhysicalFlows_12.1.G'],
    ['schedules', 'CommercialSchedules_12.1.F'],
    ['net_positions', 'CommercialSchedulesNetPositions_12.1.F'],
    ['offered_capacity', 'OfferedTransferCapacitiesImplicit_11.1'],
    ['generation_outages', 'UnavailabilityOfProductionAndGenerationUnits_15.1.A_B_C_D'],
    ['transmission_outages', 'UnavailabilityInTheTransmissionGrid_10.1.A_B'],
    ['transmission_asset_outages', 'UnavailabilityInTheTransmissionGridAffectedAssets_10.1.A_B'],
    ['offshore_grid_outages', 'UnavailabilityOfOffshoreGrid_10.1.C'],
    ['imbalance_prices', 'ImbalancePrices_17.1.G'],
    ['imbalance_volumes', 'TotalImbalanceVolumes_17.1.H'],
    ['contracted_reserves', 'AmountAndPricesPaidOfBalancingReservesUnderContract_17.1.B_C'],
    ['hydro_storage', 'AggregatedFillingRateOfWaterReservoirsAndHydroStoragePlants_16.1.D'],
  ] as const)('reads %s from the files named %s', (id, name) => {
    const { folderTitle, number } = DATASETS[id];
    expect([folderTitle, number].filter(Boolean).join('_')).toBe(name);
  });

  it('has 21 datasets, each under its own id, with a title of its own and words for its delay', () => {
    const all = Object.entries(DATASETS);
    expect(all).toHaveLength(21);
    for (const [id, dataset] of all) {
      expect(dataset.id).toBe(id);
      expect(dataset.due).toMatch(/\.$/);
      expect(dataset.tools.length).toBeGreaterThan(0);
      expect(dataset.tools.every((tool) => tool.startsWith('eurogrid_'))).toBe(true);
    }
    expect(new Set(all.map(([, { title }]) => title)).size).toBe(21);
  });

  it('writes the first period the way the files of that span are named', () => {
    const form = { all: /^all$/, month: /^20\d{2}-(0[1-9]|1[0-2])$/, year: /^20\d{2}$/ };
    for (const { firstPeriod, span } of Object.values(DATASETS)) {
      expect(firstPeriod).toMatch(form[span]);
    }
  });
});

describe('stored numbers', () => {
  it('keep the meaning they have in caches that exist', () => {
    expect(STATUS_VALUES).toEqual(['', 'Final', 'Intermediate']);
    expect(SITUATION_VALUES).toEqual(['', 'Surplus', 'Deficit', 'Symmetric']);
  });
});
