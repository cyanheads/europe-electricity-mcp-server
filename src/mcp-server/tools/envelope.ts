/**
 * @fileoverview Builds the part every data tool's answer has in common: outcome, areas, notes, coverage and source.
 * @module mcp-server/tools/envelope
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { DATASETS } from '@/data/datasets.js';
import { explainGaps, hasMissingGap } from '@/mcp-server/tools/explain-gaps.js';
import type { Envelope, SeriesEnvelope } from '@/mcp-server/tools/output-schemas.js';
import { clockOf, isUnsettled } from '@/mcp-server/tools/windows.js';
import type { EnsureResult } from '@/services/cache/loader.js';
import { overallOutcome } from '@/services/series/coverage.js';
import { formatLocal } from '@/services/time/zones.js';
import type {
  AreaRecord,
  AreaResolution,
  AreaType,
  AreaUse,
  CoverageEntry,
  DatasetId,
  FileKey,
  Outcome,
  Point,
} from '@/services/types.js';

const CREDIT = 'Source: ENTSO-E Transparency Platform';
/** Default gap budget shared across coverage entries that have gaps. */
const DEFAULT_GAP_BUDGET = 100;
/** Floor per gapped entry under default sharing so each patchy series shows its earliest holes. */
const MIN_GAPS_PER_ENTRY = 3;

/** What the answers call each area type. */
export const AREA_TYPES = {
  BZN: 'price_zone',
  CTY: 'country',
  CTA: 'control_area',
  SCA: 'scheduling_area',
} as const;

/** What both envelopes are made of. */
export interface AnswerParts {
  /** The `ensured` of every `withFiles()` whose data is in the answer. A file in several counts once. */
  ensured: readonly EnsureResult[];
  /** The tool's own notes, in plain text. Those of the areas and files are added. */
  notes?: readonly string[];
  resolution: AreaResolution;
  /** The use the areas were resolved for. France is a country and a price zone, and this says which one was read. */
  use: AreaUse;
}

/** Coverage of one series, with the area it belongs to and the clock to state its times in. */
export interface AreaCoverage {
  /** For a border the counterpart, for a unit the area it is in. */
  area: AreaRecord;
  entry: CoverageEntry;
  priceMarket?: 'day_ahead' | 'intraday';
  zone: string;
}

/**
 * The envelope of a tool without coverage. `outcome` holds unless a file is pending, which makes it `loading`. Files that
 * failed count as pending, each with a note giving the cause, and so does a stored copy that stands in for a newer file.
 */
export function buildEnvelope({
  ensured,
  notes = [],
  outcome,
  resolution,
  use,
}: AnswerParts & { outcome: Outcome }): Envelope {
  const files = settle(ensured);
  const pending = files.flatMap(({ file, state }) =>
    state.kind === 'pending' || state.kind === 'failed' ? `${file.dataset} ${file.period}` : [],
  );
  return {
    outcome: pending.length > 0 ? 'loading' : outcome,
    areas: resolution.areas.map(({ input, record }) => ({
      input,
      code: record.code,
      name: record.name,
      eic: record.eic,
      area_type: AREA_TYPES[typeReadAs(record, use)],
      time_zone: clockOf(record, use),
    })),
    unresolved: resolution.unresolved,
    pending_files: pending,
    notes: [...new Set([...resolution.notes, ...notes, ...fileNotes(files)])],
    source: { credit: CREDIT, datasets: datasetsOf(files) },
  };
}

/**
 * The envelope of a tool that reads time series: the outcome follows from `coverage`, and a missing gap brings the
 * platform's announced problems with it. `defaulted` says that the window ends at the newest published interval, so an area
 * without one gets a note to ask for an earlier window. `searched` has the files that interval was looked up in: the window
 * can end before what one of them, still loading, will hold. Datasets that are only read beside them, such as the forecast
 * of a load, don't bring that note: the area has recent values without them, and its coverage entry says what is absent.
 */
