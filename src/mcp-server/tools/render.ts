/**
 * @fileoverview The text of every answer. `formatAnswer()` lays out any output object under its own field names, so a field
 * a tool adds is in the text without further work, and published strings are escaped in one place.
 * @module mcp-server/tools/render
 */

import type { ContentBlock } from '@cyanheads/mcp-ts-core';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';

/** Fields that open the text, in this order. */
const OPENING = ['outcome', 'window', 'pending_files', 'unresolved', 'notes'];
/** Fields that close it, after the tool's own. */
const CLOSING = ['rows', 'total_rows', 'next_offset', 'staged', 'coverage', 'areas', 'source'];

/** Longer text gets a line of its own in a record. */
const SHORT_TEXT = 80;

type Fields = Record<string, unknown>;
type Cell = [name: string, value: unknown];

/** An entry of a list. `key` says which outer entry it belongs to when the list is inside another. */
interface Entry {
  fields: Fields;
  key: Cell[];
}

/**
 * The `format` of every tool: outcome, window and notes, then the tool's own fields in the order of its output schema, then
 * rows, staged table, coverage, areas and source. Lists of objects are tables, and a list inside such a list is a table of
 * its own that repeats the outer entry's first field. Lists named in `records` are written out entry by entry instead, for
 * entries with many fields or long text. A null is written as `null`; a field that is left out is an empty cell.
 */
export function formatAnswer(
  result: object,
  { records = [] }: { records?: readonly string[] } = {},
): ContentBlock[] {
  const fields = new Map<string, unknown>(Object.entries(result));
  const placed = new Set([...OPENING, ...CLOSING]);
  const own = [...fields.keys()].filter((name) => !placed.has(name));

  const blocks: string[] = [];
  let line: string[] = [];
  const endLine = () => {
    if (line.length > 0) blocks.push(line.join(' · '));
    line = [];
  };
  for (const names of [OPENING, own, CLOSING]) {
    for (const name of names) {
      const value = fields.get(name);
      const isEmpty = Array.isArray(value) && value.length === 0;
      if (value === undefined || (isEmpty && names === OPENING)) continue;
      if (isEmpty && name === 'rows') {
        line.push('**rows:** none on this page');
      } else if (name === 'notes' && Array.isArray(value)) {
        endLine();
        blocks.push(`**notes**\n\n${value.map((note) => `- ${inline(note)}`).join('\n')}`);
      } else if (isObjectList(value)) {
        endLine();
        blocks.push(
          `## ${escapeMarkdownInline(name)}`,
          ...listBlocks(name, value.map(unkeyed), records.includes(name)),
        );
      } else if (isNested(value)) {
        endLine();
        blocks.push(`## ${escapeMarkdownInline(name)}`, ...objectBlocks(name, value));
      } else {
        line.push(label([name, value]));
      }
    }
    endLine();
  }
  return [{ type: 'text', text: blocks.join('\n\n') }];
}

function unkeyed(fields: Fields): Entry {
  return { fields, key: [] };
}

/** An object as one line of labels, then its lists. */
function objectBlocks(name: string, value: Fields): string[] {
  const { cells, lists } = split(value);
  return [
    ...(cells.length > 0 ? [cells.map(label).join(' · ')] : []),
    ...lists.flatMap(([field, inner]) => innerList(`${name}.${field}`, inner.map(unkeyed))),
  ];
}

function innerList(path: string, entries: readonly Entry[]): string[] {
  return [`### ${escapeMarkdownInline(path)}`, ...listBlocks(path, entries, false)];
}

function listBlocks(path: string, entries: readonly Entry[], asRecords: boolean): string[] {
  const parts = entries.map(({ fields, key }) => {
    const { cells, lists } = split(fields);
    // A field with the name of a key column gets a column of its own, headed by its path.
    const taken = new Set(key.map(([name]) => name));
    const own = cells.map(
      ([name, value]): Cell => [taken.has(name) ? `${path}.${name}` : name, value],
    );
    return { cells: [...key, ...own], lists, key: [...key, ...keyOf(cells)] };
  });

  // A table row ends at a line break, so text that has one can only stand in a record.
  if (asRecords || parts.some(({ cells }) => cells.some(([, value]) => hasBreak(value)))) {
    return parts.flatMap(({ cells, lists }) => [
      ...recordBlocks(cells),
      ...lists.flatMap(([field, inner]) => [
        `**${escapeMarkdownInline(field)}**`,
        ...listBlocks(`${path}.${field}`, inner.map(unkeyed), false),
      ]),
    ]);
  }

  const nested = new Map<string, Entry[]>();
  for (const { key, lists } of parts) {
    for (const [field, inner] of lists) {
      const group = nested.get(field) ?? [];
      for (const fields of inner) group.push({ fields, key });
      nested.set(field, group);
    }
  }
  return [
    table(parts.map(({ cells }) => cells)),
    ...[...nested].flatMap(([field, group]) => innerList(`${path}.${field}`, group)),
  ];
}

