/**
 * @fileoverview Finds the announced data problems that may explain a gap in an answer (R20).
 * @module mcp-server/tools/explain-gaps
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { AREAS } from '@/data/areas.generated.js';
import { DATASETS } from '@/data/datasets.js';
import type { AreaCoverage } from '@/mcp-server/tools/envelope.js';
import { getServices } from '@/services/app-services.js';
import { formatLocal } from '@/services/time/zones.js';
import type { AreaRecord, CoverageEntry, KnownIssue, Span } from '@/services/types.js';

const REPORTED_WITHIN_MS = 7 * 86_400_000;
const IMPACTED_LINE = /^impacted time period\s*:/i;

/** Whether any series lacks a value that was due. Only then is the list of problems worth reading. */
export function hasMissingGap(entries: readonly CoverageEntry[]): boolean {
  return entries.some(({ gaps }) => gaps.some(({ state }) => state === 'missing'));
}

/**
 * The issues for each entry, in the order of `coverage`: first those that name a day of the gap, then the newest report.
 * When the list can't be read, a note says so instead.
 */
export async function explainGaps(
  ctx: Context,
  coverage: readonly AreaCoverage[],
): Promise<{ issues: KnownIssue[][]; notes: string[] }> {
  let known: KnownIssue[];
  try {
    known = await getServices().knownIssues.list(ctx.signal);
  } catch (error) {
    if (!(error instanceof McpError) || error.data?.reason !== 'issues_unavailable') throw error;
    return {
      issues: [],
      notes: [
        "The platform's list of known problems could not be read, so the gaps come without an explanation.",
      ],
    };
  }
  const issues = known
    .toSorted((a, b) => b.reported.localeCompare(a.reported))
    .map((issue) => ({ issue, about: subjectOf(issue) }));
  return {
    issues: coverage.map(({ area, entry, priceMarket, zone }) => {
      const gaps = entry.gaps.flatMap(({ span, state }) =>
        state === 'missing'
          ? { ...daysOf(span, zone), ended: entry.newest !== null && entry.newest >= span.to }
          : [],
      );
      const number = foldNumber(DATASETS[entry.dataset].number);
      const fitting = issues.filter(
        ({ about, issue }) =>
          number !== '' &&
          about.numbers.has(number) &&
          (entry.dataset !== 'prices' ||
            !priceMarket ||
            !about.market ||
            about.market === priceMarket) &&
          (about.countries.size === 0 || about.countries.has(area.country)) &&
          gaps.some((gap) => mayExplain(gap, about.days, issue.reported)),
      );
      const namesTheDay = ({ about: { days } }: (typeof issues)[number]) =>
        days !== undefined &&
        (days.last !== undefined || gaps.some(({ first }) => days.first >= first));
      return [...fitting.filter(namesTheDay), ...fitting.filter((each) => !namesTheDay(each))].map(
        ({ issue }) => issue,
      );
    }),
    notes: [],
  };
}

/** Dates as `2026-12-19`, both included. */
interface Days {
  first: string;
  last: string;
}

/** A missing gap's local dates and whether the series has a newer value at or after its end. */
interface GapDays extends Days {
  ended: boolean;
}

/** Without an end: the issue names only the day it began. */
type IssueDays = Omit<Days, 'last'> & Partial<Pick<Days, 'last'>>;

function daysOf({ from, to }: Span, zone: string): Days {
  return {
    first: formatLocal(from, zone).slice(0, 10),
    last: formatLocal(to - 1, zone).slice(0, 10),
  };
}

/**
 * The days in an issue's title (or its `Impacted time period:` line) decide. Without any, an ended gap matches when it
 * ended at most a week before the report; an unended gap matches from the first day of the calendar month before the report.
 */
