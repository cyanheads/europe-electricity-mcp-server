/**
 * @fileoverview What becomes of the rows of an outage file: loaded from published text and read back from the cache.
 * @module tests/services/cache/collect-notices.test
 */

import { describe, expect, it } from 'vitest';
import type { NoticeDataset } from '@/services/cache/collect-notices.js';
import { readNotices, readVersions } from '@/services/cache/reader.js';
import { loadRows } from '../../helpers/load-text.js';
import type { PublishedRow } from '../../helpers/published-files.js';
import { utc } from '../../helpers/stored-values.js';
import { useTempDir } from '../../helpers/temp-dir.js';

const dir = useTempDir();
const JULY = { from: utc('2026-07-01'), to: utc('2026-08-01') };

/** Loads the rows as the July 2026 file, and returns its notices, inactive and superseded ones included. */
async function load(dataset: NoticeDataset, rows: readonly PublishedRow[]) {
  return await loadRows(dir(), { dataset, period: '2026-07' }, rows, (db, { badRows }) => {
    const month = '2026-07';
    const notices = readNotices(db, {
      dataset,
      month,
      span: JULY,
      inactive: true,
      superseded: true,
    });
    const versions = readVersions(
      db,
      dataset,
      [month],
      notices.map(({ instance }) => instance),
    );
    return { badRows, notices, versions };
  });
}

/** One row with the columns every outage file has: version 1, 7 July 10:00 to 9 July 18:00, in one segment. */
function row(more: PublishedRow = {}): PublishedRow {
  return {
    InstanceCode: 'NOTICE-1',
    Version: 1,
    OldVersion: 'false',
    'StartOutage(UTC)': '2026-07-07 10:00:00',
    'EndOutage(UTC)': '2026-07-09 18:00:00',
    'StartTimeSeries(UTC)': '2026-07-07 10:00:00',
    'EndTimeSeries(UTC)': '2026-07-09 18:00:00',
    Status: 'Active',
    'VersionPublicationTimestamp(UTC)': '2026-07-01 08:00:00.362',
    'UpdateTime(UTC)': '2026-07-02 06:38:05.814168',
    ...more,
  };
}

const UNIT = { AreaCode: 'ZONE-1', AreaTypeCode: 'BZN/CTA', Type: 'Planned' };
const unitRow = (more: PublishedRow = {}) =>
  row({ ...UNIT, 'AvailableCapacity[MW]': 220, ...more });
const segment = (from: string, to: string, mw: number | string) => ({
  'StartTimeSeries(UTC)': `${from}:00`,
  'EndTimeSeries(UTC)': `${to}:00`,
  'AvailableCapacity[MW]': mw,
});

const COMMON = {
  instance: 'NOTICE-1',
  version: 1,
  current: true,
  status: 'Active',
  start: utc('2026-07-07 10:00'),
  end: utc('2026-07-09 18:00'),
  published: utc('2026-07-01 08:00'),
  reason: 'Failure',
  comment: 'river "low"',
};

