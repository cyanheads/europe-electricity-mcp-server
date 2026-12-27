/**
 * @fileoverview Arguments as clients send them: numbers, switches and lists as text, other spellings, blanks and aliases.
 * @module tests/mcp-server/tools/inputs.test
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AREA_ALIASES,
  AREAS_ALIASES,
  areaInput,
  areasInput,
  choiceInput,
  choicesInput,
  flagInput,
  gapsLimitInput,
  INPUT_OPTIONS,
  integersInput,
  listInput,
  numberInput,
  offsetInput,
  optionalChoiceInput,
  requiredChoiceInput,
  requiredListInput,
  resolutionInput,
  resolveAreaInput,
  resolveFuelInput,
  stageInput,
  textInput,
  WINDOW_ALIASES,
  windowInputs,
} from '@/mcp-server/tools/inputs.js';

/** A tool that returns its arguments as its handler sees them. */
function echo(
  input: z.ZodObject,
  inputAliases: Record<string, string> = {},
): (args: Record<string, unknown>) => Promise<{ error?: any; seen?: any }> {
  const definition = tool('echo_input', {
    description: 'Returns its arguments.',
    annotations: { readOnlyHint: true },
    input,
    inputAliases,
    output: z.object({ seen: z.string().describe('The arguments, as JSON.') }),
    handler: (args) => ({ seen: JSON.stringify(args) }),
    format: ({ seen }) => [{ type: 'text', text: seen }],
  });
  return async (args) => {
    const { isError, structuredContent } = await runToolContract(definition, args, {
      input: INPUT_OPTIONS,
    });
    const answer = structuredContent as any;
    return isError ? { error: answer.error } : { seen: JSON.parse(answer.seen) };
  };
}
const send = async (field: z.ZodType, value: unknown): Promise<any> => {
  const { error, seen } = await echo(z.object({ field }))({ field: value });
  return error ? error.data.reason : seen.field;
};
const REFUSED = 'invalid_arguments';

describe('a number', () => {
  it.each<[unknown, unknown]>([
    [12.5, 12.5],
    ['12.5', 12.5],
    [' -3 ', -3],
    ['0', 0],
    ['', undefined],
    ['  ', undefined],
    ['12,5', REFUSED],
    ['0x10', REFUSED],
    ['1e3', REFUSED],
    ['012', REFUSED],
    ['ten', REFUSED],
    ['NaN', REFUSED],
    ['Infinity', REFUSED],
    [true, REFUSED],
  ])('sent as %j is read as %j', async (sent, read) => {
    expect(await send(numberInput('A number.'), sent)).toEqual(read);
  });

  it('of rows to skip is whole and not below 0', async () => {
    expect(await send(offsetInput, '40')).toBe(40);
    expect(await send(offsetInput, '')).toBe(0);
    expect(await send(offsetInput, undefined)).toBe(0);
    expect(await send(offsetInput, -1)).toBe(REFUSED);
    expect(await send(offsetInput, 1.5)).toBe(REFUSED);
  });

  describe('of gaps per coverage entry', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it.each<[unknown, unknown]>([
      [0, 0],
      [10, 10],
      ['0', 0],
      ['10', 10],
      [' 25 ', 25],
      [100_000, 100_000],
      ['', undefined],
      ['   ', undefined],
      [undefined, undefined],
      [-1, REFUSED],
      ['-1', REFUSED],
      [1.5, REFUSED],
      ['1.5', REFUSED],
      ['all', REFUSED],
      ['NaN', REFUSED],
      ['Infinity', REFUSED],
      [true, REFUSED],
    ])('sent as %j is read as %j', async (sent, read) => {
      expect(await send(gapsLimitInput, sent)).toEqual(read);
    });

    it('rejects null directly and carries no maximum even when EUROGRID_CLAMP_LIMITS=false', async () => {
      expect(gapsLimitInput.safeParse(null).success).toBe(false);
      vi.stubEnv('EUROGRID_CLAMP_LIMITS', 'false');
      expect(await send(gapsLimitInput, 50_000)).toBe(50_000);
      const schema = z.toJSONSchema(z.object({ gaps_limit: gapsLimitInput }), { io: 'input' })
        .properties?.gaps_limit as { maximum?: number; minimum?: number; type?: string };
      expect(schema).toMatchObject({ type: 'integer', minimum: 0 });
      expect(schema).not.toHaveProperty('maximum');
    });
  });
});

