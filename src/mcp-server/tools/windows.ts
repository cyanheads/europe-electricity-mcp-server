/**
 * @fileoverview The window of a call: whose clock its dates are read in, where it ends when the caller doesn't say, and the
 * bounds to hand back.
 * @module mcp-server/tools/windows
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { resolveAreaInput } from '@/mcp-server/tools/inputs.js';
import { getServices } from '@/services/app-services.js';
import { publishedDates } from '@/services/areas/resolve.js';
import type { SeriesDataset } from '@/services/cache/cache-db.js';
import type { EnsureResult } from '@/services/cache/loader.js';
import type { SeriesQuery } from '@/services/cache/reader.js';
import { newestPublished } from '@/services/cache/serve-call.js';
import { dueAt } from '@/services/time/due.js';
import { isNow, parseWindow } from '@/services/time/window.js';
import { bucketEnd, formatLocal, startOfDay } from '@/services/time/zones.js';
import type { AreaRecord, AreaResolution, AreaUse, Span } from '@/services/types.js';

const HOUR = 3600;

/** `from` and `to` as the caller sent them. */
export interface SentWindow {
  from?: string | undefined;
  to?: string | undefined;
}

/** The clock an answer about this area runs on (R4): the market day for prices, else the area's own time. */
export function clockOf(record: AreaRecord, use: AreaUse): string {
  return use === 'price' ? record.marketZone : record.timeZone;
}

/** One area of a call. `span` is the window in the area's own `zone`, clipped to when the area is valid and publishes. */
export interface AreaWindow {
  input: string | null;
  record: AreaRecord;
  span: Span;
  zone: string;
}

/** The areas and window of a call. Spread it into `buildSeriesEnvelope()`. */
export interface AreaWindows {
  areas: AreaWindow[];
  /** True when the window ends at the newest published interval because `to` was left out. */
  defaulted: boolean;
  resolution: AreaResolution;
  /** What became of the files read to find the end of the window. They can lie outside it. */
  searched: readonly EnsureResult[];
  /** From the earliest start to the latest end of any area: what `monthsOf()` needs. */
  span: Span;
  use: AreaUse;
  /** The bounds to return. */
  window: { from: string; to: string };
}

/**
 * Reads a tool's `areas`, `from` and `to` together, each area in its own clock. Without `to` it first looks up the newest
 * published interval, which can load the current files. `newest` is the series that decides it; `defaultWindow` gets the
 * latest end that half the areas have reached, or the current time when nothing recent is published. Areas are clipped to
 * when they publish its dataset, unless `ignorePublished` is set: those dates describe the main auction, and a second one can
 * have others (R9). Fails as `area_not_found`, `invalid_window` or `window_too_long`.
 */
export async function resolveAreaWindows<D extends SeriesDataset>(
  ctx: Context,
  input: SentWindow & { areas?: readonly string[] | undefined },
  opts: {
    defaultWindow: (newestEnd: number, zone: string) => Span;
    ignorePublished?: boolean;
    maxDays: number;
    newest: Omit<SeriesQuery<D>, 'areas' | 'span'>;
    use: AreaUse;
  },
): Promise<AreaWindows> {
  const { use } = opts;
  const { dataset } = opts.newest;
  const now = getServices().now();
  const what = opts.ignorePublished ? { use } : { use, dataset };
  const named = resolveAreaInput(input.areas, what);
  const defaulted = input.to === undefined;

  const search = defaulted
    ? await newestPublished(ctx, {
        ...opts.newest,
        // Areas nobody named are not worth a second month of files.
        ...(input.areas && { areas: named.areas.map(({ record }) => record.eic) }),
      })
    : undefined;
  const searched = search ? [search.ensured] : [];
  const newestOf = ({ eic }: AreaRecord) => search?.newest.get(eic);
  const recent = named.areas.flatMap(({ record }) => newestOf(record)?.to ?? []);
  // Where an area that no longer publishes stopped. Only for a window with a start: a default one means recent data.
  const closed = named.areas.flatMap(({ record }) => {
    const { to } = publishedDates(record, what.dataset);
    return to && input.from !== undefined ? startOfDay(to, clockOf(record, use)) : [];
  });
  const newestEnd = reachedByHalf(recent) ?? (closed.length > 0 ? Math.max(...closed) : now);
  const windowOf = (zone: string): Span =>
    parseWindow(input, { zone, maxDays: opts.maxDays, newestEnd, now }) ??
    opts.defaultWindow(newestEnd, zone);

  const zones = [...new Set(named.areas.map(({ record }) => clockOf(record, use)))];
  const windows = new Map(zones.map((zone) => [zone, windowOf(zone)]));
  const span = spanOver([...windows.values()]);
  const resolution = resolveAreaInput(input.areas, { ...what, window: span });
  const areas = resolution.areas.map((area): AreaWindow => {
    const zone = clockOf(area.record, use);
    const whole = windows.get(zone) ?? windowOf(zone);
    return { input: area.input, record: area.record, zone, span: clipSpan(whole, area.span) };
  });

  const overdue = resolution.areas.flatMap(({ record }) => {
    const last = newestOf(record);
    // Newer values may be in the file that isn't here.
    return last && !searched.some(isUnsettled) && isOverdue(last, record, opts.newest, now)
      ? `${record.name} ${formatLocal(last.from, clockOf(record, use))}`
      : [];
  });
  const lateness = `Newer values are overdue. The newest published interval starts at: ${overdue.join(', ')}.`;
  return {
    areas,
    defaulted,
    resolution:
      overdue.length > 0 ? { ...resolution, notes: [...resolution.notes, lateness] } : resolution,
    searched,
    span,
    use,
    window: windowBounds(input, windows),
  };
}

