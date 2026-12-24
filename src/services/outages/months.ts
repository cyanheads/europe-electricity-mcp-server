/**
 * @fileoverview The month files that notices are read from: their rows a slice at a time, and what an absent file means.
 * @module services/outages/months
 */

import { setImmediate } from 'node:timers/promises';
import { DATASETS } from '@/data/datasets.js';
import { readNotices } from '@/services/cache/reader.js';
import type { ReadSlice } from '@/services/cache/serve-call.js';
import type { DatasetId, FileKey, Outcome, StoredNotice } from '@/services/types.js';

/** Notices read in one go. */
const ROWS_PER_SLICE = 1500;

/** The notices of one month file, as `readNotices()` gives them. A month of all power plants is too much for one slice. */
export async function readMonth(
  read: ReadSlice,
  signal: AbortSignal,
  q: Omit<Parameters<typeof readNotices>[1], 'page'>,
): Promise<StoredNotice[]> {
  const notices: StoredNotice[] = [];
  let after = '';
  for (;;) {
    signal.throwIfAborted();
    const rows = read((db) => readNotices(db, { ...q, page: { after, limit: ROWS_PER_SLICE } }));
    notices.push(...rows);
    await setImmediate();
    if (rows.length < ROWS_PER_SLICE) return notices;
    after = (rows.at(-1) as StoredNotice).instance;
  }
}

/** The platform makes these files for every month. The others exist only for months in which something was filed. */
const FILED_MONTHLY: ReadonlySet<DatasetId> = new Set([
  'generation_outages',
  'transmission_outages',
]);

/** Whether a file's period lies in what its dataset covers. */
const isCovered = ({ dataset, period }: FileKey): boolean =>
  period >= DATASETS[dataset].firstPeriod;

/** Whether a file that isn't there should be: its month has begun and lies in what the dataset covers. */
function isMissing(file: FileKey, now: number): boolean {
  const month = new Date(now * 1000).toISOString().slice(0, 7);
  return FILED_MONTHLY.has(file.dataset) && isCovered(file) && file.period <= month;
}

/** For `notes`: which of the files that aren't there should be, and for which months nothing was filed. */
export function absentNotes(absent: readonly FileKey[], now: number): string[] {
  const covered = absent.filter(isCovered);
  return [...Map.groupBy(covered, ({ dataset }) => dataset)].flatMap(([dataset, files]) => {
    const { title } = DATASETS[dataset];
    const [missing, empty] = [true, false].map((test) =>
      files
        .filter((file) => isMissing(file, now) === test)
        .map(({ period }) => period)
        .join(', '),
    );
    return [
      ...(missing
        ? [`${title}: the platform has no file for ${missing}, so notices are missing here.`]
        : []),
      ...(empty ? [`${title}: nothing is filed for ${empty}.`] : []),
    ];
  });
}

/** The outcome of a search over `files`, of which the platform doesn't have those in `absent`. */
export function outcomeOf(
  files: readonly FileKey[],
  absent: readonly FileKey[],
  now: number,
): Outcome {
  const early = files.filter((file) => !isCovered(file));
  if (early.length === files.length) return 'not_reported';
  const missing = absent.filter((file) => isMissing(file, now));
  if (early.length + missing.length === 0) return 'complete';
  return missing.length > 0 && absent.length === files.length ? 'missing_upstream' : 'partial';
}