describe('a switch', () => {
  it.each<[unknown, unknown]>([
    [true, true],
    ['true', true],
    [' TRUE ', true],
    ['False', false],
    [false, false],
    ['', false],
    [undefined, false],
    ['yes', REFUSED],
    [1, REFUSED],
  ])('sent as %j is read as %j', async (sent, read) => {
    expect(await send(flagInput('A switch.'), sent)).toBe(read);
    expect(await send(stageInput, sent)).toBe(read);
  });
});

describe('a text', () => {
  it('does not drop a blank filter that the field itself refuses', async () => {
    expect(await send(z.string().min(1).optional(), '')).toBe(REFUSED);
  });

  it('is trimmed, and blank means left out', async () => {
    const field = textInput('A text.');
    expect(await send(field, ' river  water ')).toBe('river  water');
    expect(await send(field, ' ')).toBeUndefined();
    expect(await send(field, '7')).toBe('7');
    expect(await send(field, 7)).toBe('7');
    expect(await send(field, ['7'])).toBe(REFUSED);
  });
});

describe('a name or text', () => {
  it('has at most 200 characters, and the message says so', async () => {
    const longest = 'n'.repeat(200);
    const fields = {
      area: areaInput('An area.'),
      names: requiredListInput('Names.'),
      some: listInput('Names.'),
      text: textInput('A text.'),
    };
    for (const [name, field] of Object.entries(fields)) {
      const ask = echo(z.object({ [name]: field }));
      const { seen } = await ask({ [name]: longest });
      expect([seen[name]].flat()).toEqual([longest]);
      const { error } = await ask({ [name]: `${longest}n` });
      expect(error.data.reason).toBe(REFUSED);
      expect(error.message).toContain('At most 200 characters.');
    }
  });
});

describe('a choice', () => {
  it.each([
    ['hourly', 'hour'],
    ['1h', 'hour'],
    ['60 min', 'hour'],
    ['Daily', 'day'],
    ['1d', 'day'],
    ['weekly', 'week'],
    ['monthly', 'month'],
    ['quarterly', REFUSED],
    ['constructor', REFUSED],
  ])('of row size sent as %s is read as %s', async (sent, read) => {
    expect(await send(resolutionInput(), sent)).toBe(read);
  });

  it('reads other spellings where the field has them, and does not list them', async () => {
    const field = choiceInput(['fuel', 'offshore_grid'], 'fuel', 'A choice.', {
      offshore: 'offshore_grid',
      'power plants': 'fuel',
    });
    expect(await send(field, 'Offshore')).toBe('offshore_grid');
    expect(await send(field, 'power-plants')).toBe('fuel');
    expect(await send(field, 'offshore_grid')).toBe('offshore_grid');
    expect(JSON.stringify(z.toJSONSchema(field, { io: 'input' }))).not.toContain('power');
  });

  const OPTIONS = ['fuel', 'offshore_grid'] as const;

  it.each<[unknown, unknown]>([
    ['offshore_grid', 'offshore_grid'],
    ['Offshore Grid', 'offshore_grid'],
    ['offshore-grid', 'offshore_grid'],
    ['OFFSHOREGRID', 'offshore_grid'],
    ['offshore', REFUSED],
    [3, REFUSED],
  ])('sent as %j is read as %j', async (sent, read) => {
    expect(await send(choiceInput(OPTIONS, 'fuel', 'A choice.'), sent)).toBe(read);
    expect(await send(optionalChoiceInput(OPTIONS, 'A choice.'), sent)).toBe(read);
    expect(await send(requiredChoiceInput(OPTIONS, 'A choice.'), sent)).toBe(read);
  });

  it('left blank is the default, nothing, or refused, as the field has it', async () => {
    for (const blank of ['', ' ', undefined]) {
      expect(await send(choiceInput(OPTIONS, 'fuel', 'A choice.'), blank)).toBe('fuel');
      expect(await send(optionalChoiceInput(OPTIONS, 'A choice.'), blank)).toBeUndefined();
      expect(await send(requiredChoiceInput(OPTIONS, 'A choice.'), blank)).toBe(REFUSED);
    }
  });

  it('of several takes any number of them', async () => {
    const field = choicesInput(OPTIONS, 'Choices.');
    expect(await send(field, 'Fuel, offshore grid')).toEqual(['fuel', 'offshore_grid']);
    expect(await send(field, ['FUEL', ''])).toEqual(['fuel']);
    expect(await send(field, '')).toEqual([]);
    expect(await send(field, ['fuel', 'wind'])).toBe(REFUSED);
  });

  it('of row size is an hour unless the tool says otherwise', async () => {
    expect(await send(resolutionInput(), undefined)).toBe('hour');
    expect(await send(resolutionInput('native'), undefined)).toBe('native');
    expect(await send(resolutionInput(), 'Week')).toBe('week');
    expect(await send(resolutionInput(), 'minute')).toBe(REFUSED);
  });
});

