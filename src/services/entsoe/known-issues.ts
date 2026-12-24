/**
 * @fileoverview Data problems the platform has announced, read from its help centre (R20).
 * @module services/entsoe/known-issues
 */

import { z } from '@cyanheads/mcp-ts-core';
import { McpError, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { fetchWithTimeout, requestContextService } from '@cyanheads/mcp-ts-core/utils';
import type { KnownIssue } from '@/services/types.js';
import { untilAborted } from '@/services/until-aborted.js';

const ARTICLE_URL =
  'https://transparencyplatform.zendesk.com/api/v2/help_center/en-us/articles/52667143477777.json';
const TIMEOUT_MS = 10_000;
const KEEP_SECONDS = 3600;
/** A failure is kept too, so that not every answer with a gap waits for a help centre that is down. */
const KEEP_FAILURE_SECONDS = 60;

/** The open issues, kept for an hour. */
export interface KnownIssues {
  /** Fails as `issues_unavailable` when the article can't be read. */
  list(signal: AbortSignal): Promise<KnownIssue[]>;
}

/** `now` gives epoch seconds. Calls made at the same time share one request, which outlives a caller that gives up. */
export function createKnownIssues(now: () => number): KnownIssues {
  let kept: { issues: Promise<KnownIssue[]>; until: number } | undefined;
  return {
    async list(signal) {
      signal.throwIfAborted();
      if (!kept || now() >= kept.until) {
        const entry = { issues: readArticle(), until: now() + KEEP_SECONDS };
        entry.issues.catch(() => {
          entry.until = now() + KEEP_FAILURE_SECONDS;
        });
        kept = entry;
      }
      return await untilAborted(kept.issues, signal);
    },
  };
}

const ArticleSchema = z.object({ article: z.object({ body: z.string(), html_url: z.url() }) });

async function readArticle(): Promise<KnownIssue[]> {
  const context = requestContextService.createRequestContext({ operation: 'known issues' });
  let answer: unknown;
  try {
    const response = await fetchWithTimeout(ARTICLE_URL, TIMEOUT_MS, context);
    answer = await response.json();
  } catch (cause) {
    if (!(cause instanceof McpError || cause instanceof SyntaxError)) throw cause;
    throw unavailable("couldn't be read", cause);
  }
  const parsed = ArticleSchema.safeParse(answer);
  if (!parsed.success) throw unrecognised();
  const { body, html_url } = parsed.data.article;
  return openIssues(body, html_url);
}

function unavailable(problem: string, cause?: Error): McpError {
  return serviceUnavailable(
    `The list of data problems in the ENTSO-E Transparency Platform's help centre ${problem}.`,
    { reason: 'issues_unavailable', retryable: true },
    { cause },
  );
}

const unrecognised = () => unavailable('no longer has the form this version reads');

/*
 * The expressions below read a page that others write, so each takes time in proportion to its length: a tag ends before the
 * next `<`, and what is never closed runs to the end of the text, as in a browser. Otherwise every unclosed `<` would be
 * followed to the end again.
 */

/** The section headed `Open issues (5)`. Its count tells whether every issue was recognised. */
function openIssues(body: string, articleUrl: string): KnownIssue[] {
  const section =
    /<h2\b[^<>]*>\s*Open issues \((\d+)\)\s*<\/h2>([\s\S]*?)(?=<h2\b[^<>]*>\s*Resolved issues|$)/i.exec(
      body,
    );
  if (!section) throw unrecognised();
  const [, count, html = ''] = section;
  const starts = [...html.matchAll(/<div\b[^<>]*>/g)].flatMap(({ 0: tag, index }) => {
    const id = /\bid="issue-(\d+)"/.exec(tag)?.[1];
    return id ? { id, at: index, inside: index + tag.length } : [];
  });
  if (starts.length !== Number(count)) throw unrecognised();
  return starts.map(({ id, inside }, i) =>
    readIssue(id, html.slice(inside, starts[i + 1]?.at), articleUrl),
  );
}

/**
 * One issue. Its lines are a header with the id, the title, the label of the fold ("Show details"), the text, and
 * `Reported: 19/11/2026 | Last updated: 20/11/2026 | Reported 64 times`.
 */
function readIssue(id: string, html: string, articleUrl: string): KnownIssue {
  const lines = textLines(html);
  const header = lines.findIndex((line) => line.includes(`Issue ID: ${id}`));
  const footer = lines.findLastIndex((line) => line.startsWith('Reported:'));
  const title = lines[header + 1];
  const [category] = textLines(/<span\b[^<>]*>([^<]*)<\/span>\s*<\/div>/.exec(html)?.[1] ?? '');
  const reported = isoDate(lines[footer], 'Reported');
  const updated = isoDate(lines[footer], 'Last updated');
  if (header < 0 || !title || !category || !reported || !updated) throw unrecognised();
  return {
    id,
    title,
    category,
    text: lines
      .slice(header + 2, footer)
      .filter((line) => line !== 'Show details')
      .join('\n'),
    reported,
    updated,
    url: `${articleUrl}#issue-${id}`,
  };
}

/** `Reported: 19/11/2026` as `2026-11-19`. */
function isoDate(line: string | undefined, label: string): string | undefined {
  const [, day, month, year] =
    new RegExp(`${label}: (\\d{2})/(\\d{2})/(\\d{4})`).exec(line ?? '') ?? [];
  return year && `${year}-${month}-${day}`;
}

const ENTITIES: ReadonlyMap<string, string> = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['nbsp', ' '],
]);

/** HTML as lines of plain text. A picture becomes `[image]`, so that a reader knows the page shows more. */
function textLines(html: string): string[] {
  return html
    .replace(/<!--[\s\S]*?(?:-->|$)|<(script|style)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/<img\b[^<>]*>/gi, '[image]')
    .replace(
      /<\/?(?:br|div|p|hr|li|[ou]l|h\d|t[dhr]|table|summary|blockquote|pre)\b[^<>]*>/gi,
      '\n',
    )
    .replace(/<[^<>]*>/g, '')
    .replace(/&(?:#(\d+)|#x([\da-f]+)|([a-z]+));/gi, (entity, decimal, hex, name) => {
      const code = decimal ? Number(decimal) : Number.parseInt(hex, 16);
      return (code <= 0x10ffff ? String.fromCodePoint(code) : ENTITIES.get(name)) ?? entity;
    })
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line !== '');
}
