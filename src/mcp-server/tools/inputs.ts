/**
 * @fileoverview The inputs the tools share, and the two that are names to look up: areas and fuels. In every field built
 * here a blank string means the argument was left out, and text that spells a number, a boolean or a list is read as one.
 * @module mcp-server/tools/inputs
 */

import { z } from '@cyanheads/mcp-ts-core';
import { notFound, validationError } from '@cyanheads/mcp-ts-core/errors';
import { FUELS, resolveFuels } from '@/data/fuels.js';
import { normalizeName } from '@/services/areas/normalize.js';
import { resolveAreas } from '@/services/areas/resolve.js';
import type { AreaResolution, AreaUse, DatasetId, Span } from '@/services/types.js';

/** Only the field's own parser can decide whether a blank means no filter. */
export const INPUT_OPTIONS = { blankAsUnset: false } as const;

/** Names served in one call. Only unit generation can return a remainder. */
export const MAX_LIST = 100;
const MAX_UNITS = 1000;
const TOO_MANY = `At most ${MAX_LIST} in one call. Split the list into several calls.`;
/** Longest name or text that an argument takes. The longest published name has 191 characters. */
const MAX_TEXT = 200;
const text = z.string().max(MAX_TEXT, `At most ${MAX_TEXT} characters.`);

/** An argument as sent, with a blank string as undefined and other text put through `read`. */
export function sentValue(value: unknown, read: (text: string) => unknown = (text) => text) {
  if (typeof value !== 'string') return value;
  const text = value.trim();
  return text === '' ? undefined : read(text);
}

/** The number a text spells, or the text itself when it isn't exactly how that number is written. */
export function spelledNumber(text: string): number | string {
  return String(Number(text)) === text ? Number(text) : text;
}

function spelledBoolean(text: string): boolean | string {
  const word = text.toLowerCase();
  return word === 'true' || (word === 'false' ? false : text);
}

/** Items of a list, blank ones dropped. One text is split at its commas; a JSON array in a text is left to the framework. */
function sentList(example: string, read: (text: string) => unknown = (text) => text) {
  return (value: unknown, ctx: z.RefinementCtx) => {
    const items = sentValue(value, (text) => (text.startsWith('[') ? text : text.split(',')));
    if (!Array.isArray(items)) return items;
    const kept = new Set(items.map((item) => sentValue(item, read)));
    kept.delete(undefined);
    if (kept.size > 0) return [...kept];
    if (typeof value === 'string') {
      ctx.addIssue({
        code: 'custom',
        message: `Give at least one item, for example "${example}".`,
      });
    }
    return;
  };
}

/** Reads a choice in any case, with or without spaces, hyphens and underscores. `spellings` are other words for an option. */
function optionOf(
  options: readonly string[],
  spellings: Readonly<Record<string, string>> = {},
): (text: string) => string {
  const fold = (text: string) => text.toLowerCase().replace(/[\s_-]+/g, '');
  const known = [...Object.entries(spellings), ...options.map((option) => [option, option])];
  const byFold = new Map(known.map(([word = '', option = '']) => [fold(word), option]));
  return (text) => byFold.get(fold(text)) ?? text;
}

/** Optional text. */
export function textInput(description: string) {
  return z.preprocess((value) => sentValue(value), text.optional()).describe(description);
}

/** Word searches must have a key after folding accents and punctuation. */
export function wordInput(example: string, description: string) {
  return textInput(description)
    .refine((value) => value === undefined || normalizeName(value) !== '', {
      message: `Include letters or digits, for example "${example}".`,
    })
    .describe(`${description} Include letters or digits.`);
}

/** Optional number. */
export function numberInput(description: string) {
  return z
    .preprocess((value) => sentValue(value, spelledNumber), z.number().optional())
    .describe(description);
}

/** A switch that is off unless it is sent. */
export function flagInput(description: string) {
  return z
    .preprocess((value) => sentValue(value, spelledBoolean), z.boolean().default(false))
    .describe(description);
}

/** One of `options`, `fallback` when left out. `spellings` maps other words that callers use to the option they mean. */
export function choiceInput<const T extends readonly [string, ...string[]]>(
  options: T,
  fallback: NoInfer<T[number]>,
  description: string,
  spellings?: Readonly<Record<string, NoInfer<T[number]>>>,
) {
  const choice = z.enum(options).default(() => fallback);
  const read = optionOf(options, spellings);
  return z.preprocess((value) => sentValue(value, read), choice).describe(description);
}

