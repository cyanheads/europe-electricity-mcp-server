/**
 * @fileoverview How completely an area reported a dataset, and why the rest isn't there.
 * @module services/series/coverage
 */

import { DATASETS } from '@/data/datasets.js';
import { publishedPart } from '@/services/areas/resolve.js';
import { dueAt } from '@/services/time/due.js';
import type {
  AreaRecord,
  CoverageEntry,
  DatasetId,
  FileKey,
  Outcome,
  Timeline,
} from '@/services/types.js';

const WEEK = 7 * 86_400;

/**
 * `pending` is true while a file of the window is still loading; `newest` is the start of the newest interval with a value in
 * the files the answer is made from; `column` is what `dueAt()` takes. Absent intervals are gaps only once it is known that
 * they are absent: an entry that is `loading` lists none. One that is `not_reported` expects no intervals, so nothing in it is
 * missing.
 *
 * The area table knows datasets, not columns: Great Britain's net positions, for one, only come as `total`. Pass the `files`
 * that were read where `newest` looks for one such column, and an area without a value in any of them doesn't report it.
 */
export function coverageOf(
  t: Timeline,
  ctx: {
    area: AreaRecord;
    column: string;
    dataset: DatasetId;
    files?: readonly FileKey[];
    newest: number | null;
    now: number;
    pending: boolean;
  },
): CoverageEntry {
  const present = t.value.reduce((count, value) => count + (Number.isNaN(value) ? 0 : 1), 0);
  const entry = {
    area: ctx.area.code,
    dataset: ctx.dataset,
    intervalMinutes: newestLength(t),
    newest: ctx.newest,
    expected: t.value.length,
    present,
  };
  if (ctx.pending) return { ...entry, outcome: 'loading', gaps: [] };
  if (present === 0 && (!isReported(t, ctx.area, ctx.dataset) || isNeverFiled(ctx))) {
    return { ...entry, outcome: 'not_reported', expected: 0, gaps: [] };
  }

  const gaps = gapsOf(t, (start, minutes) => {
    if (ctx.newest !== null && start < ctx.newest) return 'missing';
    const due = dueAt(ctx.dataset, ctx.column, start, minutes, ctx.area.marketZone);
    return due !== null && due <= ctx.now ? 'missing' : 'not_yet_published';
  });
  let outcome: Outcome = 'missing_upstream';
  if (gaps.length === 0) outcome = 'complete';
  else if (present > 0) outcome = 'partial';
  else if (gaps.every((gap) => gap.state === 'not_yet_published')) outcome = 'not_yet_published';
  return { ...entry, outcome, gaps };
}

/** The outcome for a whole answer: `loading` if any entry is, the shared one when all agree, else `partial`. */
export function overallOutcome(entries: readonly { outcome: Outcome }[]): Outcome {
  if (entries.some(({ outcome }) => outcome === 'loading')) return 'loading';
  const [first] = entries;
  if (!first) return 'not_reported';
  return entries.every(({ outcome }) => outcome === first.outcome) ? first.outcome : 'partial';
}

/** Whether the area publishes the dataset at any time in the window, as far as the bundled tables know. */
function isReported(t: Timeline, area: AreaRecord, dataset: DatasetId): boolean {
  const from = t.start[0];
  const last = t.start.at(-1);
  if (from === undefined || last === undefined || !area.reports.includes(dataset)) return false;
  const to = last + (t.minutes.at(-1) ?? 0) * 60;
  const { firstPeriod } = DATASETS[dataset];
  if (firstPeriod !== 'all' && to <= Date.parse(firstPeriod) / 1000) return false;
  return publishedPart(area, { from, to }, dataset) !== undefined;
}

/** Whether the column is empty everywhere, although a file was read that has held it for a week by now. */
function isNeverFiled({
  area,
  column,
  dataset,
  files = [],
  newest,
  now,
}: Parameters<typeof coverageOf>[1]): boolean {
  if (newest !== null) return false;
  return files.some((file) => {
    if (file.dataset !== dataset) return false;
    const weekIn = Date.parse(file.period) / 1000 + WEEK;
    const due = dueAt(dataset, column, weekIn, 60, area.marketZone);
    return due !== null && due <= now;
  });
}

/** Runs of absent intervals, split where the reason changes. */
function gapsOf(
  t: Timeline,
  stateOf: (start: number, minutes: number) => CoverageEntry['gaps'][number]['state'],
): CoverageEntry['gaps'] {
  const gaps: CoverageEntry['gaps'] = [];
  for (const [i, value] of t.value.entries()) {
    if (!Number.isNaN(value)) continue;
    const from = t.start[i] as number;
    const minutes = t.minutes[i] as number;
    const to = from + minutes * 60;
    const state = stateOf(from, minutes);
    const last = gaps.at(-1);
    if (last?.span.to === from && last.state === state) last.span.to = to;
    else gaps.push({ span: { from, to }, state });
  }
  return gaps;
}

/** Length of the newest interval with a value. Uses the unclipped published length when available. */
function newestLength(t: Timeline): number | null {
  const last = t.value.findLastIndex((value) => !Number.isNaN(value));
  if (last < 0) return null;
  if (t.publishedMinutes) return t.publishedMinutes[last] ?? null;
  const isCutOff = last === t.value.length - 1 && !Number.isNaN(t.value[last - 1] ?? Number.NaN);
  return t.minutes[isCutOff ? last - 1 : last] ?? null;
}
