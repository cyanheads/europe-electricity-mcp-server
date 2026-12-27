/**
 * @fileoverview Files as the Transparency Platform publishes them: tab-separated text under the published headers, and the zip
 * it is served in.
 * @module tests/helpers/published-files
 */

import { crc32, deflateRawSync } from 'node:zlib';
import type { DatasetId } from '@/services/types.js';

const AREA = 'AreaCode|AreaDisplayName|AreaTypeCode|AreaMapCode';
const OUT_IN =
  'OutAreaCode|OutAreaDisplayName|OutAreaTypeCode|OutAreaMapCode|InAreaCode|InAreaDisplayName|InAreaTypeCode|InAreaMapCode';
const NOTICE =
  'InstanceCode|Version|OldVersion|StartOutage(UTC)|EndOutage(UTC)|StartTimeSeries(UTC)|EndTimeSeries(UTC)|Status';
const FILED = 'Reason|Comment|VersionPublicationTimestamp(UTC)|UpdateTime(UTC)';

/** Header lines as published in 2026, with a bar for each tab. One name ends in a space in the real file too. */
const HEADERS: Readonly<Record<DatasetId, string>> = {
  contracted_reserves: `InstanceCode|ContractedTimePeriodStart(UTC)|ContractedTimePeriodEnd(UTC)|ProcurementDateAndTime(UTC)|${AREA}|TimeHorizon|ReserveType|TypeOfProduct|ReserveSource|Direction|ResolutionCode|ISP(UTC)|Volume[MW]|Price[Currency/MW/ISP]|Currency|PriceType|UpdateTime(UTC)`,
  prices: `InstanceCode|DateTime(UTC)|ResolutionCode|${AREA}|ContractType|Sequence|Price[Currency/MWh]|Currency|UpdateTime(UTC)`,
  load: `DateTime(UTC)|ResolutionCode|${AREA}|TotalLoad[MW]|UpdateTime(UTC)`,
  load_forecast: `DateTime(UTC)|ResolutionCode|${AREA}|TotalLoad[MW]|UpdateTime(UTC)`,
  load_forecast_long: `DateTime(UTC)|ResolutionCode|${AREA}|ContractType|MinimumLoadForecast[MW]|MaximumLoadForecast[MW]|UpdateTime(UTC)`,
  wind_solar_forecast: `DateTime(UTC)|ResolutionCode|${AREA}|ProductionType|DayAheadGenerationForecast[MW]|IntradayGenerationForecast[MW]|CurrentGenerationForecast[MW]|UpdateTime(UTC)`,
  generation: `DateTime(UTC)|ResolutionCode|${AREA}|ProductionType|ActualGenerationOutput[MW]|ActualConsumption[MW]|UpdateTime(UTC)`,
  installed_capacity: `Year|TimeZone|ResolutionCode|${AREA}|ProductionType|AggregatedInstalledCapacity[MW]|UpdateTime(UTC)`,
  units: `ValidityPeriodStart(UTC)|ValidityPeriodEnd(UTC)|ProductionUnitCode|ProductionUnitName|ProductionUnitStatus|ProductionUnitType|ProductionUnitLocation|ProductionUnitInstalledCapacity[MW]|ProductionUnitVoltage[kV]|${AREA}|GenerationUnitCode|GenerationUnitName|GenerationUnitStatus|GenerationUnitType|GenerationUnitLocation|GenerationUnitInstalledCapacity[MW]|UpdateTime(UTC)`,
  unit_generation: `DateTime(UTC)|ResolutionCode|${AREA}|GenerationUnitCode|GenerationUnitName|GenerationUnitType|ActualGenerationOutput[MW]|ActualConsumption[MW]|UpdateTime(UTC)`,
  flows: `DateTime(UTC)|ResolutionCode|${OUT_IN}|Flow[MW]|UpdateTime(UTC)`,
  schedules: `DateTime(UTC)|ResolutionCode|${OUT_IN}|DayAheadCapacity[MW]|TotalCapacity[MW]|UpdateTime(UTC)`,
  net_positions: `DateTime(UTC)|ResolutionCode|${AREA}|DayAheadCapacity[MW]|DayAheadSchedulesDirection|TotalCapacity[MW]|TotalSchedulesDirection|UpdateTime(UTC)`,
  offered_capacity: `InstanceCode|DateTime(UTC)|ResolutionCode|ContractType|Sequence|${OUT_IN}|Capacity[MW]|UpdateTime(UTC)`,
  generation_outages: `${NOTICE}|Type|${AREA}|AssetCode|AssetName|AssetType|ProductionType|AvailableCapacity[MW]|${FILED}`,
  transmission_outages: `${NOTICE}|Type|${OUT_IN}|AssetsCodes|AssetsNames|AssetsTypes|AssetsLocations|NewNTC[MW]|${FILED}`,
  transmission_asset_outages: `${NOTICE}|Type|AreaCodes|AreaDisplayNames|AreaTypeCodes|AreaMapCodes|AssetCode|AssetName|AssetType|InstalledCapacity[MW]|AvailableCapacity[MW]|${FILED}`,
  offshore_grid_outages: `${NOTICE}|${AREA}|AssetCode|AssetName|AssetType|WindPowerFedIn[MW]|InstalledWindPowerGenerationCapacity[MW]|${FILED}`,
  imbalance_prices: `DateTime(UTC)|ResolutionCode|${AREA}|PositiveImbalancePrice[Currency/MWh]|PositiveScarcity[Currency/MWh]|PositiveIncentive[Currency/MWh]|PositiveFinancialNeutrality[Currency/MWh] |NegativeImbalancePrice[Currency/MWh]|NegativeScarcity[Currency/MWh]|NegativeIncentive[Currency/MWh]|NegativeFinancialNeutrality[Currency/MWh]|Currency|Status|UpdateTime(UTC)`,
  imbalance_volumes: `DateTime(UTC)|ResolutionCode|${AREA}|TotalImbalanceVolume[MWh]|Difference[MWh]|Situation|Status|UpdateTime(UTC)`,
  hydro_storage: `Year|Month|Week|TimeZone|ResolutionCode|${AREA}|StoredEnergy[MWh]|UpdateTime(UTC)`,
};