/** What tells an entry from the others: its first field, and its dataset, since an area has a coverage entry for each. */
function keyOf(cells: readonly Cell[]): Cell[] {
  return cells.filter(([name], i) => i === 0 || name === 'dataset');
}

/** An entry's fields that fit a cell, those of nested objects as `parent.child`, and its lists of objects. Empty lists are left out. */
function split(fields: Fields, prefix = ''): { cells: Cell[]; lists: [string, Fields[]][] } {
  const cells: Cell[] = [];
  const lists: [string, Fields[]][] = [];
  for (const [field, value] of Object.entries(fields)) {
    const name = prefix + field;
    if (value === undefined || (Array.isArray(value) && value.length === 0)) continue;
    if (isObjectList(value)) {
      lists.push([name, value]);
    } else if (isNested(value)) {
      const inner = split(value, `${name}.`);
      cells.push(...inner.cells);
      lists.push(...inner.lists);
    } else {
      cells.push([name, value]);
    }
  }
  return { cells, lists };
}

/** A heading from the first field, the short fields on one line, and each long text on its own. */
function recordBlocks([first, ...rest]: readonly Cell[]): string[] {
  if (!first) return [];
  const isLong = ([, value]: Cell) =>
    typeof value === 'string' && (value.length > SHORT_TEXT || hasBreak(value));
  const short = rest.filter((cell) => !isLong(cell));
  return [
    hasBreak(first[1])
      ? label(first)
      : `### ${escapeMarkdownInline(first[0])}: ${inline(first[1])}`,
    ...(short.length > 0 ? [short.map(label).join(' · ')] : []),
    ...rest.filter(isLong).map(label),
  ];
}

/** Columns are the fields of all rows together, each new one placed after the field before it in its row. */
function table(rows: readonly (readonly Cell[])[]): string {
  const columns: string[] = [];
  for (const cells of rows) {
    let after = 0;
    for (const [name] of cells) {
      const at = columns.indexOf(name);
      if (at === -1) columns.splice(after, 0, name);
      after = (at === -1 ? after : at) + 1;
    }
  }
  const tableRow = (cells: readonly string[]) => `| ${cells.join(' | ')} |`;
  return [
    tableRow(columns.map(escapeMarkdownInline)),
    tableRow(columns.map(() => '---')),
    ...rows.map((cells) => {
      const values = new Map(cells);
      return tableRow(columns.map((name) => (values.has(name) ? inline(values.get(name)) : '')));
    }),
  ].join('\n');
}

function label([name, value]: Cell): string {
  // A list to replay can contain names with commas or look like a JSON array itself.
  const asJson =
    (name === 'remaining_units' || name.startsWith('arguments.')) &&
    Array.isArray(value) &&
    value.some(
      (item) => typeof item === 'string' && (item.startsWith('[') || /[,\r\n]/.test(item)),
    );
  return `**${escapeMarkdownInline(name)}:** ${inline(asJson ? JSON.stringify(value) : value)}`;
}

function isObject(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A list that becomes a table. Any other list is written in place. */
function isObjectList(value: unknown): value is Fields[] {
  return Array.isArray(value) && value.length > 0 && value.every(isObject);
}

/** An object whose fields are written one by one. A point or a pair of bounds is written in place. */
function isNested(value: unknown): value is Fields {
  return isObject(value) && !pairOf(value);
}

/** A point as value and start, a pair of bounds as from and to; undefined for any other object. */
function pairOf(value: object): { first: unknown; second: unknown; word: string } | undefined {
  if (Object.keys(value).length !== 2) return;
  if ('value' in value && 'start' in value) {
    return { first: value.value, word: 'at', second: value.start };
  }
  if ('from' in value && 'to' in value) return { first: value.from, word: 'to', second: value.to };
  return;
}

/** Times, codes and single words, which are most of a table's cells: nothing in them is Markdown. */
const PLAIN = /^[A-Za-z0-9][A-Za-z0-9:+-]*$/;

function inline(value: unknown): string {
  if (typeof value === 'string') {
    if (PLAIN.test(value)) return value;
    return /^https?:\/\/[^\s<>|\\]+$/.test(value) ? `<${value}>` : escapeMarkdownInline(value);
  }
  if (Array.isArray(value)) return value.length > 0 ? value.map(inline).join(', ') : 'none';
  if (!isObject(value)) return String(value);
  const pair = pairOf(value);
  // Only SQL results hold other objects here: one inside a list of mixed values.
  if (!pair) return escapeMarkdownInline(JSON.stringify(value));
  return `${inline(pair.first)} ${pair.word} ${inline(pair.second)}`;
}

function hasBreak(value: unknown): boolean {
  return typeof value === 'string'
    ? /[\r\n]/.test(value)
    : Array.isArray(value) && value.some(hasBreak);
}
