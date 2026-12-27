/**
 * @fileoverview What a caller reads when the platform fails, through one data tool with everything behind it but the network: the
 * reason, and a hint that works when it is followed.
 * @module tests/mcp-server/tools/upstream-errors.test
 */

import { join } from 'node:path';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getPrices } from '@/mcp-server/tools/definitions/get-prices.tool.js';
import { INPUT_OPTIONS } from '@/mcp-server/tools/inputs.js';
import { disposeServices, initServices } from '@/services/app-services.js';
import { createUnitIndex } from '@/services/units/registry.js';
import { until, useFakeClock } from '../../helpers/clock.js';
import { openLoaderRig } from '../../helpers/in-process-loader.js';
import { publishedColumns, publishedText } from '../../helpers/published-files.js';
import { seedCache } from '../../helpers/seed-cache.js';
import { useTempDir } from '../../helpers/temp-dir.js';
import { useFakePlatform } from '../../helpers/use-fake-platform.js';
import { answerOf } from '../../helpers/use-tools.js';

const platform = useFakePlatform();
const dir = useTempDir();
useFakeClock('2026-12-24T06:00:00Z');

const DE_LU = '10Y1001A1001A82H';
const fileOf = (month: string) => `${month.replace('-', '_')}_EnergyPrices_12.1.D_r3.1`;
/** One hour of DE-LU at 50 euros, from noon UTC on the 7th. */
const row = (month: string) => ({
  'DateTime(UTC)': `${month}-07 12:00:00`,
  ResolutionCode: 'PT60M',
  AreaCode: DE_LU,
  AreaTypeCode: 'BZN',
  ContractType: 'Day-ahead',
  'Price[Currency/MWh]': 50,
  Currency: 'EUR',
});
const publish = (month: string, opts?: { columns: string[] }) => {
  const rows = opts ? [] : [row(month)];
  platform().publish(fileOf(month), publishedText('prices', rows, opts), '2026-12-11T20:47:56Z');
};

/** Opens the cache with what it holds by then, as a start does. */
function start() {
  const rig = openLoaderRig(dir());
  initServices({
    canvas: undefined,
    db: () => rig.db,
    dispose: rig.close,
    knownIssues: { list: async () => [] },
    loader: rig.create(),
    now: rig.now,
    units: () => createUnitIndex([]),
  });
}
beforeEach(() => {
  publish('2026-07');
});
afterEach(async () => {
  await disposeServices();
});

/** Asks for the published hour of that month. The clock stands still meanwhile, however long the disk takes. */
async function askFor(month = '2026-07') {
  const hour = { from: `${month}-07T12:00Z`, to: `${month}-07T13:00Z` };
  return answerOf(
    await runToolContract(getPrices, { areas: ['DE-LU'], ...hour }, { input: INPUT_OPTIONS }),
  );
}
const works = { outcome: 'complete', rows: [{ area: 'DE_LU', price: 50 }] };

it('past the request limit: how many seconds to wait, after which the call works', async () => {
  start();
  platform().answer('file', (nth) => (nth === 1 ? new Response('', { status: 429 }) : undefined));
  const { data, error, text } = await askFor();
  expect(data.error).toMatchObject({
    code: JsonRpcErrorCode.RateLimited,
    data: { reason: 'rate_limited', retryable: true, retryAfter: 600 },
  });
  expect(error?.message).toContain('Downloads can go on in 600 seconds.');
  expect(error?.hint).toContain('Wait the stated seconds, then repeat the same call');
  expect(text).toContain(error?.message);
  expect(text).toContain(error?.hint);

  await vi.advanceTimersByTimeAsync(240_000);
  expect((await askFor()).error?.message).toContain('in 360 seconds.');
  expect(platform().count('file')).toBe(1);

  await vi.advanceTimersByTimeAsync(360_000);
  expect((await askFor()).data).toMatchObject(works);
});

