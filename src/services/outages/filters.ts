/**
 * @fileoverview The filters of an outage search, kept apart so that an empty answer can say which one to relax.
 * @module services/outages/filters
 */

import { type Match, unavailableMw } from '@/services/outages/match.js';
import { textFilter } from '@/services/outages/text-filter.js';
import { nameFilter } from '@/services/units/match.js';
import type { UnitIndex } from '@/services/units/registry.js';

/** What a search can narrow by. */
export interface OutageFilters {
  /** Part of an asset's name, its code, or where no plant has the name, the place of a plant. */
  asset?: string | undefined;
  min_unavailable_mw?: number | undefined;
  /** Words of the operator's reason or comment. */
  text?: string | undefined;
  /** `planned` or `forced`. */
  type?: string | undefined;
}

/** One filter, under the name of its input. */
export interface Filter {
  name: keyof OutageFilters | 'fuels';
  test(match: Match): boolean;
}

/** One entry per filter that was sent. `fuels` are resolved names; `units` finds the units of a plant by its name. */
export function filtersOf(
  { asset, min_unavailable_mw: min, text, type }: OutageFilters,
  fuels: readonly string[] | undefined,
  units: UnitIndex | undefined,
): Filter[] {
  const filters: Filter[] = [];
  if (type !== undefined) {
    filters.push({ name: 'type', test: ({ notice }) => notice.type?.toLowerCase() === type });
  }
  if (fuels) {
    filters.push({ name: 'fuels', test: ({ notice }) => fuels.includes(notice.fuel ?? '') });
  }
  if (asset !== undefined) {
    const isNamed = nameFilter(asset);
    const found = units?.match(asset);
    const codes = new Set<string | null>([asset.trim().toUpperCase()]);
    // An outage of the whole plant is its unit's too.
    if (found && found.kind !== 'none') {
      for (const { plantCode, unitCode } of found.units) codes.add(unitCode).add(plantCode);
    }
    filters.push({
      name: 'asset',
      test({ notice: { assetCodes, assetNames }, window }) {
        if (assetCodes?.split('/').some((code) => codes.has(code))) return true;
        const unit = assetCodes ? units?.byCode(assetCodes, window.from) : undefined;
        return isNamed([assetNames, unit?.unitName, unit?.plantName]);
      },
    });
  }
  if (min !== undefined) {
    filters.push({
      name: 'min_unavailable_mw',
      test: (match) => (unavailableMw(match) ?? -Infinity) >= min,
    });
  }
  if (text !== undefined) {
    const hasWords = textFilter(text);
    filters.push({ name: 'text', test: ({ notice }) => hasWords(notice) });
  }
  return filters;
}

/** What all filters but one keep. */
export function keptWithout(
  filter: Filter['name'],
  matches: readonly Match[],
  filters: readonly Filter[],
): Match[] {
  const others = filters.filter(({ name }) => name !== filter);
  return matches.filter((match) => others.every(({ test }) => test(match)));
}
