/**
 * @fileoverview Checks that an answer's text says all its `structuredContent` does. It reads the text back as a reader would:
 * tables, labelled values, notes and the closing notice, with Markdown escapes undone.
 * @module tests/helpers/surfaces
 */

import type { ToolAnswer } from './use-tools.js';

type Fields = Record<string, unknown>;
type Cell = [name: string, value: unknown];

/** One table row, or the labelled values under one heading. */
interface Place {
  cells: Map<string, string>;
  /** Whether it stands for an entry of a list, as a table row or as a heading of its own. */
  isEntry: boolean;
  /** The list or object it belongs to: `rows`, `source.datasets`. */
  section: string;
  /** The entry whose heading it stands under, for a list written inside a record. */
  under: Place | undefined;
}

/** An entry of a list, with what tells the entry around it from its neighbours. */
interface Entry {
  fields: Fields;
  outer: readonly Cell[];
}

/**
 * What the text lacks, as `path = value`: a value that isn't there, stands under another name or in another entry's row, or a
 * list with more or fewer entries than the data. Empty when both surfaces agree. Empty lists say nothing and are skipped.
 */
export function missingFromText({ data, text }: Pick<ToolAnswer, 'data' | 'text'>): string[] {
  const { notice, ...fields }: Fields = data;
  const { bullets, places, quote } = readText(text, new Set(Object.keys(fields)));
  const missing: string[] = [];

  const { cells, lists } = split(fields);
  for (const [name, value] of cells) {
    const said =
      places.some((place) => cellOf(place, name) === shown(value)) ||
      (Array.isArray(value) && bullets.get(name)?.join('\n') === value.map(shown).join('\n'));
    if (!said) missing.push(`${name} = ${shown(value)}`);
  }
  for (const [name, entries] of lists) {
    const unowned = entries.map((entry): Entry => ({ fields: entry, outer: [] }));
    checkList(name, unowned);
  }
  if (notice !== undefined && quote !== notice) missing.push(`notice = ${notice}`);
  return missing;

  function checkList(path: string, entries: readonly Entry[]): void {
    const found = places.filter(({ isEntry, section }) => isEntry && section === path);
    if (found.length !== entries.length) {
      missing.push(`${path}: ${entries.length} entries, ${found.length} in the text`);
      return;
    }
    const inner = new Map<string, Entry[]>();
    for (const [i, { fields, outer }] of entries.entries()) {
      const place = found[i] as Place;
      const own = split(fields);
      for (const [name, value] of own.cells) {
        if (cellOf(place, `${path}.${name}`) !== shown(value)) {
          missing.push(`${path}[${i}].${name} = ${shown(value)}`);
        }
      }
      // A row of an inner list has to say which outer entry it belongs to.
      for (const [name, value] of outer) {
        const said = [place, place.under].some((each) => each?.cells.get(name) === shown(value));
        if (!said) missing.push(`${path}[${i}] of ${name} ${shown(value)}`);
      }
      // An area has a coverage entry for each dataset, so its name alone doesn't tell them apart.
      const keys = own.cells.filter(([name], nth) => nth === 0 || name === 'dataset');
      for (const [name, children] of own.lists) {
        const group = inner.get(name) ?? [];
        for (const child of children) group.push({ fields: child, outer: keys });
        inner.set(name, group);
      }
    }
    for (const [name, children] of inner) checkList(`${path}.${name}`, children);
  }
}

/** The value a place gives for the field at `path`, which its table heads in full where it has two of the name. */
function cellOf({ cells, isEntry, section }: Place, path: string): string | undefined {
  if (path.startsWith(`${section}.`)) {
    return cells.get(path) ?? cells.get(path.slice(section.length + 1));
  }
  return isEntry ? undefined : cells.get(path);
}

/** The values of an object, those of nested objects as `parent.child`, and its lists of objects. */
function split(fields: Fields, prefix = ''): { cells: Cell[]; lists: [string, Fields[]][] } {
  const cells: Cell[] = [];
  const lists: [string, Fields[]][] = [];
  for (const [field, value] of Object.entries(fields)) {
    const name = prefix + field;
    if (value === undefined || (Array.isArray(value) && value.length === 0)) continue;
    if (Array.isArray(value) && value.every(isFields)) {
      lists.push([name, value]);
    } else if (isFields(value) && !isPair(value)) {
      const inner = split(value, `${name}.`);
      cells.push(...inner.cells);
      lists.push(...inner.lists);
    } else {
      cells.push([name, value]);
    }
  }
  return { cells, lists };
}

