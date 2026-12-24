/**
 * @fileoverview Announced data problems beside the gaps they may explain, and none beside the others.
 * @module tests/mcp-server/tools/explain-gaps
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { expect, it } from 'vitest';
import { getPrices } from '@/mcp-server/tools/definitions/get-prices.tool.js';
import type { KnownIssue } from '@/services/types.js';
import { publishedPrices } from '../../fixtures/published/read-published.js';
import { missingFromText } from '../../helpers/surfaces.js';
import { useTools } from '../../helpers/use-tools.js';

const tools = useTools(
  { series: publishedPrices('prices-2026-12-19') },
  { now: '2026-12-24T05:00Z' },
);
const call = { areas: ['DE-LU', 'AT'], from: '2026-12-19', to: '2026-12-19', limit: 0 };
const issue = (id: string, title: string, text = '', reported = '2026-12-19'): KnownIssue => ({
  category: 'Data',
  id,
  reported,
  text,
  title,
  updated: '2026-12-20',
  url: `https://example.org/known-issues#${id}`,
});

it('sets an announcement beside the gap with its title, dates and link', async () => {
  tools.setIssues([
    issue('7', '[19.12.2026] Prices 12.1.D missing | `auction` *failed*'),
    issue('1', '[19.12.2026] Load 6.1.A missing'),
    issue('2', '[19.12.2026] Prices 12.1.D missing for France'),
    issue('3', '[17.12.2026] Prices 12.1.D missing'),
  ]);
  const answer = await tools.call(getPrices, call);
  const [germany, austria] = answer.data.coverage;
  // Not the one on another dataset, on another country or on another day.
  expect(germany.may_explain).toEqual([
    {
      id: '7',
      title: '[19.12.2026] Prices 12.1.D missing | `auction` *failed*',
      reported: '2026-12-19',
      updated: '2026-12-20',
      url: 'https://example.org/known-issues#7',
    },
  ]);
  // A complete series has nothing to explain.
  expect(austria).not.toHaveProperty('may_explain');
  expect(answer.text).toContain('\\[19.12.2026\\] Prices 12.1.D missing \\| \\`auction\\`');
  expect(answer.text).toContain('<https://example.org/known-issues#7>');
  expect(missingFromText(answer)).toEqual([]);
});

it('puts an announcement that names the day before one that only came soon after', async () => {
  tools.setIssues([
    issue('9', 'Prices 12.1.D delayed', '', '2026-12-26'),
    issue('8', 'Prices 12.1.D missing since 19.12.2026'),
    issue('10', 'Prices 12.1.D delayed', '', '2026-12-27'),
  ]);
  const { data } = await tools.call(getPrices, call);
  // The tenth was reported more than a week after the gap.
  expect(data.coverage[0].may_explain.map(({ id }: { id: string }) => id)).toEqual(['8', '9']);
});

it.each([
  ['an everyday word that is also a code', 'Our IT team is looking into it since 10 AM CET.', true],
  ['the area by its code', 'Affected: BZN|DE-LU.', true],
  ['the country by its code', 'Affected: CTY|DE and BZN|IT-North.', true],
  ['another country by its code', 'Affected: BZN|FR.', false],
  ['another country by its code in brackets', 'Affected: Energinet (DK).', false],
  ['another country by name', 'The data of Italy is affected.', false],
])('reads %s in the text of an announcement', async (_what, text, applies) => {
  tools.setIssues([issue('5', '[19.12.2026] Prices 12.1.D missing', text)]);
  const { data } = await tools.call(getPrices, call);
  expect(data.coverage[0].may_explain?.length ?? 0).toBe(applies ? 1 : 0);
});

it('answers without an explanation when the list cannot be read, and says so', async () => {
  tools.setIssues(
    new McpError(JsonRpcErrorCode.ServiceUnavailable, 'No answer.', {
      reason: 'issues_unavailable',
    }),
  );
  const { data, error } = await tools.call(getPrices, call);
  expect(error).toBeUndefined();
  expect(data.summary).toMatchObject([{ area: 'AT', intervals: 96 }]);
  const note =
    "The platform's list of known problems could not be read, so the gaps come without an explanation.";
  expect(data.notes).toContain(note);
  // The list isn't read for an answer without a gap.
  const whole = await tools.call(getPrices, { ...call, areas: ['AT'] });
  expect(whole.data.notes).not.toContain(note);
});