describe('what each file holds', () => {
  const ASSET = { AssetCode: 'ASSET-1', AssetName: 'Block 1', AssetType: 'GENERATION' };
  const TEXTS = { Reason: 'Failure', Comment: 'river "low"' };
  const stored = { assetCodes: 'ASSET-1', assetNames: 'Block 1', assetType: 'GENERATION' };

  it.each<[NoticeDataset, PublishedRow, Record<string, unknown>]>([
    [
      'generation_outages',
      { ...UNIT, ...ASSET, ...TEXTS, ProductionType: 'Fossil Gas', 'AvailableCapacity[MW]': 220 },
      {
        ...stored,
        area: 'ZONE-1',
        areaTypes: 'BZN/CTA',
        partner: null,
        partnerTypes: null,
        type: 'Planned',
        fuel: 'gas',
        installedMw: null,
        minMw: 220,
      },
    ],
    [
      'transmission_outages',
      {
        ...TEXTS,
        Type: 'Forced',
        OutAreaCode: 'OUT-1',
        OutAreaTypeCode: 'BZN',
        InAreaCode: 'IN-1',
        InAreaTypeCode: 'CTA',
        AssetsCodes: 'LINE-1/LINE-2',
        AssetsNames: 'Line 1/Line 2',
        AssetsTypes: 'AC Link/AC Link',
        'NewNTC[MW]': 624,
      },
      {
        assetCodes: 'LINE-1/LINE-2',
        assetNames: 'Line 1/Line 2',
        assetType: 'AC Link/AC Link',
        area: 'OUT-1',
        areaTypes: 'BZN',
        partner: 'IN-1',
        partnerTypes: 'CTA',
        type: 'Forced',
        fuel: null,
        installedMw: null,
        minMw: 624,
      },
    ],
    [
      'transmission_asset_outages',
      {
        ...ASSET,
        ...TEXTS,
        Type: 'Planned',
        AreaCodes: 'ONE/TWO',
        AreaTypeCodes: 'BZN/CTA/CTA',
        'InstalledCapacity[MW]': 900,
        'AvailableCapacity[MW]': 300,
      },
      {
        ...stored,
        area: 'ONE',
        areaTypes: 'BZN/CTA',
        partner: 'TWO',
        partnerTypes: 'CTA',
        type: 'Planned',
        fuel: null,
        installedMw: 900,
        minMw: 300,
      },
    ],
    [
      'offshore_grid_outages',
      {
        ...ASSET,
        ...TEXTS,
        AreaCode: 'ZONE-1',
        AreaTypeCode: 'BZN',
        'WindPowerFedIn[MW]': 12.5,
        'InstalledWindPowerGenerationCapacity[MW]': 211.2,
      },
      {
        ...stored,
        area: 'ZONE-1',
        areaTypes: 'BZN',
        partner: null,
        partnerTypes: null,
        type: null,
        fuel: null,
        installedMw: 211.2,
        minMw: 12.5,
      },
    ],
  ])('files every column of %s under its own name', async (dataset, published, expected) => {
    const { badRows, notices, versions } = await load(dataset, [row(published)]);
    expect(badRows).toBe(0);
    expect(notices).toEqual([
      {
        ...COMMON,
        ...expected,
        dataset,
        segments: [[COMMON.start, COMMON.end, expected.minMw]],
      },
    ]);
    expect(versions.size).toBe(0);
  });

  it('leaves blank what is blank, an unpublished capacity above all', async () => {
    const { notices } = await load('generation_outages', [
      unitRow({ 'AvailableCapacity[MW]': ' ', AreaTypeCode: '', Type: '' }),
    ]);
    expect(notices).toMatchObject([
      {
        areaTypes: null,
        assetCodes: null,
        assetNames: null,
        assetType: null,
        comment: null,
        fuel: null,
        minMw: null,
        reason: null,
        segments: [[COMMON.start, COMMON.end, null]],
        type: null,
      },
    ]);
  });
});

describe('segments', () => {
  const [A, B, C, D] = [
    '2026-07-07 10:00',
    '2026-07-08 00:00',
    '2026-07-08 06:00',
    '2026-07-09 18:00',
  ];
  const parts = [
    unitRow(segment(B, C, '')),
    unitRow(segment(A, B, 0)),
    unitRow(segment(C, D, 150)),
    unitRow(segment(A, B, 0)),
    unitRow(segment(A, B, 40)),
  ];

  it('come in order of time, a repeated one once, and a second value for the same time kept', async () => {
    const { notices } = await load('generation_outages', parts);
    expect(notices).toMatchObject([
      {
        minMw: 0,
        segments: [
          [utc(A), utc(B), 0],
          [utc(A), utc(B), 40],
          [utc(B), utc(C), null],
          [utc(C), utc(D), 150],
        ],
      },
    ]);
  });
});

