/**
 * @fileoverview The output fields the tools share, as shapes to spread into a tool's `output`. `render.ts` knows these
 * names and gives each its place in the text.
 * @module mcp-server/tools/output-schemas
 */

import { z } from '@cyanheads/mcp-ts-core';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';

const outcome = z.enum([
  'complete',
  'partial',
  'not_yet_published',
  'missing_upstream',
  'not_reported',
  'loading',
]);

/** The row's own interval, even when its values came from different grids. */
export const nativeDuration = z
  .number()
  .int()
  .positive()
  .optional()
  .describe('Minutes this row covers after clipping to the window. Only on native interval rows.');

/** A value with the start of the interval that holds it. Build it with `point()`. */
export function pointField(description: string) {
  return z
    .object({
      value: z.number().describe('The value.'),
      start: z.string().describe('Start of the interval that holds it, in local time.'),
    })
    .describe(description);
}

/** What every data tool returns. `buildEnvelope()` fills it. */
export const envelopeFields = {
  outcome: outcome.describe(
    'How much of what was asked for is here. complete: all of it. partial: some is absent, see coverage. not_yet_published: too early. missing_upstream: due, but absent from the platform. not_reported: the area does not publish it. loading: some files are not loaded yet or failed to load; see pending_files and notes, then repeat the same call.',
  ),
  areas: z
    .array(
      z
        .object({
          input: z.string().nullable().describe('The name as given; null when none was.'),
          code: z.string().describe('Code to pass as area.'),
          name: z.string().describe('English name.'),
          eic: z.string().describe('EIC code.'),
          area_type: z
            .enum(['price_zone', 'country', 'control_area', 'scheduling_area'])
            .describe('What the area was read as.'),
          time_zone: z.string().describe('Clock of the dates and local times.'),
        })
        .describe('One area.'),
    )
    .describe('The areas this answer covers.'),
  unresolved: z
    .array(
      z
        .object({
          input: z.string().describe('The name as given.'),
          closest: z.array(z.string()).describe('Up to 3 near names.'),
        })
        .describe('One name.'),
    )
    .describe('Names that matched nothing and are not covered.'),
  pending_files: z
    .array(z.string())
    .describe(
      'Files not loaded yet, such as "generation 2026-03". Repeat the call to continue; for one that failed, notes gives the cause.',
    ),
  notes: z
    .array(z.string())
    .describe('Facts about this answer: how a name was read, a missing series, a stale copy.'),
  source: z
    .object({
      credit: z.string().describe('Credit line to pass on with the data.'),
      datasets: z
        .array(
          z
            .object({
              id: z.string().describe('Dataset id, as in eurogrid_list_reference.'),
              title: z.string().describe('Dataset title.'),
              licence: z
                .enum(['cc_by_4_0', 'platform_terms'])
                .describe('CC BY 4.0, or the terms of the Transparency Platform.'),
              updated: z
                .string()
                .nullable()
                .describe(
                  'When the platform last exported the newest file read; null if none was.',
                ),
              stale_since: z
                .string()
                .optional()
                .describe('Export time of the oldest stored copy that stood in for a newer file.'),
              duplicates_dropped: z
                .number()
                .int()
                .describe('Values in the files read that a later update replaced.'),
            })
            .describe('One dataset.'),
        )
        .describe('The datasets read.'),
    })
    .describe('Where the data comes from.'),
};

/** What a tool that reads time series returns. `buildSeriesEnvelope()` fills it. */
export const seriesEnvelopeFields = {
  ...envelopeFields,
  window: z
    .object({
      from: z.string().describe('Start.'),
      to: z.string().describe('End; a date is included whole.'),
    })
    .describe('The window as read. Pass both back unchanged for the next page.'),
  coverage: z
    .array(
      z
        .object({
          area: z.string().describe('Code of the area or counterpart.'),
          dataset: z.string().describe('Dataset id.'),
          outcome: outcome.describe('As above, for this series.'),
          interval_minutes: z
            .number()
            .int()
            .nullable()
            .describe('Newest published interval length; null when nothing is published.'),
          intervals_expected: z
            .number()
            .int()
            .describe(
              'Intervals in the window. While nothing is published that shows their length, hours are counted, or for daily and weekly data days and weeks.',
            ),
          intervals_present: z.number().int().describe('Those with a value.'),
          newest: z
            .string()
            .nullable()
            .describe(
              'Start of the newest interval with a value in the months read for this answer; null when they hold none.',
            ),
          gaps: z
            .array(
              z
                .object({
                  start: z.string().describe('Start.'),
                  end: z.string().describe('End, not included.'),
                  state: z
                    .enum(['missing', 'not_yet_published'])
                    .describe('missing: it was due. not_yet_published: it is not due yet.'),
                })
                .describe('One gap.'),
            )
            .describe('Stretches without a value.'),
          gaps_total: z
            .number()
            .int()
            .min(1)
            .optional()
            .describe(
              'Total gaps in this series when gaps is cut. Absent when every gap is listed.',
            ),
          may_explain: z
            .array(
              z
                .object({
                  id: z.string().describe('Issue id.'),
                  title: z.string().describe('Title, as the platform wrote it.'),
                  reported: z.string().describe('When it was reported.'),
                  updated: z.string().describe('When it was last updated.'),
                  url: z.string().describe('Link to the issue.'),
                })
                .describe('One issue.'),
            )
            .optional()
            .describe('Announced data problems that may explain a missing gap.'),
        })
        .describe('One series.'),
    )
    .describe('How complete each series is.'),
};