describe('a list', () => {
  it.each<[unknown, unknown]>([
    [
      ['NO2', 'DK1'],
      ['NO2', 'DK1'],
    ],
    ['NO2', ['NO2']],
    ['NO2, DK1,', ['NO2', 'DK1']],
    ['["NO2", "DK1"]', ['NO2', 'DK1']],
    [[' NO2 ', '', '  '], ['NO2']],
    // A name that holds a comma stays whole in a real list.
    [['Bosnia, Herzegovina'], ['Bosnia, Herzegovina']],
    ['', undefined],
    [[], undefined],
    [[''], undefined],
    [' , ', REFUSED],
    [[1], ['1']],
    [{ name: 'NO2' }, REFUSED],
  ])('sent as %j is read as %j', async (sent, read) => {
    expect(await send(listInput('Names.'), sent)).toEqual(read);
    expect(await send(areasInput('Omit for all.'), sent)).toEqual(read);
    expect(await send(requiredListInput('Names.'), sent)).toEqual(read ?? REFUSED);
  });

  it('without a name, or with too many, says what to do', async () => {
    const messageOf = async (field: z.ZodType, value: unknown) =>
      (await echo(z.object({ areas: field }))({ areas: value })).error.message;
    for (const none of [[], [''], '', undefined]) {
      expect(await messageOf(requiredListInput('Names.'), none)).toContain(
        'At least one name is needed.',
      );
    }
    const many = Array.from({ length: 1001 }, (_, i) => `n${i}`);
    expect(await messageOf(listInput('Names.'), many)).toContain(
      'At most 100 in one call. Split the list into several calls.',
    );
    expect(await messageOf(requiredListInput('Names.'), many)).toContain('At most 1000');
  });

  it('counts distinct trimmed items before enforcing each limit', async () => {
    const repeated = Array(101).fill(' NO2 ');
    expect(await send(areasInput('Areas.'), [...repeated, 'NO2', 'no2'])).toEqual(['NO2', 'no2']);
    expect(await send(integersInput('Years.'), Array(101).fill(2026))).toEqual([2026]);
    const choices = choicesInput(['actuals', 'outages'], 'Include.');
    expect(await send(choices, 'actuals,actuals,outages')).toEqual(['actuals', 'outages']);
    expect(await send(choices, ', ,')).toBe(REFUSED);
  });

  it('holds at most 100 names', async () => {
    const names = Array.from({ length: 101 }, (_, i) => `n${i}`);
    expect(await send(listInput('Names.'), names.slice(1))).toHaveLength(100);
    expect(await send(listInput('Names.'), names)).toBe(REFUSED);
    expect(await send(listInput('Names.'), names.join())).toBe(REFUSED);
    expect(await send(requiredListInput('Names.'), names)).toEqual(names);
    expect(
      await send(
        integersInput('Years.'),
        names.map((_, i) => i),
      ),
    ).toBe(REFUSED);
  });

  it.each<[unknown, unknown]>([
    [
      [2025, 2026],
      [2025, 2026],
    ],
    [2026, [2026]],
    ['2025, 2026', [2025, 2026]],
    [
      ['2025', 2026],
      [2025, 2026],
    ],
    [0, [0]],
    ['', undefined],
    [2026.5, REFUSED],
    ['2026-07', REFUSED],
  ])('of whole numbers sent as %j is read as %j', async (sent, read) => {
    expect(await send(integersInput('Years.'), sent)).toEqual(read);
  });

  it('of one area is that area where a tool reads one', async () => {
    const field = areaInput('An area.');
    expect(await send(field, ' NO2 ')).toBe('NO2');
    expect(await send(field, ['NO2'])).toBe('NO2');
    expect(await send(field, ['NO2', 'DK1'])).toBe(REFUSED);
    expect(await send(field, ' ')).toBe(REFUSED);
  });
});