describe('versions', () => {
  const v1 = unitRow({ Version: 1, OldVersion: 'true', Comment: 'first' });
  const v2 = unitRow({ Version: 2, OldVersion: 'true', Comment: 'first' });
  const v10 = unitRow({
    Version: 10,
    Comment: 'last',
    Status: 'Withdrawn',
    AssetName: 'Renamed',
    'AvailableCapacity[MW]': 100,
    'EndOutage(UTC)': '2026-07-10 00:00:00',
    'VersionPublicationTimestamp(UTC)': '2026-07-05 09:00:00',
  });

  it.each([
    ['in order', [v1, v2, v10]],
    ['newest first', [v10, v2, v1]],
    ['mixed', [v2, v10, v1]],
  ])(
    'give a notice the fields of the highest number, not the last in the file: %s',
    async (_name, rows) => {
      const { notices, versions } = await load('generation_outages', rows);
      expect(notices).toMatchObject([
        {
          version: 10,
          current: true,
          status: 'Withdrawn',
          assetNames: 'Renamed',
          end: utc('2026-07-10'),
          published: utc('2026-07-05 09:00'),
          minMw: 100,
          segments: [[COMMON.start, COMMON.end, 100]],
        },
      ]);
      expect(versions.get('NOTICE-1')).toEqual([
        {
          version: 1,
          repeats: 1,
          status: 'Active',
          type: 'Planned',
          reason: '',
          comment: 'first',
          start: COMMON.start,
          end: COMMON.end,
          published: COMMON.published,
          segments: [[COMMON.start, COMMON.end, 220]],
        },
        expect.objectContaining({ version: 10, repeats: 0, comment: 'last' }),
      ]);
    },
  );

  it.each<[string, PublishedRow]>([
    ['status', { Status: 'Cancelled' }],
    ['type', { Type: 'Forced' }],
    ['reason', { Reason: 'Other' }],
    ['comment', { Comment: 'more' }],
    ['start', { 'StartOutage(UTC)': '2026-07-07 09:00:00' }],
    ['end', { 'EndOutage(UTC)': '2026-07-09 19:00:00' }],
    ['capacity', { 'AvailableCapacity[MW]': 219 }],
    ['segment', { 'EndTimeSeries(UTC)': '2026-07-09 17:00:00' }],
  ])('are kept apart by a change of %s', async (_field, change) => {
    const { versions } = await load('generation_outages', [
      unitRow({ OldVersion: 'true' }),
      unitRow({ Version: 2, ...change }),
    ]);
    expect(versions.get('NOTICE-1')).toMatchObject([
      { version: 1, repeats: 0 },
      { version: 2, repeats: 0 },
    ]);
  });

  it('are kept apart when the later one has lost its last segment', async () => {
    const [A, B, C] = ['2026-07-07 10:00', '2026-07-08 00:00', '2026-07-09 18:00'];
    const { versions } = await load('generation_outages', [
      unitRow({ OldVersion: 'true', ...segment(A, C, 1) }),
      unitRow({ OldVersion: 'true', ...segment(A, B, 1) }),
      unitRow({ Version: 2, ...segment(A, B, 1) }),
    ]);
    expect(versions.get('NOTICE-1')?.map(({ segments }) => segments)).toEqual([
      [
        [utc(A), utc(B), 1],
        [utc(A), utc(C), 1],
      ],
      [[utc(A), utc(B), 1]],
    ]);
  });

  it('that say the same leave no history, however late they were published', async () => {
    const { notices, versions } = await load('generation_outages', [
      unitRow({ OldVersion: 'true' }),
      unitRow({ Version: 2, 'VersionPublicationTimestamp(UTC)': '2026-07-06 00:00:00' }),
    ]);
    expect(notices).toMatchObject([{ version: 2 }]);
    expect(versions.size).toBe(0);
  });

  it('published again replace the earlier copy as a whole, whichever comes first', async () => {
    const [A, B, C] = ['2026-07-07 10:00', '2026-07-08 00:00', '2026-07-09 18:00'];
    const earlier = [
      unitRow({ ...segment(A, B, 1), Comment: 'earlier' }),
      unitRow({ ...segment(B, C, 2), Comment: 'earlier' }),
    ];
    const later = unitRow({
      ...segment(A, C, 3),
      Comment: 'later',
      'UpdateTime(UTC)': '2026-07-02 06:38:06',
    });
    for (const rows of [
      [...earlier, later],
      [later, ...earlier],
    ]) {
      const { notices } = await load('generation_outages', rows);
      expect(notices).toMatchObject([{ comment: 'later', segments: [[utc(A), utc(C), 3]] }]);
    }
  });

  it('mark a notice as superseded when its newest one here is an old version', async () => {
    const { notices } = await load('generation_outages', [v1, v2]);
    expect(notices).toMatchObject([{ version: 2, current: false }]);
  });
});