/** From the earliest start to the latest end. */
export function spanOver(spans: readonly Span[]): Span {
  return {
    from: Math.min(...spans.map(({ from }) => from)),
    to: Math.max(...spans.map(({ to }) => to)),
  };
}

/** A window cut to the part an area has, or the window itself when the two don't overlap or no part is given. */
export function clipSpan(window: Span, part: Span | undefined): Span {
  if (!part) return window;
  const from = Math.max(window.from, part.from);
  const to = Math.min(window.to, part.to);
  return from < to ? { from, to } : window;
}

/** Whether any of the files is still loading or couldn't be loaded. */
export function isUnsettled({ failed, pending }: EnsureResult): boolean {
  return failed.length + pending.length > 0;
}

/** The latest of these ends that at least half of the areas have reached: a few zones publish hours before the rest. */
function reachedByHalf(ends: readonly number[]): number | undefined {
  return ends.toSorted((a, b) => b - a)[Math.ceil(ends.length / 2) - 1];
}

/** The newest market day with prices, as a day of `zone`. For `defaultWindow`. */
export function newestMarketDay(newestEnd: number, zone: string): Span {
  // Half a day before its end is the same date in every market's clock.
  const from = startOfDay(formatLocal(newestEnd - 12 * HOUR, zone).slice(0, 10), zone);
  return { from, to: bucketEnd(from, 'day', zone) };
}

/** Whether the interval after the newest published one should be there by now. */
function isOverdue(
  last: Span,
  { marketZone }: AreaRecord,
  { columns, dataset, items }: Omit<SeriesQuery, 'span'>,
  now: number,
): boolean {
  // Intraday prices share the `price` column with the day-ahead ones, but are due later.
  const column = items?.[0]?.startsWith('intraday') ? 'intraday' : columns[0];
  if (column === undefined) return false;
  const due = dueAt(dataset, column, last.to, (last.to - last.from) / 60, marketZone);
  return due !== null && due < now;
}

/**
 * The window to return, in a form that reads back as the same window: a date, month or timestamp as it was sent, "today"
 * as its date, "now" as a timestamp, and a bound left out as a date where it is the midnight of one date in every zone, else
 * as a timestamp in the first. `windows` has the window by zone.
 */
export function windowBounds(
  sent: SentWindow,
  windows: ReadonlyMap<string, Span>,
): { from: string; to: string } {
  const bound = (name: 'from' | 'to') => {
    const text = sent[name];
    if (text !== undefined && /^\d{4}/.test(text)) return text;
    const shown = [...windows].map(([zone, span]) => formatLocal(span[name], zone));
    // The end is exclusive, so a window of whole days ends on the day before.
    const [day = ''] = [...windows].map(([zone, span]) =>
      formatLocal(name === 'to' ? span.to - 1 : span.from, zone).slice(0, 10),
    );
    const isDate =
      new Set(shown.map((time) => time.slice(0, 19))).size === 1 &&
      shown[0]?.slice(11, 19) === '00:00:00';
    const isDay = text === undefined ? isDate : !isNow(text);
    return isDay ? day : (shown[0] ?? '');
  };
  return { from: bound('from'), to: bound('to') };
}