function mayExplain(gap: GapDays, days: IssueDays | undefined, reported: string): boolean {
  if (days) return days.first <= gap.last && (days.last === undefined || days.last >= gap.first);
  if (gap.ended) return Date.parse(reported) - Date.parse(gap.last) <= REPORTED_WITHIN_MS;
  return Date.parse(gap.last) >= startOfPreviousMonthMs(reported);
}

/** UTC midnight on the first day of the calendar month before `reported` (`YYYY-MM-DD`). */
function startOfPreviousMonthMs(reported: string): number {
  const [, year, month] = /^(\d{4})-(\d{2})/.exec(reported) ?? [];
  return year && month ? Date.UTC(Number(year), Number(month) - 2, 1) : Number.NaN;
}

/**
 * What an issue is about: datasets by number, countries of the areas in its title, else in its text, and days in its title
 * or a labelled `Impacted time period:` line in its text.
 */
function subjectOf({ text, title }: KnownIssue): {
  countries: Set<string>;
  days?: IssueDays;
  numbers: Set<string>;
  market?: AreaCoverage['priceMarket'];
} {
  const subject = `${title} ${text}`;
  const numbers = subject.match(/\d+\.\d+\.[A-Z](?:[&_,]+[A-Z])*/g) ?? [];
  const dayAhead = /\bday[\s\p{Pd}_]*ahead\b/iu.test(subject);
  const intraday = /\bintra[\s\p{Pd}_]*day\b/iu.test(subject);
  const inTitle = countriesIn(title);
  const days = daysIn(title) ?? impactedDaysIn(text);
  return {
    numbers: new Set(numbers.map(foldNumber)),
    market: dayAhead === intraday ? undefined : dayAhead ? 'day_ahead' : 'intraday',
    countries: inTitle.size > 0 ? inTitle : countriesIn(text),
    ...(days && { days }),
  };
}

/** Reads dates from a labelled `Impacted time period:` line in `text`; other dates in prose are ignored. */
function impactedDaysIn(text: string): IssueDays | undefined {
  for (const line of text.split('\n')) {
    const match = IMPACTED_LINE.exec(line.trim());
    if (!match) continue;
    const days = daysIn(match.input.slice(match[0].length));
    if (days) return days;
  }
  return undefined;
}

/** `[19.12.2026] …` is one day, `… 15.09.2026 to 15.10.2026` a range, and `… since 17.12.2026` has no end. */
function daysIn(text: string): IssueDays | undefined {
  const dates = [...text.matchAll(/(?<!\d)(\d{2})[./](\d{2})[./](\d{4})(?!\d)/g)]
    .map(([, day, month, year]) => `${year}-${month}-${day}`)
    .sort();
  const [first] = dates;
  if (first === undefined) return;
  const isOpen = dates.length === 1 && /\b(?:since|from)\b/i.test(text);
  return isOpen ? { first } : { first, last: dates.at(-1) as string };
}

/** `16.1.B&C`, as announcements write it, and `16.1.B_C`, as file names do, are one number. */
function foldNumber(number: string): string {
  return number.replace(/[&_,]/g, '');
}

function countriesIn(text: string): Set<string> {
  return new Set(
    areaWords.filter(({ pattern }) => pattern.test(text)).map(({ area }) => area.country),
  );
}

/**
 * Names match in any case, codes only as written. One of two letters counts where it is marked as a code, as in `BZN|IE(SEM)`
 * or `[DK]`: "our IT team" and "10 AM" are about no country.
 */
const areaWords = AREAS.flatMap((area: AreaRecord) => [
  { area, pattern: wordPattern(area.name, 'i') },
  { area, pattern: wordPattern(area.code, '', area.code.length === 2 ? '(?<=[|([/] ?)' : '') },
]);

function wordPattern(word: string, flags = '', before = ''): RegExp {
  const literal = RegExp.escape(word).replaceAll('_', '[-_ (]');
  return new RegExp(`${before}(?<![\\p{L}\\p{N}])${literal}(?![\\p{L}\\p{N}])`, `u${flags}`);
}
