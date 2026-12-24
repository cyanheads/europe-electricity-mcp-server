/**
 * @fileoverview The error declarations that several tools share, to spread into `errors`.
 * @module mcp-server/tools/errors
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';

/** What `resolveAreaInput()` fails with for a list of areas. */
export const AREA_ERRORS = [
  {
    reason: 'area_not_found',
    code: JsonRpcErrorCode.NotFound,
    thrownBy: 'service',
    when: 'None of the given areas matched.',
    recovery:
      'Call eurogrid_list_reference with topic "areas" and part of the name as filter, then pass a returned code.',
  },
] as const;

/** What `resolveFuelInput()` fails with. */
export const FUEL_ERRORS = [
  {
    reason: 'fuel_not_found',
    code: JsonRpcErrorCode.ValidationError,
    thrownBy: 'service',
    when: 'A name in fuels is neither a fuel nor a group.',
    recovery: 'Pass fuels or groups from the list in the message.',
  },
] as const;

/** What `parseWindow()` fails with, for a tool that takes `from` and `to`. */
export const WINDOW_ERRORS = [
  {
    reason: 'invalid_window',
    code: JsonRpcErrorCode.ValidationError,
    thrownBy: 'service',
    when: "A date can't be read, or from comes after to.",
    recovery:
      'Pass dates like 2026-07-07 or timestamps like 2026-07-07T13:00+02:00, with from before to.',
  },
  {
    reason: 'window_too_long',
    code: JsonRpcErrorCode.ValidationError,
    thrownBy: 'service',
    when: 'The window exceeds the limit, which the message states.',
    recovery: 'Split the window into consecutive calls of at most the stated number of days.',
  },
] as const;

/** What `checkRequestSize()` fails with. */
export const sizeErrors = (noun: 'areas' | 'units') =>
  [
    {
      reason: 'request_too_large',
      code: JsonRpcErrorCode.ValidationError,
      thrownBy: 'service',
      when: `The number of ${noun} times days exceeds 15,000; the message gives both counts.`,
      recovery: `Send the ${noun} in groups, or shorten the window.`,
    },
  ] as const;

/** What every tool that reads files through `withFiles()` can fail with. */
export const LOAD_ERRORS = [
  {
    reason: 'credential_missing',
    code: JsonRpcErrorCode.ConfigurationError,
    thrownBy: 'service',
    when: 'Data is needed and no account is set.',
    recovery:
      'Set ENTSOE_EMAIL and ENTSOE_PASSWORD to a free Transparency Platform account and restart the server. eurogrid_list_reference works without one.',
  },
  {
    reason: 'credential_rejected',
    code: JsonRpcErrorCode.ConfigurationError,
    thrownBy: 'service',
    when: 'The login was refused and no stored copy covers the call.',
    recovery:
      'Check ENTSOE_EMAIL and ENTSOE_PASSWORD. Passwords lapse after 183 days and unused accounts can be deleted after a year: set a new password at transparency.entsoe.eu, update the variable and restart the server.',
  },
  {
    reason: 'rate_limited',
    code: JsonRpcErrorCode.RateLimited,
    retryable: true,
    thrownBy: 'service',
    when: "The platform's request limit was hit.",
    recovery: 'Wait the stated seconds, then repeat the same call; files already loaded are kept.',
  },
  {
    reason: 'upstream_unavailable',
    code: JsonRpcErrorCode.ServiceUnavailable,
    retryable: true,
    thrownBy: 'service',
    when: 'Nothing needed could be downloaded and no copy is stored.',
    recovery: 'Repeat the same call in a few minutes; files already loaded are kept.',
  },
  {
    reason: 'cache_error',
    code: JsonRpcErrorCode.InternalError,
    retryable: false,
    thrownBy: 'service',
    when: "A downloaded file couldn't be stored on the server's disk.",
    recovery:
      'Check that the disk of the cache directory has room and that the server can write there, or set EUROGRID_CACHE_DIR to another directory and restart it.',
  },
  {
    reason: 'upstream_format_changed',
    code: JsonRpcErrorCode.ServiceUnavailable,
    retryable: false,
    thrownBy: 'service',
    when: 'A file lacks a column this version reads.',
    recovery: 'Update the server to its newest version; other tools and periods may still work.',
  },
] as const;

/** What `stageWindow()` fails with. */
export const STAGING_ERRORS = [
  {
    reason: 'staging_unavailable',
    code: JsonRpcErrorCode.ServiceUnavailable,
    retryable: false,
    thrownBy: 'service',
    when: 'stage is true where the canvas is off.',
    recovery: 'Repeat the call without stage and page through the rows with limit and offset.',
  },
] as const;