/** One of `options`, which has to be there. */
export function requiredChoiceInput<const T extends readonly [string, ...string[]]>(
  options: T,
  description: string,
) {
  return z
    .preprocess((value) => sentValue(value, optionOf(options)), z.enum(options))
    .describe(description);
}

/** One of `options`, or undefined when left out. */
export function optionalChoiceInput<const T extends readonly [string, ...string[]]>(
  options: T,
  description: string,
) {
  return z
    .preprocess((value) => sentValue(value, optionOf(options)), z.enum(options).optional())
    .describe(description);
}

/** Any number of `options`, none when left out. */
export function choicesInput<const T extends readonly [string, ...string[]]>(
  options: T,
  description: string,
) {
  return z
    .preprocess(sentList(options[0], optionOf(options)), z.array(z.enum(options)).default([]))
    .describe(`${description} Give distinct items, not commas alone.`);
}

/** An optional list of names. An empty one counts as left out. */
export function listInput(description: string, example = 'gas') {
  return z
    .preprocess(sentList(example), z.array(text).max(MAX_LIST, TOO_MANY).optional())
    .describe(`${description} Up to ${MAX_LIST} distinct names. Commas alone are invalid.`);
}

/** A list of at least one name. */
export function requiredListInput(description: string) {
  const names = z.array(text, {
    error: ({ input }) => (input === undefined ? 'At least one name is needed.' : undefined),
  });
  return z
    .preprocess(
      sentList('Flamanville'),
      names
        .min(1)
        .max(MAX_UNITS, `At most ${MAX_UNITS} distinct names. Split the list into several calls.`),
    )
    .describe(
      `${description} Up to ${MAX_UNITS} distinct names. The first ${MAX_LIST} are served, the rest returned in remaining_units.`,
    );
}

/** An optional list of whole numbers. */
export function integersInput(description: string) {
  const parse = sentList('2026', spelledNumber);
  return z
    .preprocess(
      (value, ctx) => parse(typeof value === 'number' ? [value] : value, ctx),
      z.array(z.number().int()).max(MAX_LIST, TOO_MANY).optional(),
    )
    .describe(`${description} Up to ${MAX_LIST} distinct years. Commas alone are invalid.`);
}

const AREAS_TEXT =
  'Countries, price zones, zone codes or EIC codes in any spelling: "Germany", "DE-LU", "no2", "Southern Norway", "10YNO-2--------T".';

/** `areas`. `omission` states what leaving it out means: "Omit for every price zone." */
export function areasInput(omission: string) {
  return listInput(`${AREAS_TEXT} ${omission}`, 'France');
}

/** `area`, for a tool that reads one. A list of one name is that name. */
export function areaInput(description: string) {
  return z
    .preprocess(
      (value) => (Array.isArray(value) && value.length === 1 ? value[0] : value),
      text.trim().min(1),
    )
    .describe(description);
}

/** `inputAliases` of a tool with `areas`: what the other tools and other data sources call it. */
export const AREAS_ALIASES = {
  area: 'areas',
  countries: 'areas',
  country: 'areas',
  zone: 'areas',
  zones: 'areas',
} as const;

/** `inputAliases` of a tool with `area`. */
export const AREA_ALIASES = { areas: 'area', country: 'area', zone: 'area' } as const;

/** `inputAliases` of a tool with `windowInputs()`. A date alone is one day, which is what `to` alone means. */
export const WINDOW_ALIASES = {
  date: 'to',
  day: 'to',
  end: 'to',
  end_date: 'to',
  from_date: 'from',
  start: 'from',
  start_date: 'from',
  to_date: 'to',
} as const;

/**
 * `from` and `to`, to spread into the input. `clock` completes "Dates are whole days in …", `defaultWindow` completes
 * "Omit both for …", and `openEnd` "Without `to`, the window …" where that isn't the newest published interval.
 */