export async function buildSeriesEnvelope(
  ctx: Context,
  parts: AnswerParts & {
    coverage: readonly AreaCoverage[];
    defaulted: boolean;
    /** Gaps to list per coverage entry: a number caps each entry, `'all'` leaves gaps uncut, undefined uses default sharing. */
    gapsLimit?: number | 'all' | undefined;
    searched: readonly EnsureResult[];
    window: { from: string; to: string };
  },
): Promise<SeriesEnvelope> {
  const { coverage, notes = [], searched, window } = parts;
  const entries = coverage.map(({ entry }) => entry);
  const explained = hasMissingGap(entries) ? await explainGaps(ctx, coverage) : undefined;
  const decisive = new Set(
    searched
      .flatMap(({ absent, ready }) => [...absent, ...ready.map(({ file }) => file)])
      .map(({ dataset }) => dataset),
  );
  const silent =
    parts.defaulted && !searched.some(isUnsettled)
      ? entries.filter(
          ({ dataset, newest, outcome }) =>
            decisive.has(dataset) &&
            newest === null &&
            outcome !== 'loading' &&
            outcome !== 'not_reported',
        )
      : [];
  const envelope = buildEnvelope({
    ...parts,
    // What a later read found of a file holds.
    ensured: [...searched, ...parts.ensured],
    outcome: entries.length > 0 ? overallOutcome(entries) : 'not_reported',
    notes: [
      ...notes,
      ...unpublishedNotes(coverage, parts.resolution),
      ...(silent.length > 0
        ? [
            `Nothing recent is published for ${[...new Set(silent.map((entry) => entry.area))].join(', ')}. Ask for an earlier time.`,
          ]
        : []),
      ...(explained?.notes ?? []),
    ],
  });
  const cap = gapCap(entries, parts.gapsLimit);
  return {
    ...envelope,
    window,
    coverage: coverage.map(({ entry, zone }, i) => {
      const issues = explained?.issues[i] ?? [];
      const isCut = cap !== undefined && entry.gaps.length > cap;
      const listed = isCut ? entry.gaps.slice(0, cap) : entry.gaps;
      return {
        area: entry.area,
        dataset: entry.dataset,
        outcome: entry.outcome,
        interval_minutes: entry.intervalMinutes,
        intervals_expected: entry.expected,
        intervals_present: entry.present,
        newest: entry.newest === null ? null : formatLocal(entry.newest, zone),
        gaps: listed.map(({ span, state }) => ({
          start: formatLocal(span.from, zone),
          end: formatLocal(span.to, zone),
          state,
        })),
        ...(isCut && { gaps_total: entry.gaps.length }),
        ...(issues.length > 0 && {
          may_explain: issues.map(({ id, reported, title, updated, url }) => ({
            id,
            title,
            reported,
            updated,
            url,
          })),
        }),
      };
    }),
  };
}

/** Per-entry gap cap, or undefined when gap lists stay uncut. */
function gapCap(
  entries: readonly CoverageEntry[],
  gapsLimit: number | 'all' | undefined,
): number | undefined {
  if (gapsLimit === 'all') return undefined;
  if (gapsLimit !== undefined) return gapsLimit;
  const withGaps = entries.filter(({ gaps }) => gaps.length > 0).length;
  if (withGaps === 0) return undefined;
  return Math.max(MIN_GAPS_PER_ENTRY, Math.floor(DEFAULT_GAP_BUDGET / withGaps));
}

/**
 * One note for each dataset that areas of the answer never publish, by the area table, with the call that lists those that
 * do. An area is left out where the resolver has said the same of it and named its country, which does.
 */
function unpublishedNotes(coverage: readonly AreaCoverage[], { notes }: AreaResolution): string[] {
  const absent = coverage.filter(
    ({ area, entry: { dataset, outcome } }) =>
      outcome === 'not_reported' &&
      !area.reports.includes(dataset) &&
      !notes.some((note) =>
        note.startsWith(`${area.code} (${area.name}) doesn't publish "${DATASETS[dataset].title}"`),
      ),
  );
  return [...Map.groupBy(absent, ({ entry }) => entry.dataset)].map(([dataset, own]) => {
    const names = [...new Set(own.map(({ area }) => area.name))];
    return `${new Intl.ListFormat('en-GB').format(names)} ${names.length > 1 ? "don't" : "doesn't"} publish "${DATASETS[dataset].title}". For the areas that do, call eurogrid_list_reference with topic "areas" and filter "${dataset}".`;
  });
}

/** A value and its interval's local start. `round` is one of `services/rounding.ts`, for a computed value. */
export function point(
  { start, value }: { start: number; value: number },
  zone: string,
  round: (value: number) => number = (exact) => exact,
): Point {
  return { value: round(value), start: formatLocal(start, zone) };
}

/** Sets the call's one notice from the parts that apply. Call it once, last: a second call replaces the first. */
export function notify(ctx: Context, ...notices: readonly (string | undefined)[]): void {
  const text = notices.filter((notice) => notice !== undefined).join(' ');
  if (text !== '') ctx.enrich.notice(text);
}