describe('the areas of a grid asset', () => {
  it.each<[string, string, (string | null)[]]>([
    ['ONE', 'BZN/CTA', ['ONE', 'BZN/CTA', null, null]],
    ['ONE', '', ['ONE', null, null, null]],
    ['ONE/TWO', 'BZN/BZN', ['ONE', 'BZN', 'TWO', 'BZN']],
    ['ONE/TWO', 'BZN/CTA', ['ONE', 'BZN', 'TWO', 'CTA']],
    ['ONE/TWO', 'CTA/BZN/CTA', ['ONE', 'CTA', 'TWO', 'BZN/CTA']],
    ['ONE/TWO', 'BZN/CTA/BZN/CTA', ['ONE', 'BZN/CTA', 'TWO', 'BZN/CTA']],
    ['ONE/TWO', 'BZN/CTA/CTY/BZN', ['ONE', 'BZN/CTA/CTY', 'TWO', 'BZN']],
    // The second area can start at either of the last two.
    ['ONE/TWO', 'BZN/CTA/CTY', ['ONE', null, 'TWO', null]],
    ['ONE/TWO', 'CTY/CTA/BZN', ['ONE', null, 'TWO', null]],
    ['ONE/TWO', '', ['ONE', null, 'TWO', null]],
  ])('%s with the types %j', async (AreaCodes, AreaTypeCodes, expected) => {
    const { notices } = await load('transmission_asset_outages', [
      row({ AreaCodes, AreaTypeCodes }),
    ]);
    const [notice] = notices;
    expect([notice?.area, notice?.areaTypes, notice?.partner, notice?.partnerTypes]).toEqual(
      expected,
    );
  });
});

describe('rows that make no sense', () => {
  it.each<[string, PublishedRow]>([
    ['no instance code', { InstanceCode: '' }],
    ['no version', { Version: '' }],
    ['no start of its segment', { 'StartTimeSeries(UTC)': '' }],
    ['no end of its segment', { 'EndTimeSeries(UTC)': '' }],
    ['no start', { 'StartOutage(UTC)': '' }],
    ['no end', { 'EndOutage(UTC)': '' }],
    ['no publication time', { 'VersionPublicationTimestamp(UTC)': '' }],
    ['no area', { AreaCode: '' }],
    ['no word on whether it is old', { OldVersion: '' }],
    ['a tab inside its comment', { Comment: 'off\tline' }],
  ])('are counted when they have %s, and leave the notice as it was', async (_name, broken) => {
    const { badRows, notices } = await load('generation_outages', [
      unitRow({ Comment: 'good' }),
      unitRow({ Version: 2, Comment: 'bad', ...broken }),
    ]);
    expect(badRows).toBe(1);
    expect(notices).toMatchObject([{ version: 1, comment: 'good' }]);
  });

  it('are counted when they name three areas', async () => {
    const good = row({ AreaCodes: 'ONE/TWO', AreaTypeCodes: 'BZN/BZN' });
    const { badRows, notices } = await load('transmission_asset_outages', [
      good,
      { ...good, InstanceCode: 'NOTICE-2', AreaCodes: 'ONE/TWO/THREE' },
    ]);
    expect(badRows).toBe(1);
    expect(notices.map(({ instance }) => instance)).toEqual(['NOTICE-1']);
  });
});