it('a file in another shape: to update the server, while other months still work', async () => {
  start();
  const columns = publishedColumns('prices').map((name) =>
    name === 'Price[Currency/MWh]' ? 'Price[EUR/MWh]' : name,
  );
  publish('2026-07', { columns });
  publish('2026-08');
  const { data, error, text } = await askFor();
  expect(data.error).toMatchObject({
    code: JsonRpcErrorCode.ServiceUnavailable,
    data: { reason: 'upstream_format_changed', retryable: false },
  });
  expect(error?.message).toContain('prices file for 2026-07');
  expect(error?.hint).toContain('Update the server');
  expect(text).toContain(error?.message);
  expect(text).toContain(error?.hint);

  // The same again without another download, until the platform has a newer copy.
  expect((await askFor()).error).toEqual(error);
  expect(platform().count('file')).toBe(1);
  expect((await askFor('2026-08')).data).toMatchObject(works);
});

// What Keycloak, the platform's login service, answers. For an expired password that is its usual answer: the platform's own
// hasn't been seen.
it.each([
  ['a login that is wrong', 401, 'Invalid user credentials'],
  ['a password that has expired', 400, 'Account is not fully set up'],
])(
  '%s: which settings to check, and why it can have stopped working',
  async (_what, status, detail) => {
    start();
    const refusal = { error: 'invalid_grant', error_description: detail };
    platform().answer('login', () => Response.json(refusal, { status }));
    const { data, error, text } = await askFor();
    expect(data.error).toMatchObject({
      code: JsonRpcErrorCode.ConfigurationError,
      data: { reason: 'credential_rejected' },
    });
    expect(error?.message).toMatch(/refused the login in ENTSOE_EMAIL and ENTSOE_PASSWORD/);
    for (const step of ['ENTSOE_PASSWORD', '183 days', 'transparency.entsoe.eu', 'restart']) {
      expect(error?.hint).toContain(step);
    }
    expect(text).toContain(error?.message);
    expect(text).toContain(error?.hint);
    expect(JSON.stringify(data)).not.toContain(detail);

    // Any other failure to read the export log would be tried again after a minute.
    await vi.advanceTimersByTimeAsync(120_000);
    expect((await askFor()).error).toEqual(error);
    expect(platform().requests).toEqual(['login']);
  },
);

it('a refused login doesn’t hide a stored copy, which is marked as possibly out of date', async () => {
  seedCache(join(dir(), 'cache-v2.db'), {
    files: [{ dataset: 'prices', period: '2026-07', sourceUpdated: Date.UTC(2026, 6, 9) / 1000 }],
    series: [
      {
        area: DE_LU,
        column: 'price',
        currency: 'EUR',
        dataset: 'prices',
        item: 'day_ahead',
        minutes: 60,
        start: '2026-07-07T12:00Z',
        values: [50],
      },
    ],
  });
  start();
  platform().answer('login', () => Response.json({}, { status: 401 }));
  const { data, text } = await askFor();
  expect(data).toMatchObject({
    ...works,
    source: { datasets: [{ id: 'prices', stale_since: '2026-07-09T00:00:00Z' }] },
  });
  const note = data.notes.find((each: string) => each.includes('ENTSOE_PASSWORD'));
  expect(note).toContain('refused the login');
  expect(text).toContain('refused the login');
});

it('a platform that is down: to repeat the call later, which works once it is back', async () => {
  start();
  platform().answer('file', () => new Response('', { status: 503 }));
  const asking = askFor();
  // The second attempt comes after a pause.
  await until(() => platform().count('file') === 1);
  while (platform().count('file') === 1) await vi.advanceTimersByTimeAsync(100);
  const { data, error, text } = await asking;
  expect(data.error).toMatchObject({
    code: JsonRpcErrorCode.ServiceUnavailable,
    data: { reason: 'upstream_unavailable', retryable: true },
  });
  expect(error?.message).toContain('answered with status 503');
  expect(error?.hint).toContain('Repeat the same call in a few minutes');
  expect(text).toContain(error?.message);
  expect(text).toContain(error?.hint);

  platform().answer('file', undefined);
  expect((await askFor()).data).toMatchObject(works);
});
