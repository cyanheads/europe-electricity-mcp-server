/**
 * @fileoverview Run by Bun as a process of its own: the server's services as startup builds them, worker thread included, against
 * the fake platform. Loads one published file, twice, and prints what was asked of the platform and what each call was given.
 * @module tests/helpers/child-serve
 */

import { readFileSync } from 'node:fs';
import { createServices } from '@/services/app-services.js';
import { ACCOUNT, createFakePlatform } from './fake-platform.js';

const [cacheDir = '', name = '', published = ''] = process.argv.slice(2);
const platform = createFakePlatform();
platform.publish(name, readFileSync(published, 'utf8'), '2026-12-11T20:47:56Z');

const services = createServices(
  { account: ACCOUNT, cacheDir, cacheMaxMb: 2048, clampLimits: true, dataframeDrop: false },
  undefined,
);
const calls = [];
for (let call = 0; call < 2; call++) {
  using ensured = await services.loader.ensure([{ dataset: 'prices', period: '2026-07' }], {
    budgetMs: 30_000,
    signal: new AbortController().signal,
  });
  calls.push({ ready: ensured.ready, pending: ensured.pending });
}
await services.dispose();
process.stdout.write(JSON.stringify({ calls, requests: platform.requests }));
