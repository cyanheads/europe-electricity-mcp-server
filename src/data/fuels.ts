/**
 * @fileoverview Fuels and fuel groups: the published `ProductionType` strings, the names callers use, and the lookups between them.
 * @module data/fuels
 */

/** One fuel. */
export interface FuelInfo {
  /** Groups the fuel belongs to; a caller can pass a group in place of its fuels. */
  groups: readonly string[];
  name: string;
  /** `ProductionType` in the published files. */
  publishedAs: string;
}

/** Every fuel, in the order answers list them. */
export const FUELS: readonly FuelInfo[] = [
  { name: 'biomass', publishedAs: 'Biomass', groups: ['renewable'] },
  { name: 'energy_storage', publishedAs: 'Energy storage', groups: [] },
  { name: 'lignite', publishedAs: 'Fossil Brown coal/Lignite', groups: ['coal', 'fossil'] },
  { name: 'coal_gas', publishedAs: 'Fossil Coal-derived gas', groups: ['fossil'] },
  { name: 'gas', publishedAs: 'Fossil Gas', groups: ['fossil'] },
  { name: 'hard_coal', publishedAs: 'Fossil Hard coal', groups: ['coal', 'fossil'] },
  { name: 'oil', publishedAs: 'Fossil Oil', groups: ['fossil'] },
  { name: 'oil_shale', publishedAs: 'Fossil Oil shale', groups: ['fossil'] },
  { name: 'peat', publishedAs: 'Fossil Peat', groups: ['fossil'] },
  { name: 'geothermal', publishedAs: 'Geothermal', groups: ['renewable'] },
  { name: 'pumped_storage', publishedAs: 'Hydro Pumped Storage', groups: ['hydro'] },
  {
    name: 'run_of_river',
    publishedAs: 'Hydro Run-of-river and pondage',
    groups: ['hydro', 'renewable'],
  },
  {
    name: 'reservoir_hydro',
    publishedAs: 'Hydro Water Reservoir',
    groups: ['hydro', 'renewable'],
  },
  { name: 'marine', publishedAs: 'Marine', groups: ['renewable'] },
  { name: 'nuclear', publishedAs: 'Nuclear', groups: [] },
  { name: 'other', publishedAs: 'Other', groups: [] },
  { name: 'other_renewable', publishedAs: 'Other renewable', groups: ['renewable'] },
  { name: 'solar', publishedAs: 'Solar', groups: ['renewable'] },
  { name: 'waste', publishedAs: 'Waste', groups: [] },
  { name: 'wind_offshore', publishedAs: 'Wind Offshore', groups: ['wind', 'renewable'] },
  { name: 'wind_onshore', publishedAs: 'Wind Onshore', groups: ['wind', 'renewable'] },
];

/** For the description of a `fuels` input: "coal" and "gas" together still leave a fuel out. */
export const COAL_AND_GAS =
  '"coal" is hard coal and lignite, "gas" is natural gas; gas from coke ovens and steelworks is "coal_gas", in neither.';

/** Everyday words for a fuel or group, both sides folded. */
const SYNONYMS = new Map([
  ['batteries', 'energystorage'],
  ['battery', 'energystorage'],
  ['browncoal', 'lignite'],
  ['fossilfuel', 'fossil'],
  ['fossilfuels', 'fossil'],
  ['hydroelectric', 'hydro'],
  ['hydropower', 'hydro'],
  ['naturalgas', 'gas'],
  ['nuclearpower', 'nuclear'],
  ['offshorewind', 'windoffshore'],
  ['onshorewind', 'windonshore'],
  ['photovoltaic', 'solar'],
  ['photovoltaics', 'solar'],
  ['pumpedhydro', 'pumpedstorage'],
  ['pv', 'solar'],
  ['renewables', 'renewable'],
  ['solarpower', 'solar'],
  ['solarpv', 'solar'],
  ['windpower', 'wind'],
]);

const fold = (text: string): string => text.toLowerCase().replace(/[^a-z]/g, '');

const byPublished = new Map(FUELS.map((fuel) => [fuel.publishedAs, fuel.name]));

/** Folded fuel name, published name or group to the fuels it stands for. */
const byInput = new Map<string, readonly string[]>();
for (const fuel of FUELS) {
  byInput.set(fold(fuel.name), [fuel.name]);
  byInput.set(fold(fuel.publishedAs), [fuel.name]);
}
for (const group of new Set(FUELS.flatMap((fuel) => fuel.groups))) {
  byInput.set(
    fold(group),
    FUELS.filter((fuel) => fuel.groups.includes(group)).map((fuel) => fuel.name),
  );
}

/** Fuel name for a published `ProductionType`; undefined for a type this version doesn't know. */
export function fuelFromPublished(productionType: string): string | undefined {
  return byPublished.get(productionType);
}

/**
 * Turns fuel and group names into fuels, ignoring case, spaces and punctuation. Published names work too.
 * `fuels` holds each fuel once, in the order of `FUELS`; `unknown` holds the inputs that matched nothing, as given.
 */
export function resolveFuels(inputs: readonly string[]): { fuels: string[]; unknown: string[] } {
  const wanted = new Set<string>();
  const unknown: string[] = [];
  for (const input of inputs) {
    const word = fold(input);
    const names = byInput.get(SYNONYMS.get(word) ?? word);
    if (names) for (const name of names) wanted.add(name);
    else unknown.push(input);
  }
  return { fuels: FUELS.map((fuel) => fuel.name).filter((name) => wanted.has(name)), unknown };
}
