/**
 * @fileoverview The File Library extracts this server reads: upstream names, coverage, licence, and which tools use each.
 * @module data/datasets
 */

import type { DatasetId } from '@/services/types.js';

/** One File Library extract. */
export interface DatasetInfo {
  /** Publication delay in words, for callers. The rules behind it are in `services/time/due.ts`. */
  due: string;
  /** Oldest file: a month, a year, or `all` for a dataset kept in one file. */
  firstPeriod: string;
  /** Upstream name, as in `EnergyPrices_12.1.D_r3.1`. */
  folderTitle: string;
  id: DatasetId;
  licence: 'cc_by_4_0' | 'platform_terms';
  /** Regulation number as upstream writes it in file names, such as `16.1.B_C`. Empty for the unit registry, which has none. */
  number: string;
  /** What one file covers. */
  span: 'month' | 'year' | 'all';
  /** Plain name for callers. */
  title: string;
  /** Tools that read the dataset. */
  tools: readonly string[];
}

/** Every dataset by id. */
export const DATASETS: Readonly<Record<DatasetId, DatasetInfo>> = {
  prices: {
    id: 'prices',
    title: 'Day-ahead and intraday prices',
    number: '12.1.D',
    folderTitle: 'EnergyPrices',
    span: 'month',
    firstPeriod: '2014-01',
    licence: 'platform_terms',
    due: 'Day-ahead prices by 15:00 Brussels time on the day before delivery; intraday prices by 13:00 on the day itself.',
    tools: ['eurogrid_get_prices', 'eurogrid_get_price_drivers'],
  },
  load: {
    id: 'load',
    title: 'Actual total load',
    number: '6.1.A',
    folderTitle: 'ActualTotalLoad',
    span: 'month',
    firstPeriod: '2014-03',
    licence: 'platform_terms',
    due: 'About 3 hours after the interval ends.',
    tools: ['eurogrid_get_load', 'eurogrid_get_price_drivers'],
  },
  load_forecast: {
    id: 'load_forecast',
    title: 'Day-ahead load forecast',
    number: '6.1.B',
    folderTitle: 'DayAheadTotalLoadForecast',
    span: 'month',
    firstPeriod: '2014-01',
    licence: 'cc_by_4_0',
    due: 'By 12:00 Brussels time on the day before.',
    tools: ['eurogrid_get_load', 'eurogrid_get_price_drivers'],
  },
  load_forecast_long: {
    id: 'load_forecast_long',
    title: 'Week-ahead, month-ahead and year-ahead load forecasts',
    number: '6.1.C_D_E',
    folderTitle: 'TotalLoadForecast',
    span: 'month',
    firstPeriod: '2013-12',
    licence: 'cc_by_4_0',
    due: 'No fixed time; it differs by horizon and area.',
    tools: ['eurogrid_get_load'],
  },
  wind_solar_forecast: {
    id: 'wind_solar_forecast',
    title: 'Wind and solar generation forecasts',
    number: '14.1.D',
    folderTitle: 'GenerationForecastsForWindAndSolar',
    span: 'month',
    firstPeriod: '2014-12',
    licence: 'platform_terms',
    due: 'Day-ahead forecasts by 20:00 Brussels time on the day before; intraday and current forecasts have no fixed time.',
    tools: ['eurogrid_get_generation', 'eurogrid_get_price_drivers'],
  },
  generation: {
    id: 'generation',
    title: 'Actual generation by fuel',
    number: '16.1.B_C',
    folderTitle: 'AggregatedGenerationPerType',
    span: 'month',
    firstPeriod: '2014-03',
    licence: 'platform_terms',
    due: 'About 3 hours after the interval ends.',
    tools: ['eurogrid_get_generation', 'eurogrid_get_price_drivers'],
  },
  installed_capacity: {
    id: 'installed_capacity',
    title: 'Installed generating capacity by fuel',
    number: '14.1.A',
    folderTitle: 'InstalledGenerationCapacityAggregated',
    span: 'all',
    firstPeriod: 'all',
    licence: 'platform_terms',
    due: 'Once a year, with no fixed date.',
    tools: ['eurogrid_get_installed_capacity'],
  },
  units: {
    id: 'units',
    title: 'Registry of power plants and generating units',
    number: '',
    folderTitle: 'ProductionAndGenerationUnits',
    span: 'all',
    firstPeriod: 'all',
    licence: 'platform_terms',
    due: 'No fixed time; entries change as operators update them.',
    tools: [
      'eurogrid_get_installed_capacity',
      'eurogrid_get_unit_generation',
      'eurogrid_search_outages',
      'eurogrid_get_price_drivers',
    ],
  },
  unit_generation: {
    id: 'unit_generation',
    title: 'Actual output per generating unit',
    number: '16.1.A',
    folderTitle: 'ActualGenerationOutputPerGenerationUnit',
    span: 'month',
    firstPeriod: '2014-12',
    licence: 'platform_terms',
    due: 'Up to five days after delivery; within hours in some areas.',
    tools: ['eurogrid_get_unit_generation'],
  },
  flows: {
    id: 'flows',
    title: 'Physical flows across borders',
    number: '12.1.G',
    folderTitle: 'PhysicalFlows',
    span: 'month',
    firstPeriod: '2014-04',
    licence: 'cc_by_4_0',
    due: 'About 3 hours after the interval ends.',
    tools: ['eurogrid_get_flows'],
  },
  schedules: {
    id: 'schedules',
    title: 'Scheduled commercial exchanges across borders',
    number: '12.1.F',
    folderTitle: 'CommercialSchedules',
    span: 'month',
    firstPeriod: '2014-09',
    licence: 'platform_terms',
    due: 'Day-ahead schedules by 20:00 Brussels time on the day before; total schedules about 3 hours after the interval ends.',
    tools: ['eurogrid_get_flows'],
  },
  net_positions: {
    id: 'net_positions',
    title: 'Scheduled net positions',
    number: '12.1.F',
    folderTitle: 'CommercialSchedulesNetPositions',
    span: 'month',
    firstPeriod: '2014-12',
    licence: 'platform_terms',
    due: 'Day-ahead net positions by 20:00 Brussels time on the day before; total net positions about 3 hours after the interval ends.',
    tools: ['eurogrid_get_flows', 'eurogrid_get_price_drivers'],
  },
  offered_capacity: {
    id: 'offered_capacity',
    title: 'Offered day-ahead transfer capacity',
    number: '11.1',
    folderTitle: 'OfferedTransferCapacitiesImplicit',
    span: 'month',
    firstPeriod: '2014-12',
    licence: 'platform_terms',
    due: 'No fixed time; day-ahead offers are published ahead of delivery.',
    tools: ['eurogrid_get_flows'],
  },
  generation_outages: {
    id: 'generation_outages',
    title: 'Outages of power plants and generating units',
    number: '15.1.A_B_C_D',
    folderTitle: 'UnavailabilityOfProductionAndGenerationUnits',
    span: 'month',
    firstPeriod: '2011-10',
    licence: 'platform_terms',
    due: 'No fixed time; notices appear as operators file and revise them.',
    tools: ['eurogrid_search_outages', 'eurogrid_get_price_drivers'],
  },
  transmission_outages: {
    id: 'transmission_outages',
    title: 'Transmission outages by border, with the transfer capacity left',
    number: '10.1.A_B',
    folderTitle: 'UnavailabilityInTheTransmissionGrid',
    span: 'month',
    firstPeriod: '2014-03',
    licence: 'cc_by_4_0',
    due: 'No fixed time; notices appear as operators file and revise them.',
    tools: ['eurogrid_search_outages'],
  },
  transmission_asset_outages: {
    id: 'transmission_asset_outages',
    title: 'Transmission outages by asset, with its available capacity',
    number: '10.1.A_B',
    folderTitle: 'UnavailabilityInTheTransmissionGridAffectedAssets',
    span: 'month',
    firstPeriod: '2025-01',
    licence: 'cc_by_4_0',
    due: 'No fixed time; notices appear as operators file and revise them.',
    tools: ['eurogrid_search_outages'],
  },
  offshore_grid_outages: {
    id: 'offshore_grid_outages',
    title: 'Outages of offshore wind farm connections',
    number: '10.1.C',
    folderTitle: 'UnavailabilityOfOffshoreGrid',
    span: 'month',
    firstPeriod: '2015-01',
    licence: 'platform_terms',
    due: 'No fixed time; notices appear as operators file and revise them.',
    tools: ['eurogrid_search_outages'],
  },
  imbalance_prices: {
    id: 'imbalance_prices',
    title: 'Imbalance prices',
    number: '17.1.G',
    folderTitle: 'ImbalancePrices',
    span: 'month',
    firstPeriod: '2013-12',
    licence: 'cc_by_4_0',
    due: 'No fixed time; each area publishes and finalises its figures on its own schedule. A value counts as missing after 180 days.',
    tools: ['eurogrid_get_imbalance_prices'],
  },
  imbalance_volumes: {
    id: 'imbalance_volumes',
    title: 'Total imbalance volumes',
    number: '17.1.H',
    folderTitle: 'TotalImbalanceVolumes',
    span: 'month',
    firstPeriod: '2014-01',
    licence: 'cc_by_4_0',
    due: 'No fixed time; each area publishes and finalises its figures on its own schedule. A value counts as missing after 180 days.',
    tools: ['eurogrid_get_imbalance_prices'],
  },
  contracted_reserves: {
    id: 'contracted_reserves',
    title: 'Contracted balancing reserves and prices paid',
    number: '17.1.B_C',
    folderTitle: 'AmountAndPricesPaidOfBalancingReservesUnderContract',
    span: 'month',
    firstPeriod: '2014-03',
    licence: 'cc_by_4_0',
    due: 'Prices within an hour after procurement ends. Volumes two hours before the next procurement, or by its start for faster cycles.',
    tools: ['eurogrid_get_contracted_reserves'],
  },
  hydro_storage: {
    id: 'hydro_storage',
    title: 'Energy stored in reservoirs and hydro storage plants, by week',
    number: '16.1.D',
    folderTitle: 'AggregatedFillingRateOfWaterReservoirsAndHydroStoragePlants',
    span: 'year',
    firstPeriod: '2014',
    licence: 'platform_terms',
    due: 'By the start of Friday in the following week.',
    tools: ['eurogrid_get_hydro_storage'],
  },
};

/** Imbalance `Status` by stored number; 0 is blank. Append only: the numbers are in caches on disk. */
export const STATUS_VALUES: readonly string[] = ['', 'Final', 'Intermediate'];

/** Imbalance `Situation` by stored number; 0 is blank. Append only: the numbers are in caches on disk. */
export const SITUATION_VALUES: readonly string[] = ['', 'Surplus', 'Deficit', 'Symmetric'];
