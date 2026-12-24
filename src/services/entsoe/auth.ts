/**
 * @fileoverview The Transparency Platform login: one token in memory, renewed before it expires.
 * @module services/entsoe/auth
 */

import { z } from '@cyanheads/mcp-ts-core';
import { configurationError, type McpError } from '@cyanheads/mcp-ts-core/errors';
import type { Account } from '@/config/server-config.js';
import { type Post, parseAnswer, RequestFailed } from '@/services/entsoe/client.js';

const TOKEN_URL = 'https://keycloak.tp.entsoe.eu/realms/tp/protocol/openid-connect/token';
const LOGIN_TIMEOUT_MS = 15_000;
/** As long as a request can queue with its token in hand. */
const RENEW_BEFORE_MS = 60_000;

const TokenSchema = z.object({
  access_token: z.string().min(1),
  /** Seconds. */
  expires_in: z.number().positive(),
});

/** Hands out a valid bearer token. A refused login is remembered for the life of the process and never sent again. */
export interface Auth {
  /** Forgets a token the file API refused, so that the next call logs in again. */
  drop(token: string): void;
  /** Logs in when there is no token to reuse, once for all who ask meanwhile. Fails as `credential_rejected` when refused. */
  token(): Promise<string>;
}

/** Without an account, `token()` fails as `credential_missing`. */
export function createAuth(account: Account | undefined, post: Post): Auth {
  let current: { renewAt: number; token: string } | undefined;
  let login: Promise<string> | undefined;
  let refused = false;

  async function logIn({ email, password }: Account): Promise<string> {
    let text: string;
    try {
      text = await post({
        url: TOKEN_URL,
        timeoutMs: LOGIN_TIMEOUT_MS,
        body: new URLSearchParams({
          client_id: 'tp-fms-public',
          grant_type: 'password',
          username: email,
          password,
        }),
        expectedStatuses: [400, 401],
        read: (response) => response.text(),
      });
    } catch (error) {
      if (!(error instanceof RequestFailed && (error.status === 400 || error.status === 401))) {
        throw error;
      }
      refused = true;
      throw rejected();
    }
    const answer = parseAnswer(TokenSchema, text, "The login service's answer");
    current = {
      token: answer.access_token,
      renewAt: Date.now() + answer.expires_in * 1000 - RENEW_BEFORE_MS,
    };
    return current.token;
  }

  return {
    async token() {
      if (!account) {
        throw configurationError('No ENTSO-E account is set, and this data has to be downloaded.', {
          reason: 'credential_missing',
        });
      }
      if (refused) throw rejected();
      if (current && Date.now() < current.renewAt) return current.token;
      login ??= logIn(account).finally(() => {
        login = undefined;
      });
      return await login;
    },
    drop(token) {
      // Another request can have brought a new one by now.
      if (current?.token === token) current = undefined;
    },
  };
}

function rejected(): McpError {
  return configurationError(
    'ENTSO-E refused the login in ENTSOE_EMAIL and ENTSOE_PASSWORD. It is not sent again before a restart.',
    { reason: 'credential_rejected' },
  );
}
