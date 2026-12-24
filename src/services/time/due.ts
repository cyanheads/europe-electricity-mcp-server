/**
 * @fileoverview When a value that isn't there counts as missing rather than not published yet.
 * @module services/time/due
 */

import { fromLocal, toLocal } from '@/services/time/zones.js';
import type { DatasetId } from '@/services/types.js';

const HOUR = 3600;
const DAY = 86_400;

/**
 * When an interval's value is due, or null for a column without a due time. `column` is a series column, or `intraday` for
 * intraday prices. `zone` is the clock of the delivery day, the area's `marketZone`.
 */
export function dueAt(
  dataset: DatasetId,
  column: string,
  start: number,
  minutes: number,
  zone: string,
): number | null {
  const end = start + minutes * 60;
  const onDay = (days: number, hour: number) => inBrussels(start, zone, days, hour);
  switch (dataset) {
    case 'prices':
      return column === 'intraday' ? onDay(0, 13) : onDay(-1, 15);
    case 'load':
    case 'generation':
    case 'flows':
      return end + 3 * HOUR;
    case 'load_forecast':
      return onDay(-1, 12);
    case 'wind_solar_forecast':
      return column === 'day_ahead' ? onDay(-1, 20) : null;
    case 'schedules':
    case 'net_positions':
      return column === 'day_ahead' ? onDay(-1, 20) : end + 3 * HOUR;
    case 'unit_generation':
      return end + 5 * DAY + 2 * HOUR;
    case 'imbalance_prices':
    case 'imbalance_volumes':
      // Areas settle on schedules of their own: most within days, Cyprus about five months later.
      return end + 180 * DAY;
    case 'hydro_storage':
      // The second Friday. A week begins at the area's midnight, which can still be Sunday in the market's clock; noon is
      // Monday in both.
      return inBrussels(start + 12 * HOUR, zone, 11, 0);
    default:
      return null;
  }
}

/** An hour of the clock in Brussels, some days from the date that holds `sec` in `zone`. */
function inBrussels(sec: number, zone: string, days: number, hour: number): number {
  const day = Math.floor(toLocal(sec, zone) / DAY) + days;
  return fromLocal(day * DAY + hour * HOUR, 'Europe/Brussels');
}