/** For `notify()`: which files are still loading and what that means, or undefined when none is. */
export function loadingNotice({ pending_files: files }: Envelope): string | undefined {
  if (files.length === 0) return;
  return `Not loaded yet: ${files.join(', ')}. Until then the answer covers the loaded files only. Repeat the same call to continue; where notes says why a file failed, see to that first.`;
}

/** For `notify()`: how many gaps are listed when any coverage entry is cut, and the `gaps_limit` that lists them all. */
export function gapsNotice({
  coverage,
}: {
  coverage: readonly { gaps: readonly unknown[]; gaps_total?: number | undefined }[];
}): string | undefined {
  const cut = coverage.flatMap(({ gaps_total }) => (gaps_total === undefined ? [] : [gaps_total]));
  if (cut.length === 0) return;
  const listed = coverage.reduce((sum, entry) => sum + entry.gaps.length, 0);
  const total = coverage.reduce((sum, entry) => sum + (entry.gaps_total ?? entry.gaps.length), 0);
  const maxTotal = Math.max(...cut);
  const noun = total === 1 ? 'gap' : 'gaps';
  const ask = total === 1 ? 'To list it' : 'For all of them';
  return `Coverage lists ${listed} of ${total} ${noun}. ${ask}, pass gaps_limit ${maxTotal}.`;
}

/** What an area with several types is read as: the zone for what is priced or filed per zone, else the country (R12). */
export function typeReadAs(record: AreaRecord, use: 'flow'): Exclude<AreaType, 'SCA'>;
export function typeReadAs(record: AreaRecord, use: AreaUse): AreaType;
export function typeReadAs({ types }: AreaRecord, use: AreaUse): AreaType {
  if (use === 'reserve' && types.includes('SCA')) return 'SCA';
  const order: readonly AreaType[] =
    use === 'national' || use === 'flow' ? ['CTY', 'BZN', 'CTA'] : ['BZN', 'CTY', 'CTA'];
  return order.find((type) => types.includes(type)) ?? 'CTA';
}

/** What became of one file. */
interface SettledFile {
  file: FileKey;
  state:
    | { kind: 'absent' | 'pending' }
    | { cause: string; kind: 'failed' }
    | { duplicates: number; kind: 'ready'; sourceUpdated: number; stale?: string };
}

function settle(results: readonly EnsureResult[]): SettledFile[] {
  const files = new Map<string, SettledFile>();
  const add = (file: FileKey, state: SettledFile['state']) =>
    files.set(`${file.dataset} ${file.period}`, { file, state });
  for (const { absent, failed, pending, ready } of results) {
    for (const { file, ...rest } of ready) add(file, { kind: 'ready', ...rest });
    for (const file of absent) add(file, { kind: 'absent' });
    for (const file of pending) add(file, { kind: 'pending' });
    for (const { error, file } of failed) add(file, { kind: 'failed', cause: error.message });
  }
  return [...files.values()];
}

function fileNotes(files: readonly SettledFile[]): string[] {
  return files.flatMap(({ file: { dataset, period }, state }) => {
    const { firstPeriod, title } = DATASETS[dataset];
    if (state.kind === 'failed') return `${title}, ${period}, could not be loaded: ${state.cause}`;
    if (state.kind === 'ready' && state.stale !== undefined) {
      return `${title}, ${period}: this is the stored copy of ${utc(state.sourceUpdated)}. ${state.stale}`;
    }
    if (state.kind === 'absent' && period < firstPeriod) {
      return `${title}: the published data begins in ${firstPeriod}.`;
    }
    return [];
  });
}

function datasetsOf(files: readonly SettledFile[]): Envelope['source']['datasets'] {
  return [...new Set(files.map(({ file }) => file.dataset))].map((id: DatasetId) => {
    const ready = files.flatMap(({ file, state }) =>
      file.dataset === id && state.kind === 'ready' ? state : [],
    );
    const stale = ready.flatMap((state) => (state.stale === undefined ? [] : state.sourceUpdated));
    return {
      id,
      title: DATASETS[id].title,
      licence: DATASETS[id].licence,
      updated:
        ready.length > 0 ? utc(Math.max(...ready.map((state) => state.sourceUpdated))) : null,
      ...(stale.length > 0 && { stale_since: utc(Math.min(...stale)) }),
      duplicates_dropped: ready.reduce((sum, state) => sum + state.duplicates, 0),
    };
  });
}

/** The UTC date of a moment: `2026-12-24`. */
export function utcDate(at: number): string {
  return new Date(at * 1000).toISOString().slice(0, 10);
}

/** `2026-12-24T13:05:00Z` */
function utc(at: number): string {
  return new Date(at * 1000).toISOString().replace('.000Z', 'Z');
}
