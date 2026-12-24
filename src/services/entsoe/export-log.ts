/**
 * @fileoverview Which files exist upstream, what each is called, and when it was last rebuilt: from the export log, and for the
 * unit registry, which the log leaves out, from its folder.
 * @module services/entsoe/export-log
 */

import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { DATASETS } from '@/data/datasets.js';
import { unzip } from '@/services/cache/zip.js';
import { type FileLibrary, formatChanged, RequestFailed } from '@/services/entsoe/client.js';
import type { FileKey } from '@/services/types.js';

const LOG = { folder: '', filename: 'Export_log_r3.csv' };
const LOG_TIMEOUT_MS = 30_000;
/** Seconds, as the two below. */
const LOG_MAX_AGE = 600;
const REGISTRY_MAX_AGE = 86_400;
/** How long a failure is remembered, so that calls answer from the cache meanwhile instead of each waiting for it again. */
const FAILURE_MAX_AGE = 60;

/** `[YYYY_[MM_]]<Title>[_<number>]_r<revision>`. A name that goes on after the revision doesn't match. */
const NAME = /^(?:(\d{4})_(?:(\d{2})_)?)?(.+)_r(\d+(?:\.\d+)*)$/;
const DATE_TIME = /^(\d{2})-(\d{2})-(\d{4}) (\d{2}):(\d{2}):(\d{2})$/;

/** Datasets by title and number, as file names have them. */
const BY_TITLE = new Map(
  Object.values(DATASETS).map((dataset) => [
    dataset.number ? `${dataset.folderTitle}_${dataset.number}` : dataset.folderTitle,
    dataset,
  ]),
);

/** A file as upstream lists it. */
export interface ExportedFile {
  /** Epoch seconds. */
  exported: number;
  file: FileKey;
  filename: string;
  folder: string;
}

/** The file as one string, for use as a map key. */
export function keyOf({ dataset, period }: FileKey): string {
  return `${dataset} ${period}`;
}

/**
 * Reads the unpacked log, leaving out files of other datasets. Where a file is listed in several revisions, the highest wins.
 * Fails as `upstream_format_changed` when nothing in it can be read.
 */
export function parseExportLog(tsv: string): ExportedFile[] {
  const [header = '', ...lines] = tsv.split(/\r?\n/);
  const columns = header.split('\t').map((name) => name.trim());
  const nameAt = columns.indexOf('file_name');
  const exportedAt = columns.indexOf('export_time(UTC)');
  const files = newestRevisions(
    lines.flatMap((line) => {
      const cells = line.split('\t');
      const updated = parseDateTime(cells[exportedAt]);
      return updated === undefined ? [] : [{ name: cells[nameAt] ?? '', updated }];
    }),
  );
  if (files.length === 0) {
    throw formatChanged("The platform's export log no longer has the shape this version reads.");
  }
  return files;
}

function parseDateTime(text = ''): number | undefined {
  const match = DATE_TIME.exec(text);
  if (!match) return;
  const [, day, month, year, hour, minute, second] = match;
  const ms = Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`);
  return Number.isNaN(ms) ? undefined : ms / 1000;
}

/** The files of our datasets among names without extension, each in its highest revision. */
function newestRevisions(entries: readonly { name: string; updated: number }[]): ExportedFile[] {
  const newest = new Map<string, { listed: ExportedFile; revision: string }>();
  for (const { name, updated } of entries) {
    const [, year, month, title = '', revision = ''] = NAME.exec(name) ?? [];
    const dataset = BY_TITLE.get(title);
    const span = month ? 'month' : year ? 'year' : 'all';
    if (dataset?.span !== span) continue;
    const file = { dataset: dataset.id, period: month ? `${year}-${month}` : (year ?? 'all') };
    const other = newest.get(keyOf(file));
    // Numeric, so that r3.10 comes after r3.9.
    if (other && other.revision.localeCompare(revision, 'en', { numeric: true }) >= 0) continue;
    newest.set(keyOf(file), {
      revision,
      listed: {
        exported: updated,
        file,
        filename: `${name}.csv`,
        folder: `${title}_r${revision}`,
      },
    });
  }
  return Array.from(newest.values(), ({ listed }) => listed);
}

/** Looks files up as they are upstream now. */
export interface UpstreamFiles {
  /**
   * The file, or undefined when upstream has none. The log is read again once it is 10 minutes old and the registry's folder
   * once a day, each once for all who ask meanwhile. Fails with the cause when that can't be done.
   */
  find(file: FileKey): Promise<ExportedFile | undefined>;
}

/** `tmp` is the directory for downloads, `now` the time in epoch seconds. */
export function createUpstreamFiles(
  library: FileLibrary,
  tmp: () => string,
  now: () => number,
): UpstreamFiles {
  const log = remembered(LOG_MAX_AGE, now, async () => {
    const text = await library.download(LOG, { dir: tmp(), timeoutMs: LOG_TIMEOUT_MS }, readText);
    return new Map(parseExportLog(text).map((listed) => [keyOf(listed.file), listed]));
  });

  const unitsAmong = (entries: { name: string; updated: number }[]) =>
    newestRevisions(entries).find(({ file }) => file.dataset === 'units');
  let folder = `${DATASETS.units.folderTitle}_r3.1`;
  const listRegistry = async () => {
    const entries = await library.list(folder);
    return unitsAmong(
      entries.map(({ name, updated }) => ({ name: name.replace(/\.csv$/, ''), updated })),
    );
  };
  const registry = remembered(REGISTRY_MAX_AGE, now, async () => {
    try {
      return await listRegistry();
    } catch (error) {
      if (!(error instanceof RequestFailed && error.status === 400)) throw error;
    }
    // The platform has no folder of that name any more: a new revision gets one of its own.
    const moved = unitsAmong(await library.list(''));
    if (!moved) return;
    folder = moved.folder;
    return await listRegistry();
  });

  return {
    find: async (file) =>
      file.dataset === 'units' ? await registry() : (await log()).get(keyOf(file)),
  };
}

async function readText(zip: string): Promise<string> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of unzip(zip)) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

/** Shares one `read` among all who ask while it runs, and its answer until that is `maxAge` seconds old. */
function remembered<T>(
  maxAge: number,
  now: () => number,
  read: () => Promise<T>,
): () => Promise<T> {
  let answer: Promise<T> | undefined;
  let until = 0;
  const ask = async () => {
    try {
      const value = await read();
      until = now() + maxAge;
      return value;
    } catch (error) {
      // The pacer itself knows to the second when requests can go on after a rate limit.
      const limited = error instanceof McpError && error.data?.reason === 'rate_limited';
      until = limited ? 0 : now() + FAILURE_MAX_AGE;
      throw error;
    }
  };
  return () => {
    if (!answer || now() >= until) {
      until = Number.POSITIVE_INFINITY;
      answer = ask();
    }
    return answer;
  };
}