/** One row by column name, as text or a number. Columns left out are blank. */
export type PublishedRow = Readonly<Record<string, number | string>>;

/** The published columns of a dataset, in their order. */
export function publishedColumns(dataset: DatasetId): string[] {
  return HEADERS[dataset].split('|');
}

/** A file's text: CRLF lines under the published header, unless `columns` or `eol` say otherwise. */
export function publishedText(
  dataset: DatasetId,
  rows: readonly PublishedRow[],
  opts: { columns?: readonly string[]; eol?: string } = {},
): string {
  const columns = opts.columns ?? publishedColumns(dataset);
  const names = columns.map((name) => name.trim());
  const lines = rows.map((row) => {
    const unknown = Object.keys(row).filter((name) => !names.includes(name));
    if (unknown.length > 0) throw new Error(`${dataset} has no column ${unknown.join(', ')}`);
    return names.map((name) => row[name] ?? '').join('\t');
  });
  return [columns.join('\t'), ...lines, ''].join(opts.eol ?? '\r\n');
}

/** A zip of one file as the platform writes it: deflated, with sizes and checksum only after the data and in the directory. */
export function zipOf(content: string | Uint8Array, name = 'file.csv'): Buffer {
  const data = Buffer.from(content);
  const packed = deflateRawSync(data);
  const fileName = Buffer.from(name);
  const sizes = Buffer.alloc(12);
  sizes.writeUInt32LE(crc32(data), 0);
  sizes.writeUInt32LE(packed.length, 4);
  sizes.writeUInt32LE(data.length, 8);

  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 6);
  local.writeUInt16LE(8, 8);
  local.writeUInt16LE(fileName.length, 26);
  const descriptor = Buffer.concat([Buffer.from([0x50, 0x4b, 0x07, 0x08]), sizes]);

  const entry = Buffer.alloc(46);
  entry.writeUInt32LE(0x02014b50, 0);
  entry.writeUInt16LE(8, 8);
  entry.writeUInt16LE(8, 10);
  sizes.copy(entry, 16);
  entry.writeUInt16LE(fileName.length, 28);

  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(entry.length + fileName.length, 12);
  end.writeUInt32LE(local.length + fileName.length + packed.length + descriptor.length, 16);
  return Buffer.concat([local, fileName, packed, descriptor, entry, fileName, end]);
}