export function windowInputs({
  clock,
  defaultWindow,
  maxDays,
  openEnd = 'runs to the newest published interval',
}: {
  clock: string;
  defaultWindow: string;
  maxDays: number;
  openEnd?: string;
}) {
  return {
    from: textInput(
      `Start of the window: a date (2026-07-07), a month (2026-07), "today", "yesterday", "tomorrow", "now", or a timestamp (2026-07-07T13:00+02:00). Dates are whole days in ${clock}. Without \`to\`, the window ${openEnd}. Omit both for ${defaultWindow}. At most ${maxDays} days.`,
    ),
    to: textInput(
      'End of the window, in the same forms. A date or month is included whole; a timestamp is where the window stops. Without `from`, only that day is read.',
    ),
  };
}

/** `resolution`, by the hour unless `fallback` says otherwise. */
export function resolutionInput(fallback: 'hour' | 'native' = 'hour') {
  return choiceInput(
    ['native', 'hour', 'day', 'week', 'month'],
    fallback,
    'Row size. native is the published interval; the others are time-weighted means. Summaries always use published intervals.',
    {
      '1d': 'day',
      '1h': 'hour',
      '60min': 'hour',
      daily: 'day',
      hourly: 'hour',
      monthly: 'month',
      weekly: 'week',
    },
  );
}

/** `offset`. */
export const offsetInput = z
  .preprocess((value) => sentValue(value, spelledNumber), z.number().int().min(0).default(0))
  .describe(
    'Rows to skip. For the next page pass `next_offset` with the same arguments and, where the answer has one, the returned `window`.',
  );

/** `gaps_limit`. */
export const gapsLimitInput = z
  .preprocess((value) => sentValue(value, spelledNumber), z.number().int().min(0).optional())
  .meta({
    description:
      'Gaps to list per coverage entry. Default shares 100 gaps across entries with gaps, at least 3 each. 0 lists none; coverage still counts them in gaps_total.',
    maximum: undefined,
  });

/** `stage`. Rows go to the table through `stageWindow()`. */
export const stageInput = flagInput(
  'Also put every row of the window, at published resolution, in a table for SQL with eurogrid_dataframe_query. At most 2,000,000 rows.',
);

/**
 * The areas the caller named, or every area of that use when `inputs` is undefined. Pass the dataset the tool reads, so
 * that an area which stopped publishing it is clipped or reported. Names that match nothing are listed in `unresolved`;
 * when no name matches, fails as `area_not_found` with the nearest names.
 */
export function resolveAreaInput(
  inputs: readonly string[] | undefined,
  opts: { dataset?: DatasetId; use: AreaUse; window?: Span },
): AreaResolution {
  const resolution = resolveAreas(inputs, opts);
  if (resolution.areas.length === 0 && resolution.unresolved.length > 0) {
    throw notFound(`No area matches ${nameMisses(resolution.unresolved)}.`, {
      reason: 'area_not_found',
      unresolved: resolution.unresolved,
    });
  }
  return resolution;
}

/** The names that matched nothing, each with its near names, for the message that says so. */
export function nameMisses(unresolved: AreaResolution['unresolved']): string {
  return unresolved
    .map(({ closest, input }) =>
      closest.length > 0 ? `"${input}" (closest: ${closest.join(', ')})` : `"${input}"`,
    )
    .join('; ');
}

/** Where a fuel stands in the order of `FUELS`; one this version doesn't know comes after them all. */
export function fuelRank(name: string): number {
  const index = FUELS.findIndex((fuel) => fuel.name === name);
  return index < 0 ? FUELS.length : index;
}

/** The fuels that the names in a `listInput()` stand for, or undefined for all. Fails as `fuel_not_found` when a name is neither. */
export function resolveFuelInput(inputs: readonly string[] | undefined): string[] | undefined {
  if (inputs === undefined) return;
  const { fuels, unknown } = resolveFuels(inputs);
  if (unknown.length > 0) {
    const names = FUELS.map((fuel) => fuel.name).join(', ');
    const groups = [...new Set(FUELS.flatMap((fuel) => fuel.groups))].join(', ');
    throw validationError(
      `No fuel or group is called ${unknown.map((name) => `"${name}"`).join(', ')}. Fuels: ${names}. Groups: ${groups}.`,
      { reason: 'fuel_not_found', unknown },
    );
  }
  return fuels;
}