function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A value with its start, or two bounds: read in one breath, as `143.32 at 2026-12-22T02:15:00+01:00`. */
function isPair(value: Fields): boolean {
  const names = Object.keys(value).sort().join();
  return names === 'start,value' || names === 'from,to';
}

function shown(value: unknown): string {
  if (Array.isArray(value)) return value.map(shown).join(', ');
  if (!isFields(value)) return String(value).replaceAll(/\r\n?/g, '\n');
  if (!isPair(value)) return JSON.stringify(value);
  return 'value' in value
    ? `${shown(value.value)} at ${shown(value.start)}`
    : `${shown(value.from)} to ${shown(value.to)}`;
}

const LABEL = /(?:^| · )\*\*((?:\\.|[^*\\])+):\*\* ?/g;

/** `topFields` are the answer's own fields, which can follow a list without a heading between them. */
function readText(text: string, topFields: ReadonlySet<string>) {
  const places: Place[] = [];
  const bullets = new Map<string, string[]>();
  let quote: string | undefined;
  let section = '';
  /** Name of the list that a bare `**name**` announces. */
  let announced: string | undefined;
  /** What further labels are added to. */
  let open: Place | undefined;
  /** The last entry that has a heading, and so may hold lists of its own. */
  let record: Place | undefined;

  for (const block of text.split(/\n{2,}/)) {
    const [, marks, title = ''] = /^(#{2,3}) ([\s\S]*)$/.exec(block) ?? [];
    const [, name, value = ''] = /^((?:\\.|[^:\\])+): ([\s\S]*)$/.exec(title) ?? [];
    if (marks === '###' && name) {
      section = record?.section ?? section;
      open = {
        cells: new Map([[plain(name), plain(value)]]),
        isEntry: true,
        section,
        under: undefined,
      };
      record = open;
      places.push(open);
      announced = undefined;
    } else if (marks) {
      section = plain(title);
      open = undefined;
      announced = undefined;
      if (marks === '##') record = undefined;
    } else if (block.startsWith('| ')) {
      const [head = [], , ...rows] = block.split('\n').map(cellsOf);
      const own = announced === undefined ? section : `${section}.${announced}`;
      for (const row of rows) {
        const cells = new Map(head.map((column, i) => [column, row[i] ?? '']));
        places.push({ cells, isEntry: true, section: own, under: record });
      }
      open = undefined;
    } else if (block.startsWith('- ') && announced !== undefined) {
      bullets.set(announced, block.slice(2).split('\n- ').map(plain));
    } else if (block.startsWith('> ')) {
      quote = plain(block.slice(2));
    } else {
      const labels = [...block.matchAll(LABEL)];
      if (labels.length === 0) announced = plain(/^\*\*(.+)\*\*$/.exec(block)?.[1] ?? '');
      const cells = labels.map((match, i): [string, string] => [
        plain(match[1] ?? ''),
        plain(block.slice(match.index + match[0].length, labels[i + 1]?.index)),
      ]);
      if (cells.length === 0) continue;
      const isEntry = section !== '' && !cells.every(([label]) => topFields.has(label));
      if (!open || open.isEntry !== isEntry || cells.some(([label]) => open?.cells.has(label))) {
        open = { cells: new Map(), isEntry, section, under: undefined };
        places.push(open);
      }
      for (const [label, said] of cells) open.cells.set(label, said);
    }
  }
  return { bullets, places, quote };
}

function cellsOf(line: string): string[] {
  return line
    .split(/(?<!\\)\|/)
    .slice(1, -1)
    .map((cell) => plain(cell.trim()));
}

/** Text as it renders: escapes, character references and link brackets undone. */
function plain(markdown: string): string {
  return markdown.replaceAll(
    /\\([!-/:-@[-`{-~\n])|&#(\d+);|<(https?:\/\/[^\s<>]+)>/g,
    (_, escaped?: string, code?: string, url?: string) =>
      escaped ?? url ?? String.fromCodePoint(Number(code)),
  );
}
