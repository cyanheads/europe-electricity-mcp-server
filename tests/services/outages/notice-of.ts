/**
 * @fileoverview Outage notices and unit records from the few fields a test is about.
 * @module tests/services/outages/notice-of
 */

import type { Segment, StoredNotice, UnitRecord } from '@/services/types.js';

/** A current, active notice of a French power plant. `minMw`, `start` and `end` follow from the segments. */
export function noticeOf(
  own: Partial<StoredNotice> & { instance: string; segments: Segment[] },
): StoredNotice {
  return {
    area: '10YFR-RTE------C',
    areaTypes: null,
    assetCodes: 'UNIT-A',
    assetNames: 'Unit A',
    assetType: null,
    comment: null,
    current: true,
    dataset: 'generation_outages',
    end: Math.max(...own.segments.map(([, end]) => end)),
    fuel: 'gas',
    installedMw: null,
    minMw: Math.min(...own.segments.map(([, , mw]) => mw ?? Number.POSITIVE_INFINITY)),
    partner: null,
    partnerTypes: null,
    published: null,
    reason: null,
    start: Math.min(...own.segments.map(([start]) => start)),
    status: 'Active',
    type: 'Planned',
    version: 1,
    ...own,
  };
}

/** A commissioned French unit that has always been registered. */
export function unitOf(own: Partial<UnitRecord> & { unitCode: string }): UnitRecord {
  return {
    area: '10YFR-RTE------C',
    areaTypes: 'BZN',
    fuel: 'gas',
    location: null,
    plantCode: null,
    plantMw: null,
    plantName: null,
    status: 'COMMISSIONED',
    unitMw: null,
    unitName: null,
    validFrom: 0,
    validTo: null,
    voltageKv: null,
    ...own,
  };
}
