/**
 * @fileoverview Contracted capacity. Group identical procurement fields on disk, keeping every settlement period.
 * @module services/cache/reserves
 */

import type { DatabaseSync } from 'node:sqlite';
import { z } from '@cyanheads/mcp-ts-core';
import { findColumn, required, type TsvRow } from '@/services/cache/tsv.js';
import type { Eic, Span } from '@/services/types.js';

const periodsSchema = z.array(
  z.tuple([z.number(), z.number().nullable(), z.number().nullable(), z.number().nullable()]),
);
/** A settlement start, MW, price per MW per period and update time. */
type Period = z.infer<typeof periodsSchema>[number];

type Procurement = {
  area: Eic;
  currency: string | null;
  delivery_end: number | null;
  delivery_start: number | null;
  direction: string | null;
  horizon: string | null;
  instance: string;
  price_type: string | null;
  procurement: number | null;
  product: string | null;
  reserve_type: string | null;
  resolution: string;
  source: string | null;
};

/** A published period and the procurement it belongs to. The same start can have several procurements. */
export interface ReservePeriod {
  contract: Procurement;
  period: Period;
}

/** Blank MW and prices can arrive separately, and older files leave procurement time blank. */
export function collectReserves(columns: string[]) {
  const at = (name: string) => findColumn(columns, name);
  const area = at('AreaCode');
  const instance = at('InstanceCode');
  const from = at('ContractedTimePeriodStart(UTC)');
  const to = at('ContractedTimePeriodEnd(UTC)');
  const procurement = at('ProcurementDateAndTime(UTC)');
  const horizon = at('TimeHorizon');
  const type = at('ReserveType');
  const product = at('TypeOfProduct');
  const source = at('ReserveSource');
  const direction = at('Direction');
  const resolution = at('ResolutionCode');
  const start = at('ISP(UTC)');
  const mw = at('Volume[MW]');
  const price = at('Price[Currency/MW/ISP]');
  const currency = at('Currency');
  const scheme = at('PriceType');
  const updated = at('UpdateTime(UTC)');
  const identity = [
    instance,
    from,
    to,
    procurement,
    area,
    horizon,
    type,
    product,
    source,
    direction,
    resolution,
    currency,
    scheme,
  ];
  const groups = new Map<
    string,
    { contract: Procurement; periods: Period[]; first: number; last: number }
  >();
  const nullable = (n: number) => (Number.isNaN(n) ? null : n);
  return {
    add(row: TsvRow) {
      const key = row.key(identity);
      const isp = required(row.time(start));
      const period: Period = [
        isp,
        nullable(row.number(mw)),
        nullable(row.number(price)),
        nullable(row.time(updated)),
      ];
      const known = groups.get(key);
      if (known) {
        known.first = Math.min(known.first, isp);
        known.last = Math.max(known.last, isp);
        known.periods.push(period);
        return;
      }
      const contract: Procurement = {
        area: required(row.text(area)),
        instance: required(row.text(instance)),
        delivery_start: nullable(row.time(from)),
        delivery_end: nullable(row.time(to)),
        // Belgian contracts on 3 December 2023 use year one for an unstated procurement time.
        procurement:
          row.text(procurement) === '0001-01-01 00:00:00' ? null : nullable(row.time(procurement)),
        horizon: row.text(horizon) || null,
        reserve_type: row.text(type) || null,
        product: row.text(product) || null,
        source: row.text(source) || null,
        direction: row.text(direction) || null,
        resolution: required(row.text(resolution)),
        currency: row.text(currency) || null,
        price_type: row.text(scheme) || null,
      };
      groups.set(key, { contract, periods: [period], first: isp, last: isp });
    },
    finish() {
      return {
        duplicates: 0,
        write(db: DatabaseSync, fileId: number) {
          const insert =
            db.prepare(`insert into reserve(file_id,area,instance,delivery_start,delivery_end,procurement,
            horizon,reserve_type,product,source,direction,resolution,currency,price_type,first_start,last_start,periods)
            values(:fileId,:area,:instance,:delivery_start,:delivery_end,:procurement,:horizon,:reserve_type,:product,
              :source,:direction,:resolution,:currency,:price_type,:first,:last,:periods)`);
          for (const { contract, first, last, periods } of groups.values()) {
            insert.run({ fileId, ...contract, first, last, periods: JSON.stringify(periods) });
          }
        },
      };
    },
  };
}

/** Reads only matching contracts in the files held for this call. Ties sort by instance for repeatable paging. */
export function readReserves(
  db: DatabaseSync,
  area: Eic,
  span: Span,
  months: readonly string[],
  filters: Partial<
    Record<'reserve_type' | 'direction' | 'product' | 'horizon', string | undefined>
  >,
): ReservePeriod[] {
  if (!months.length) return [];
  const rows = db
    .prepare(`select area, instance, delivery_start, delivery_end, procurement, horizon, reserve_type,
    product, source, direction, resolution, currency, price_type, periods
    from file f join reserve r on r.file_id = f.id
    where f.dataset = 'contracted_reserves' and f.period in (${months.map(() => '?').join(',')})
    and area = ? and first_start < ? and last_start >= ?
    and (? is null or reserve_type = ?) and (? is null or direction = ?)
    and (? is null or product = ?) and (? is null or horizon = ?)
    order by instance`)
    .all(
      ...months,
      area,
      span.to,
      span.from,
      ...[filters.reserve_type, filters.direction, filters.product, filters.horizon].flatMap(
        (value) => [value ?? null, value ?? null],
      ),
    ) as (Procurement & { periods: string })[];
  const result: ReservePeriod[] = [];
  for (const { periods, ...contract } of rows) {
    for (const period of periodsSchema.parse(JSON.parse(periods))) {
      if (period[0] >= span.from && period[0] < span.to) result.push({ contract, period });
    }
  }
  return result.sort((a, b) => a.period[0] - b.period[0]);
}