describe('other names of a field', () => {
  const window = windowInputs({ clock: 'UTC', defaultWindow: 'the newest day', maxDays: 92 });

  it.each([
    ['area', 'areas'],
    ['countries', 'areas'],
    ['country', 'areas'],
    ['zone', 'areas'],
    ['zones', 'areas'],
    ['date', 'to'],
    ['day', 'to'],
    ['end', 'to'],
    ['end_date', 'to'],
    ['to_date', 'to'],
    ['from_date', 'from'],
    ['start', 'from'],
    ['start_date', 'from'],
  ])('%s is read as %s', async (alias, field) => {
    const input = z.object({ areas: areasInput('Omit for all.'), ...window });
    const read = echo(input, { ...AREAS_ALIASES, ...WINDOW_ALIASES });
    const value = field === 'areas' ? ['2026-07-01'] : '2026-07-01';
    expect((await read({ [alias]: '2026-07-01' })).seen).toEqual({ [field]: value });
  });

  it('are taken where one area is read, too', async () => {
    const read = echo(z.object({ area: areaInput('An area.') }), AREA_ALIASES);
    for (const alias of ['areas', 'country', 'zone']) {
      expect((await read({ [alias]: ['NO2'] })).seen).toEqual({ area: 'NO2' });
    }
  });

  it('that no field has are refused by name', async () => {
    const read = echo(z.object(window), WINDOW_ALIASES);
    const { error } = await read({ from: '2026-07-01', until: '2026-07-02' });
    expect(error.data.reason).toBe(REFUSED);
    expect(error.message).toContain('until');
  });
});

describe('a name of an area', () => {
  it('that matches nothing is reported beside one that does', () => {
    const { areas, unresolved } = resolveAreaInput(['Norge', 'Atlantis'], { use: 'national' });
    expect(areas.map(({ record }) => record.code)).toEqual(['NO']);
    expect(unresolved).toMatchObject([{ input: 'Atlantis' }]);
  });

  it('fails when none matches, with the nearest names', () => {
    const fail = (names: string[]) => () => resolveAreaInput(names, { use: 'national' });
    expect(fail(['Atlantis', 'Norwey'])).toThrow(
      expect.objectContaining({
        message: expect.stringMatching(
          /^No area matches "Atlantis".*; "Norwey" \(closest: .*Norway/,
        ),
        data: expect.objectContaining({ reason: 'area_not_found' }),
      }),
    );
  });

  it('left out stands for every area', () => {
    expect(resolveAreaInput(undefined, { use: 'price' }).areas.length).toBeGreaterThan(40);
  });
});

describe('a name of a fuel', () => {
  it('is a fuel, a published name or a group', () => {
    expect(resolveFuelInput(undefined)).toBeUndefined();
    expect(resolveFuelInput(['Wind', 'Fossil Gas'])).toEqual([
      'gas',
      'wind_offshore',
      'wind_onshore',
    ]);
  });

  it('that is none of them fails with all that are', () => {
    expect(() => resolveFuelInput(['wind', 'plutonium', 'tea'])).toThrow(
      expect.objectContaining({
        message: expect.stringMatching(
          /^No fuel or group is called "plutonium", "tea"\. Fuels: .*wind_onshore.* Groups: .*renewable/,
        ),
        data: { reason: 'fuel_not_found', unknown: ['plutonium', 'tea'] },
      }),
    );
  });
});
