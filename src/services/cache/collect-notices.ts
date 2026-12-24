/**
 * @fileoverview Collects the rows of an outage file into one notice per `InstanceCode`, with the versions that changed something.
 * @module services/cache/collect-notices
 */

import { fuelFromPublished } from '@/data/fuels.js';
import { BAD_ROW, findColumn, required, type TsvRow } from '@/services/cache/tsv.js';
import type { NoticeVersion, Segment, StoredNotice } from '@/services/types.js';

/** A dataset kept as notices. */
export type NoticeDataset =
  | 'generation_outages'
  | 'offshore_grid_outages'
  | 'transmission_asset_outages'
  | 'transmission_outages';

/** Takes rows until `finish()`. */
export interface NoticeCollector {
  /** Throws `BAD_ROW`, keeping nothing of the row, when it can't be placed. */
  add(row: TsvRow): void;
  /** `history` is null when no version differs from the one before it. */
  finish(): (StoredNotice & { history: NoticeVersion[] | null })[];
}

/** The published columns that differ between the outage files. */
interface NoticeSpec {
  area: string;
  areaTypes: string;
  assetCodes: string;
  assetNames: string;
  assetType: string;
  /** Capacity left during a segment. */
  available: string;
  fuel?: string;
  installed?: string;
  /** Absent where `area` can hold both ends of a border, joined by a slash. */
  partner?: { area: string; areaTypes: string };
  type?: string;
}

const ASSET = { assetCodes: 'AssetCode', assetNames: 'AssetName', assetType: 'AssetType' };

const SPECS: Readonly<Record<NoticeDataset, NoticeSpec>> = {
  generation_outages: {
    ...ASSET,
    area: 'AreaCode',
    areaTypes: 'AreaTypeCode',
    available: 'AvailableCapacity[MW]',
    fuel: 'ProductionType',
    type: 'Type',
  },
  transmission_outages: {
    area: 'OutAreaCode',
    areaTypes: 'OutAreaTypeCode',
    partner: { area: 'InAreaCode', areaTypes: 'InAreaTypeCode' },
    assetCodes: 'AssetsCodes',
    assetNames: 'AssetsNames',
    assetType: 'AssetsTypes',
    available: 'NewNTC[MW]',
    type: 'Type',
  },
  transmission_asset_outages: {
    ...ASSET,
    area: 'AreaCodes',
    areaTypes: 'AreaTypeCodes',
    available: 'AvailableCapacity[MW]',
    installed: 'InstalledCapacity[MW]',
    type: 'Type',
  },
  offshore_grid_outages: {
    ...ASSET,
    area: 'AreaCode',
    areaTypes: 'AreaTypeCode',
    available: 'WindPowerFedIn[MW]',
    installed: 'InstalledWindPowerGenerationCapacity[MW]',
  },
};

/** The part of a notice taken from its newest version, apart from what `Version` holds. */
type Header = Pick<
  StoredNotice,
  | 'area'
  | 'areaTypes'
  | 'assetCodes'
  | 'assetNames'
  | 'assetType'
  | 'current'
  | 'fuel'
  | 'installedMw'
  | 'partner'
  | 'partnerTypes'
>;

/** One version as filed. A version is published again as a whole, so all its rows share an update time. */
interface Version extends Omit<NoticeVersion, 'repeats'> {
  updated: number;
}

interface Notice {
  header: Header;
  /** Number of the newest version. */
  newest: number;
  versions: Map<number, Version>;
}

/** Throws a `FormatChangedError` when a column the dataset needs is missing. */
export function collectNotices(dataset: NoticeDataset, columns: string[]): NoticeCollector {
  const spec = SPECS[dataset];
  const at = (name: string) => findColumn(columns, name);
  const instance = at('InstanceCode');
  const version = at('Version');
  const update = at('UpdateTime(UTC)');
  const from = at('StartTimeSeries(UTC)');
  const to = at('EndTimeSeries(UTC)');
  const available = at(spec.available);

  const notices = new Map<string, Notice>();
  const readHeader = headerReader(spec, at);
  const readVersion = versionReader(spec, at);

  return {
    add(row) {
      const id = required(row.text(instance));
      const number = required(row.number(version));
      const updated = row.time(update) || 0;
      const mw = row.number(available);
      const segment: Segment = [
        required(row.time(from)),
        required(row.time(to)),
        Number.isNaN(mw) ? null : mw,
      ];

      const notice = notices.get(id);
      const known = notice?.versions.get(number);
      if (known && known.updated >= updated) {
        if (known.updated === updated) known.segments.push(segment);
        return;
      }
      const filed: Version = { ...readVersion(row), version: number, updated, segments: [segment] };
      if (!notice) {
        const header = readHeader(row);
        notices.set(id, { header, newest: number, versions: new Map([[number, filed]]) });
        return;
      }
      if (number >= notice.newest) {
        notice.header = readHeader(row);
        notice.newest = number;
      }
      notice.versions.set(number, filed);
    },

    finish() {
      return [...notices].map(([id, notice]) => {
        const versions = [...notice.versions.values()].sort((a, b) => a.version - b.version);
        for (const filed of versions) filed.segments = inOrder(filed.segments);
        const history = changesIn(versions);
        const newest = notice.versions.get(notice.newest) as Version;
        return {
          ...notice.header,
          dataset,
          instance: id,
          version: newest.version,
          status: newest.status,
          type: newest.type || null,
          start: newest.start,
          end: newest.end,
          published: newest.published,
          minMw: lowest(newest.segments),
          reason: newest.reason || null,
          comment: newest.comment || null,
          segments: newest.segments,
          history: history.length > 1 ? history : null,
        };
      });
    },
  };
}

