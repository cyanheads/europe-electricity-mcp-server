/**
 * @fileoverview The login: one token at a time, renewed in time, and a refusal that is final.
 * @module tests/services/entsoe/auth.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type Auth, createAuth } from '@/services/entsoe/auth.js';
import { createPost } from '@/services/entsoe/client.js';
import { runClock, useFakeClock } from '../../helpers/clock.js';
import { ACCOUNT, CREDENTIAL_MARKERS } from '../../helpers/fake-platform.js';
import { useFakePlatform } from '../../helpers/use-fake-platform.js';

const platform = useFakePlatform();
useFakeClock('2026-12-24T06:00:00Z');

let auth: Auth;
beforeEach(() => {
  auth = createAuth(ACCOUNT, createPost(new AbortController().signal));
});

describe('a token', () => {
  it('is fetched once for all who ask at the same time, and then reused', async () => {
    const tokens = await Promise.all([auth.token(), auth.token(), auth.token()]);
    expect(new Set([...tokens, await auth.token()])).toEqual(new Set(['marker-token-1']));
    expect(platform().requests).toEqual(['login']);
  });

  it('is used until a minute before it expires', async () => {
    // It is good for 900 seconds.
    await auth.token();
    await vi.advanceTimersByTimeAsync(839_999);
    expect(await auth.token()).toBe('marker-token-1');
    await vi.advanceTimersByTimeAsync(1);
    expect(await auth.token()).toBe('marker-token-2');
  });

  it('is fetched again after it was dropped, unless another took its place meanwhile', async () => {
    const first = await auth.token();
    auth.drop(first);
    const second = await auth.token();
    expect(second).toBe('marker-token-2');
    auth.drop(first);
    expect(await auth.token()).toBe(second);
  });
});

describe('a login', () => {
  it.each([400, 401])('refused with a %d is not sent again, however long ago', async (status) => {
    platform().answer('login', async (_nth, request) =>
      Response.json({ error_description: await request.text() }, { status }),
    );
    const refused = {
      code: JsonRpcErrorCode.ConfigurationError,
      message:
        'ENTSO-E refused the login in ENTSOE_EMAIL and ENTSOE_PASSWORD. It is not sent again before a restart.',
      data: { reason: 'credential_rejected' },
    };
    await expect(Promise.all([auth.token(), auth.token()])).rejects.toMatchObject(refused);
    platform().answer('login', undefined);
    await vi.advanceTimersByTimeAsync(24 * 3_600_000);
    await expect(auth.token()).rejects.toMatchObject(refused);
    expect(platform().requests).toEqual(['login']);
  });

  it.each([403, 503])('that fails with a %d is sent again by the next who asks', async (status) => {
    platform().answer('login', () => new Response('', { status }));
    const { result } = await runClock(auth.token());
    expect(result).toMatchObject({ reason: { data: { reason: 'upstream_unavailable', status } } });
    platform().answer('login', undefined);
    await expect(auth.token()).resolves.toBe('marker-token-1');
  });

  it('is not sent without an account', async () => {
    const none = createAuth(undefined, createPost(new AbortController().signal));
    await expect(none.token()).rejects.toMatchObject({
      code: JsonRpcErrorCode.ConfigurationError,
      data: { reason: 'credential_missing' },
    });
    expect(platform().requests).toEqual([]);
  });

  it.each([
    'marker-token in plain text',
    '{"access_token": "marker-token"}',
    '{"access_token": "marker-token", "expires_in": 0}',
    '{"access_token": "", "expires_in": 900}',
  ])('answered in another shape is a changed format: %s', async (body) => {
    platform().answer('login', () => new Response(body));
    const error = await auth.token().catch((reason: Error) => reason);
    expect(error).toMatchObject({ data: { reason: 'upstream_format_changed' } });
    for (const marker of CREDENTIAL_MARKERS) expect(String(error)).not.toContain(marker);
  });
});
