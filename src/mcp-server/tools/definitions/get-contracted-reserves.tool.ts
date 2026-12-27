/**
 * @fileoverview eurogrid_get_contracted_reserves: capacity and payment per procurement and settlement period.
 * @module mcp-server/tools/definitions/get-contracted-reserves
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { DATASETS } from '@/data/datasets.js';
import { countLimit } from '@/mcp-server/tools/count-limit.js';
import { buildEnvelope, loadingNotice, notify, utcDate } from '@/mcp-server/tools/envelope.js';
import {
  AREA_ERRORS,
  LOAD_ERRORS,
  STAGING_ERRORS,
  WINDOW_ERRORS,
} from '@/mcp-server/tools/errors.js';
import {
  AREAS_ALIASES,
  areasInput,
  offsetInput,
  optionalChoiceInput,
  resolveAreaInput,
  stageInput,
  WINDOW_ALIASES,
  windowInputs,
} from '@/mcp-server/tools/inputs.js';
import {
  envelopeFields,
  noticeFields,
  noticeTrailer,
  pagedFields,
  seriesEnvelopeFields,
  stagedFields,
} from '@/mcp-server/tools/output-schemas.js';
import { pageNotice, pageOfSources, type RowSource, reported } from '@/mcp-server/tools/page.js';
import { formatAnswer } from '@/mcp-server/tools/render.js';
import { checkStaging, stageWindow } from '@/mcp-server/tools/staging.js';
import { clipSpan, spanOver, windowBounds } from '@/mcp-server/tools/windows.js';
import { getServices } from '@/services/app-services.js';
import type { EnsureResult } from '@/services/cache/loader.js';
import { type ReservePeriod, readReserves } from '@/services/cache/reserves.js';
import { withFiles } from '@/services/cache/serve-call.js';
import { overallOutcome } from '@/services/series/coverage.js';
import { eachSlice } from '@/services/series/slices.js';
import { monthsOf, parseWindow } from '@/services/time/window.js';
import { bucketEnd, bucketStart, formatLocal } from '@/services/time/zones.js';
import type { AreaRecord, Outcome, Span } from '@/services/types.js';

const DATASET = 'contracted_reserves';
const USE = 'reserve';
const MAX_DAYS = 31;
const LIMIT = countLimit({ default: 100, cap: 2000 });

const rowSchema = z
  .object({
    area: z.string().describe('Scheduling area code.'),
    start: z.string().describe('Settlement period start in local time.'),
    duration: z
      .string()
      .describe('Published ISO 8601 settlement period length, such as PT15M or P1M.'),
    instance: z.string().describe('Procurement instance code. Several can share a start.'),
    delivery_start: z.string().optional().describe('Local start of contracted delivery.'),
    delivery_end: z.string().optional().describe('Local end of contracted delivery, excluded.'),
    procurement: z.string().optional().describe('Local time of procurement, where known.'),
    horizon: z.string().optional().describe('Procurement horizon as published.'),
    reserve_type: z.string().optional().describe('Reserve type as published.'),
    product: z.string().optional().describe('Product type as published.'),
    source: z
      .string()
      .optional()
      .describe('Generation, Load or Mixed. Mixed can include an unknown source.'),
    direction: z
      .string()
      .optional()
      .describe('Up, Down or Symmetric. One symmetric payment covers both directions.'),
    contracted_mw: z.number().optional().describe('Capacity contracted for this period in MW.'),
    price_per_mw_per_isp: z
      .number()
      .optional()
      .describe('Capacity payment per MW for this settlement period, in the stated currency.'),
    currency: z.string().optional().describe('Published currency, never converted.'),
    price_type: z
      .string()
      .optional()
      .describe('Average for pay-as-bid, Marginal for marginal pricing.'),
    updated: z.string().optional().describe('Local time of the publication update.'),
  })
  .describe('One procurement in one imbalance settlement period (ISP).');
type Row = z.infer<typeof rowSchema>;

const coverageSchema = z
  .object({
    area: z.string().describe('Area code.'),
    dataset: z.literal(DATASET).describe('Dataset id.'),
    outcome: envelopeFields.outcome.describe(
      'Coverage of the matching publications and files for this area.',
    ),
    matched: z.number().int().describe('Matching procurement periods in loaded files.'),
    with_volume: z.number().int().describe('Matching periods with published MW.'),
    with_price: z.number().int().describe('Matching periods with a published price.'),
  })
  .describe(
    'Counts over the full window, before paging. There is no fixed number of procurements per interval.',
  );

export const getContractedReserves = tool('eurogrid_get_contracted_reserves', {
  title: 'eurogrid_get_contracted_reserves',
  description:
    'Get contracted balancing capacity and its price per MW per settlement period. Select by settlement start. Each procurement stays separate, including symmetric awards. For imbalance settlement use eurogrid_get_imbalance_prices. Excludes activated energy and individual bids.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    areas: areasInput(
      'Countries include their scheduling areas. Use SCA|SE or an EIC for a specific area. Omit for all areas with reserve filings.',
    ),
    ...windowInputs({
      clock: 'each scheduling area’s local time',
      defaultWindow: 'today',
      openEnd: 'runs to now, or through the day or month named if it starts in the future',
      maxDays: MAX_DAYS,
    }),
    reserve_type: optionalChoiceInput(
      ['FCR', 'aFRR', 'mFRR', 'RR'],
      'Frequency containment, automatic or manual frequency restoration, or replacement reserves. Omit for all.',
    ),
    direction: optionalChoiceInput(
      ['Up', 'Down', 'Symmetric'],
      'Published direction. Up and Down each exclude Symmetric. Omit for all.',
    ),
    product: optionalChoiceInput(
      ['Local', 'Standard', 'Specific', 'Not Specified'],
      'Published product type. Omit for all.',
    ),
    horizon: optionalChoiceInput(
      [
        'Hourly',
        'Intraday',
        'Daily',
        'Weekly',
        'Monthly',
        'Quarterly',
        'Semestrial',
        'Yearly',
        'Multiple year',
        'Long term',
        'Not Specified',
      ],
      'Procurement horizon, independent of the settlement period length. Omit for all.',
    ),
    limit: LIMIT.schema,
    offset: offsetInput,
    stage: stageInput,
  }),
  inputAliases: {
    ...AREAS_ALIASES,
    ...WINDOW_ALIASES,
    type: 'reserve_type',
    time_horizon: 'horizon',
    type_of_product: 'product',
  },
  output: z.object({
    ...envelopeFields,
    window: seriesEnvelopeFields.window,
    coverage: z
      .array(coverageSchema)
      .describe(
        'Matching rows by area. A missing publication cannot establish whether a procurement took place.',
      ),
    ...pagedFields(
      rowSchema,
      'Settlement periods by start, area in request order, then procurement instance.',
    ),
    ...stagedFields,
  }),
  enrichment: noticeFields,
  enrichmentTrailer: noticeTrailer,
  errors: [...AREA_ERRORS, ...WINDOW_ERRORS, ...LOAD_ERRORS, ...STAGING_ERRORS],
  async handler(input, ctx) {
    checkStaging(input.stage);
    const { limit, notice: lowered } = LIMIT.apply(input.limit);
    const now = getServices().now();
    const options = { use: USE, dataset: DATASET } as const;
    const named = resolveAreaInput(input.areas, options);
    const windows = new Map<string, Span>();
    for (const {
      record: { timeZone: zone },
    } of named.areas) {
      if (windows.has(zone)) continue;
      windows.set(
        zone,
        parseWindow(input, { zone, now, newestEnd: now, maxDays: MAX_DAYS }) ?? {
          from: bucketStart(now, 'day', zone),
          to: bucketEnd(now, 'day', zone),
        },
      );
    }
    const span = spanOver([...windows.values()]);
    const resolution = resolveAreaInput(input.areas, { ...options, window: span });
    const files = monthsOf(span).map((period) => ({ dataset: DATASET, period }) as const);
    const { ensured, parts } = await withFiles(ctx, files, async (ensured, read) => ({
      ensured,
      parts: await eachSlice(resolution.areas, ctx.signal, ({ record, span: valid }) => {
        const areaSpan = clipSpan(windows.get(record.timeZone) as Span, valid);
        const months = monthsOf(areaSpan);
        const ready = ensured.ready.flatMap(({ file }) =>
          months.includes(file.period) ? file.period : [],
        );
        const rows = read((db) => readReserves(db, record.eic, areaSpan, ready, input));
        return {
          source: sourceOf(rows, record),
          coverage: coverageOf(rows, record, months, ensured, now),
        };
      }),
    }));
    const sources = parts.map(({ source }) => source);
    const coverage = parts.map((part) => part.coverage);
    const envelope = {
      ...buildEnvelope({
        ensured: [ensured],
        resolution,
        use: USE,
        outcome: overallOutcome(coverage),
        notes: [
          ...ensured.absent.flatMap(({ period }) =>
            period < DATASETS[DATASET].firstPeriod
              ? []
              : [
                  `The platform has no contracted reserve file for ${period}. Whether capacity was procured there is unknown.`,
                ],
          ),
          ...(coverage.some((row) => row.outcome === 'not_reported')
            ? [
                'For scheduling areas with reserve filings, call eurogrid_list_reference with topic "areas" and filter "contracted_reserves".',
              ]
            : []),
        ],
      }),
      window: windowBounds(input, windows),
      coverage,
    };
    const page = await pageOfSources(sources, input.offset, limit, ctx.signal);
    const { notice: unstaged, ...staged } = await stageWindow(ctx, {
      tool: 'eurogrid_get_contracted_reserves',
      input,
      envelope,
      sources,
      columns: {
        area: 'VARCHAR',
        duration: 'VARCHAR',
        instance: 'VARCHAR',
        delivery_start: 'VARCHAR',
        delivery_end: 'VARCHAR',
        procurement: 'VARCHAR',
        horizon: 'VARCHAR',
        reserve_type: 'VARCHAR',
        product: 'VARCHAR',
        source: 'VARCHAR',
        direction: 'VARCHAR',
        contracted_mw: 'DOUBLE',
        price_per_mw_per_isp: 'DOUBLE',
        currency: 'VARCHAR',
        price_type: 'VARCHAR',
        updated: 'VARCHAR',
      },
    });
    notify(
      ctx,
      loadingNotice(envelope),
      lowered,
      pageNotice(page, input.offset, envelope.window),
      unstaged,
      page.total_rows === 0 && envelope.outcome !== 'loading'
        ? 'No matching periods in the files read. Try another date, scheduling area or a broader filter.'
        : undefined,
    );
    return { ...envelope, ...page, ...staged };
  },
  format: (result) => formatAnswer(result),
});

function coverageOf(
  rows: ReservePeriod[],
  area: AreaRecord,
  months: string[],
  ensured: EnsureResult,
  now: number,
): z.infer<typeof coverageSchema> {
  let with_volume = 0;
  let with_price = 0;
  for (const {
    period: [, mw, price],
  } of rows) {
    if (mw !== null) with_volume++;
    if (price !== null) with_price++;
  }
  const absent = ensured.absent.filter(({ period }) => months.includes(period));
  const outcome = (): Outcome => {
    if (
      [...ensured.pending, ...ensured.failed.map(({ file }) => file)].some(({ period }) =>
        months.includes(period),
      )
    )
      return 'loading';
    if (!rows.length && !area.reports.includes(DATASET)) return 'not_reported';
    if (absent.length === months.length) {
      if (months.every((period) => period < DATASETS[DATASET].firstPeriod)) return 'not_reported';
      return months.every((period) => period > utcDate(now).slice(0, 7))
        ? 'not_yet_published'
        : 'missing_upstream';
    }
    if (absent.length || with_volume < rows.length || with_price < rows.length) return 'partial';
    return 'complete';
  };
  return {
    area: area.code,
    dataset: DATASET,
    outcome: outcome(),
    matched: rows.length,
    with_volume,
    with_price,
  };
}

function sourceOf(
  rows: ReservePeriod[],
  { code: area, timeZone: zone }: AreaRecord,
): RowSource<Row> {
  const time = (at: number | null) => (at === null ? undefined : formatLocal(at, zone));
  return {
    start: Float64Array.from(rows, ({ period }) => period[0]),
    has: () => true,
    row(i) {
      const {
        contract,
        period: [start, mw, price, updated],
      } = rows[i] as ReservePeriod;
      return {
        area,
        start: formatLocal(start, zone),
        duration: contract.resolution,
        instance: contract.instance,
        ...reported({
          delivery_start: time(contract.delivery_start),
          delivery_end: time(contract.delivery_end),
          procurement: time(contract.procurement),
          horizon: contract.horizon ?? undefined,
          reserve_type: contract.reserve_type ?? undefined,
          product: contract.product ?? undefined,
          source: contract.source ?? undefined,
          direction: contract.direction ?? undefined,
          contracted_mw: mw ?? undefined,
          price_per_mw_per_isp: price ?? undefined,
          currency: contract.currency ?? undefined,
          price_type: contract.price_type ?? undefined,
          updated: time(updated),
        }),
      };
    },
  };
}