/** The rows of a page and where the next one starts. Spread a `Page` into it. */
export function pagedFields<R extends z.ZodType>(row: R, description: string) {
  return {
    rows: z.array(row).describe(description),
    total_rows: z.number().int().describe('Rows in the whole answer, not only this page.'),
    next_offset: z
      .number()
      .int()
      .optional()
      .describe('offset of the next page; absent on the last one.'),
  };
}

/** The staged table, for tools with a `stage` input. `stageWindow()` returns it. */
export const stagedFields = {
  staged: z
    .object({
      table: z.string().describe('Table name for SQL.'),
      row_count: z.number().int().describe('Rows in the table.'),
      expires_at: z
        .string()
        .describe(
          'When the table is dropped. Each use puts that off, but all staged tables go together some days after the first was made, 7 by default.',
        ),
      next: z.string().describe('Tools that read it.'),
    })
    .optional()
    .describe('The table that stage made.'),
};

/** Outage totals of one fuel, as `outageTotals()` returns them. */
export const fuelTotalSchema = z
  .object({
    fuel: z.string().describe('Fuel.'),
    units: z.number().int().describe('Units with an outage.'),
    units_at_zero: z.number().int().describe('Those with no capacity left at their lowest point.'),
    unavailable_mw: z
      .number()
      .describe('Sum of each unit’s greatest capacity loss, which can occur at different times.'),
    unavailable_mwh: z
      .number()
      .optional()
      .describe('Energy lost inside the window; absent for "now".'),
    installed_mw: z.number().describe('Sum of known ratings for entries with a known loss.'),
    units_without_installed: z
      .number()
      .int()
      .describe(
        'Entries omitted from installed_mw because the rating or loss is unknown. Known unit losses still count when the plant rating is missing at the peak.',
      ),
  })
  .describe('One fuel.');

/** What one unit lost, as `outageTotals()` returns it. */
export const unitLossSchema = z
  .object({
    unit: z.string().describe('Unit or plant name, as filed.'),
    code: z.string().describe('EIC code.'),
    area: z.string().describe('Area code.'),
    fuel: z.string().describe('Fuel.'),
    notices: z
      .number()
      .int()
      .describe('Number of its notices. Those that overlap count separately.'),
    installed_mw: z
      .number()
      .optional()
      .describe(
        'Registered capacity at the first peak loss, or at the first step if loss is zero or unknown.',
      ),
    unavailable_mw: z.number().optional().describe('Greatest capacity loss in the window.'),
    unavailable_mwh: z.number().optional().describe('Energy lost inside the window.'),
    expected_end: z.string().describe('Latest end among its notices.'),
  })
  .describe('One unit.');

/** The `enrichment` of every tool. Set it with `notify()`. */
export const noticeFields = {
  notice: z
    .string()
    .optional()
    .describe(
      'How to go on: more rows, a lowered limit, files still loading, or a filter to relax.',
    ),
};

/** The `enrichmentTrailer` that goes with `noticeFields`: a notice is plain text, and is escaped only where it is Markdown. */
export const noticeTrailer = {
  notice: {
    render: (notice: string | undefined) => `> ${escapeMarkdownInline(notice ?? '')}`,
  },
};

/** `envelopeFields` as returned. */
export type Envelope = z.infer<z.ZodObject<typeof envelopeFields>>;

/** `seriesEnvelopeFields` as returned. */
export type SeriesEnvelope = z.infer<z.ZodObject<typeof seriesEnvelopeFields>>;
