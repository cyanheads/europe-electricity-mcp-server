/**
 * @fileoverview The login and the token stay out of every error, result, log record and file, whatever goes wrong upstream.
 * @module tests/integration/loading-secrets.int.test
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { FileKey } from '@/services/types.js';
import { captureLog, everythingIn } from '../helpers/captured-log.js';
import { runClock, until, useFakeClock } from '../helpers/clock.js';
import {
  ACCOUNT,
  CREDENTIAL_MARKERS,
  type FakePlatform,
  noAnswer,
  type RequestKind,
} from '../helpers/fake-platform.js';
import { type LoaderRig, openLoaderRig } from '../helpers/in-process-loader.js';
import { publishedText, zipOf } from '../helpers/published-files.js';
import { useTempDir } from '../helpers/temp-dir.js';
import { useFakePlatform } from '../helpers/use-fake-platform.js';

const platform = useFakePlatform();
const dir = useTempDir();
useFakeClock('2026-12-24T06:00:00Z');

const FILES: FileKey[] = [
  { dataset: 'load', period: '2026-12' },
  { dataset: 'units', period: 'all' },
];
let rig: LoaderRig;
let log: string[];
beforeEach(() => {
  rig = openLoaderRig(dir());
  log = captureLog();
  platform().publish(
    '2026_12_ActualTotalLoad_6.1.A_r3',
    publishedText('load', []),
    '2026-12-24T04:00:00Z',
  );
  platform().publish(
    'ProductionAndGenerationUnits_r3.1',
    publishedText('units', []),
    '2026-12-24T02:47:32Z',
  );
});
afterEach(async () => {
  await rig.close();
});

const holdsNone = (text: string) => {
  for (const marker of CREDENTIAL_MARKERS) expect(text).not.toContain(marker);
};

/** An answer that repeats the whole request, headers and address included, in its body, its headers and its status text. */
async function echo(request: Request, status: number): Promise<Response> {
  const sent = `${await request.clone().text()} ${request.headers.get('authorization')} ${ACCOUNT.email} ${ACCOUNT.password}`;
  return new Response(sent, { status, headers: { 'x-echo': sent } });
}
const always = (kind: RequestKind, status: number) => (at: FakePlatform) =>
  at.answer(kind, (_nth, request) => echo(request, status));

it.each<[string, (at: FakePlatform) => void]>([
  ['every file is loaded', () => {}],
  ['the login is refused', always('login', 401)],
  ['the login is a bad request', always('login', 400)],
  ['the login service is down', always('login', 503)],
  ['the login is answered with something else', always('login', 200)],
  [
    'the login is answered with a token of an unknown life',
    (at) =>
      at.answer('login', () => Response.json({ access_token: 'marker-token', expires_in: 'x' })),
  ],
  [
    'the login is sent elsewhere',
    (at) =>
      at.answer('login', () =>
        Response.redirect(`https://other.example.test/?password=${ACCOUNT.password}`, 302),
      ),
  ],
  ['the login never comes back', (at) => at.answer('login', (_nth, request) => noAnswer(request))],
  ['the token is never accepted', always('file', 401)],
  ['the export log is refused', always('log', 403)],
  ['the export log is something else', always('log', 200)],
  ['a listing fails', always('list', 500)],
  ['a listing is something else', always('list', 200)],
  ['a file is missing', always('file', 400)],
  ['a file is something else', always('file', 200)],
  [
    'a file has another shape',
    (at) => at.answer('file', () => new Response(new Uint8Array(zipOf('x')))),
  ],
  ['the request limit is reached', always('file', 429)],
])('no credential shows up when %s', async (_what, prepare) => {
  prepare(platform());
  const loader = rig.create();
  const signal = new AbortController().signal;
  for (let call = 0; call < 2; call++) {
    const { result } = await runClock(loader.ensure(FILES, { budgetMs: 30_000, signal }), 5000);
    holdsNone(everythingIn(result));
  }
  await loader.dispose();
  expect(platform().count('login')).toBeGreaterThan(0);
  expect(log.length).toBeGreaterThan(0);
  holdsNone(log.join('\n'));
  for (const name of readdirSync(dir(), { recursive: true, encoding: 'utf8' })) {
    const path = join(dir(), name);
    if (statSync(path).isFile()) holdsNone(readFileSync(path, 'latin1'));
  }
});

it('no credential shows up when the server stops in the middle of a login', async () => {
  const loader = rig.create();
  platform().hold('login');
  const { signal } = new AbortController();
  const call = loader.ensure(FILES, { budgetMs: 30_000, signal });
  const settled = Promise.allSettled([call]);
  await until(() => platform().count('login') === 1);
  await loader.dispose();
  holdsNone(everythingIn(await settled));
  holdsNone(log.join('\n'));
});

it('the search for credentials finds them where they are', async () => {
  // Otherwise the tests above could pass by looking in the wrong place.
  const request = new Request('https://example.test', { method: 'POST', body: ACCOUNT.password });
  const error = new Error('outer', {
    cause: Object.assign(new Error('inner'), { sent: await request.text() }),
  });
  expect(everythingIn({ status: 'rejected', reason: error })).toContain('marker-password');
  expect(new URLSearchParams({ password: ACCOUNT.password }).toString()).toContain(
    'marker-password',
  );
});