function headerReader(spec: NoticeSpec, at: (name: string) => number): (row: TsvRow) => Header {
  const area = at(spec.area);
  const areaTypes = at(spec.areaTypes);
  const partner = spec.partner && at(spec.partner.area);
  const partnerTypes = spec.partner && at(spec.partner.areaTypes);
  const assetCodes = at(spec.assetCodes);
  const assetNames = at(spec.assetNames);
  const assetType = at(spec.assetType);
  const fuel = spec.fuel === undefined ? undefined : at(spec.fuel);
  const installed = spec.installed === undefined ? undefined : at(spec.installed);
  const old = at('OldVersion');

  const areasOf = (row: TsvRow) => {
    if (partner !== undefined && partnerTypes !== undefined) {
      return {
        area: required(row.text(area)),
        areaTypes: row.text(areaTypes) || null,
        partner: required(row.text(partner)),
        partnerTypes: row.text(partnerTypes) || null,
      };
    }
    const codes = row.text(area).split('/').map(required);
    if (codes.length > 2) throw BAD_ROW;
    const types = splitTypes(row.text(areaTypes), codes.length);
    return {
      area: codes[0] as string,
      areaTypes: types[0] ?? null,
      partner: codes[1] ?? null,
      partnerTypes: types[1] ?? null,
    };
  };

  return (row) => {
    const mw = installed === undefined ? Number.NaN : row.number(installed);
    const published = fuel === undefined ? '' : row.text(fuel);
    return {
      ...areasOf(row),
      assetCodes: row.text(assetCodes) || null,
      assetNames: row.text(assetNames) || null,
      assetType: row.text(assetType) || null,
      current: isCurrent(row.text(old)),
      fuel: (fuelFromPublished(published) ?? published) || null,
      installedMw: Number.isNaN(mw) ? null : mw,
    };
  };
}

function versionReader(
  spec: NoticeSpec,
  at: (name: string) => number,
): (row: TsvRow) => Omit<Version, 'segments' | 'updated' | 'version'> {
  const start = at('StartOutage(UTC)');
  const end = at('EndOutage(UTC)');
  const published = at('VersionPublicationTimestamp(UTC)');
  const status = at('Status');
  const type = spec.type === undefined ? undefined : at(spec.type);
  const reason = at('Reason');
  const comment = at('Comment');

  /** One copy of each text: a file repeats a few thousand of them over hundreds of thousands of versions. */
  const texts = new Map<string, string>();
  const shared = (text: string): string => {
    const known = texts.get(text);
    if (known !== undefined) return known;
    texts.set(text, text);
    return text;
  };

  return (row) => ({
    start: required(row.time(start)),
    end: required(row.time(end)),
    published: required(row.time(published)),
    status: shared(row.text(status)),
    type: type === undefined ? '' : shared(row.text(type)),
    reason: shared(row.text(reason)),
    comment: shared(row.text(comment)),
  });
}

/** `OldVersion` says whether a newer version exists, so the newest is current unless it lies in other months (R14). */
function isCurrent(old: string): boolean {
  if (old !== 'true' && old !== 'false') throw BAD_ROW;
  return old === 'false';
}

/**
 * Splits the area types of one or two areas. Those of two run on, as in `BZN/CTA/CTA`, but each area lists its own in
 * alphabetical order, so the second starts where that order breaks. No answer where it could start in two places.
 */
function splitTypes(joined: string, areas: number): string[] {
  if (areas === 1 || joined === '') return joined === '' ? [] : [joined];
  const types = joined.split('/');
  const starts = types.flatMap((type, i) => (i > 0 && type <= (types[i - 1] as string) ? [i] : []));
  const second = starts.length === 0 && types.length === 2 ? 1 : starts[0];
  if (second === undefined || starts.length > 1) return [];
  return [types.slice(0, second).join('/'), types.slice(second).join('/')];
}

/** Segments by start, each once: the generation file repeats some of them many times over. */
function inOrder(segments: Segment[]): Segment[] {
  if (segments.length === 1) return segments;
  return segments
    .sort((a, b) => a[0] - b[0] || a[1] - b[1])
    .filter((segment, i, all) => i === 0 || !isSameSegment(segment, all[i - 1] as Segment));
}

function isSameSegment(a: Segment, b: Segment): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

/** The versions that differ from the one before. In July 2026, 95% of transmission versions repeat it. */
function changesIn(versions: readonly Version[]): NoticeVersion[] {
  const changes: NoticeVersion[] = [];
  let last: NoticeVersion | undefined;
  for (const { updated: _updated, ...version } of versions) {
    if (last && isSameState(version, last)) {
      last.repeats++;
    } else {
      last = { ...version, repeats: 0 };
      changes.push(last);
    }
  }
  return changes;
}

function isSameState(a: Omit<NoticeVersion, 'repeats'>, b: NoticeVersion): boolean {
  return (
    a.status === b.status &&
    a.type === b.type &&
    a.reason === b.reason &&
    a.comment === b.comment &&
    a.start === b.start &&
    a.end === b.end &&
    a.segments.length === b.segments.length &&
    a.segments.every((segment, i) => isSameSegment(segment, b.segments[i] as Segment))
  );
}

function lowest(segments: readonly Segment[]): number | null {
  let min: number | null = null;
  for (const [, , mw] of segments) if (mw !== null && (min === null || mw < min)) min = mw;
  return min;
}
