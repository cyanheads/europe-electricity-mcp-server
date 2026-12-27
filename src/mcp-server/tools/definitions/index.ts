/**
 * @fileoverview Every tool the server registers, in the order clients list them.
 * @module mcp-server/tools/definitions
 */

import type { CreateAppOptions } from '@cyanheads/mcp-ts-core';
import { stagingWithCanvas } from '@/mcp-server/tools/dataframes.js';
import { dataframeDescribe } from '@/mcp-server/tools/definitions/dataframe-describe.tool.js';
import { dataframeDrop } from '@/mcp-server/tools/definitions/dataframe-drop.tool.js';
import { dataframeQuery } from '@/mcp-server/tools/definitions/dataframe-query.tool.js';
import { getContractedReserves } from '@/mcp-server/tools/definitions/get-contracted-reserves.tool.js';
import { getFlows } from '@/mcp-server/tools/definitions/get-flows.tool.js';
import { getGeneration } from '@/mcp-server/tools/definitions/get-generation.tool.js';
import { getHydroStorage } from '@/mcp-server/tools/definitions/get-hydro-storage.tool.js';
import { getImbalancePrices } from '@/mcp-server/tools/definitions/get-imbalance-prices.tool.js';
import { getInstalledCapacity } from '@/mcp-server/tools/definitions/get-installed-capacity.tool.js';
import { getLoad } from '@/mcp-server/tools/definitions/get-load.tool.js';
import { getPriceDrivers } from '@/mcp-server/tools/definitions/get-price-drivers.tool.js';
import { getPrices } from '@/mcp-server/tools/definitions/get-prices.tool.js';
import { getUnitGeneration } from '@/mcp-server/tools/definitions/get-unit-generation.tool.js';
import { listReference } from '@/mcp-server/tools/definitions/list-reference.tool.js';
import { searchOutages } from '@/mcp-server/tools/definitions/search-outages.tool.js';

const definitions: NonNullable<CreateAppOptions['tools']> = [
  getPriceDrivers,
  getPrices,
  getGeneration,
  getLoad,
  getFlows,
  searchOutages,
  getImbalancePrices,
  getContractedReserves,
  getInstalledCapacity,
  getUnitGeneration,
  getHydroStorage,
  listReference,
  dataframeQuery,
  dataframeDescribe,
  dataframeDrop,
];

export const toolDefinitions = definitions.map(stagingWithCanvas);
