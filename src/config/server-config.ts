/**
 * @fileoverview The server's own environment variables. Framework variables are parsed by the framework.
 * @module config/server-config
 */

import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { z } from '@cyanheads/mcp-ts-core';
import { parseEnvConfig } from '@cyanheads/mcp-ts-core/config';

const clampLimits = z.stringbool().default(true);
const dataframeDrop = z.stringbool().default(false);

const ServerConfigSchema = z
  .object({
    email: z.string().optional(),
    password: z.string().optional(),
    cacheDir: z
      .string()
      .transform((path) => (/^~[/\\]/.test(path) ? join(homedir(), path.slice(2)) : path))
      .refine((path) => isAbsolute(path), 'Must be an absolute path, or start with ~/')
      .optional(),
    cacheMaxMb: z.coerce.number().int().min(512).default(2048),
    clampLimits,
    dataframeDrop,
  })
  .superRefine((env, ctx) => {
    if ((env.email === undefined) === (env.password === undefined)) return;
    const missing = env.email === undefined ? 'email' : 'password';
    ctx.addIssue({
      code: 'custom',
      path: [missing],
      message: 'Missing. Set both ENTSOE_EMAIL and ENTSOE_PASSWORD, or neither',
    });
  })
  .transform(({ email, password, ...rest }) => ({
    ...rest,
    /** The Transparency Platform login; undefined when the operator set none. */
    account: email !== undefined && password !== undefined ? { email, password } : undefined,
  }));

/** The parsed server configuration. `cacheDir` is undefined when the platform's default applies. */
export type ServerConfig = z.infer<typeof ServerConfigSchema>;

/** A Transparency Platform login. Never log it or put it in an error. */
export type Account = NonNullable<ServerConfig['account']>;

let config: ServerConfig | undefined;

/** The server configuration, parsed once. Throws a `ConfigurationError` naming the variable at fault, so `setup()` calls it first. */
export function getServerConfig(): ServerConfig {
  config ??= parseEnvConfig(ServerConfigSchema, {
    email: 'ENTSOE_EMAIL',
    password: 'ENTSOE_PASSWORD',
    cacheDir: 'EUROGRID_CACHE_DIR',
    cacheMaxMb: 'EUROGRID_CACHE_MAX_MB',
    clampLimits: 'EUROGRID_CLAMP_LIMITS',
    dataframeDrop: 'EUROGRID_DATAFRAME_DROP_ENABLED',
  });
  return config;
}

const SwitchSchema = z.object({
  clampLimits: clampLimits.catch(true),
  dataframeDrop: dataframeDrop.catch(false),
  canvasProvider: z.string().optional(),
});

/**
 * The switches that shape the tool list, which is built while modules load, before `setup()` can report a bad value.
 * An invalid value reads as the default here and fails the start in `getServerConfig()`.
 */
export function readSwitches(): { canvas: boolean; clampLimits: boolean; dataframeDrop: boolean } {
  const { canvasProvider, ...switches } = parseEnvConfig(SwitchSchema, {
    clampLimits: 'EUROGRID_CLAMP_LIMITS',
    dataframeDrop: 'EUROGRID_DATAFRAME_DROP_ENABLED',
    canvasProvider: 'CANVAS_PROVIDER_TYPE',
  });
  return { ...switches, canvas: canvasProvider !== 'none' };
}

/** Turns the framework's SQL canvas on unless the operator chose a setting. Call it before `createApp()`, which reads the variable. */
export function defaultCanvasToDuckdb(): void {
  const { chosen } = parseEnvConfig(z.object({ chosen: z.string().optional() }), {
    chosen: 'CANVAS_PROVIDER_TYPE',
  });
  if (chosen === undefined) process.env.CANVAS_PROVIDER_TYPE = 'duckdb';
}
