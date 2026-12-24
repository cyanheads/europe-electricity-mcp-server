/**
 * @fileoverview The SQL canvas on a real DuckDB, for tests that stage rows and query them.
 * @module tests/helpers/real-canvas
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { CanvasRegistry, DataCanvas, DuckdbProvider } from '@cyanheads/mcp-ts-core/canvas';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { type CanvasBridge, createCanvasBridge } from '@/services/canvas/canvas-bridge.js';

const HOUR_MS = 3_600_000;

/** A bridge to a canvas of its own. Every call of one tenant sees the same `ctx.state`, as calls to one running server do. */
export function openCanvas(exportRootPath: string): {
  bridge: CanvasBridge;
  close(): Promise<void>;
  /** The state that the calls of a tenant share. */
  stateOf(tenantId: string | undefined): Context['state'];
} {
  const provider = new DuckdbProvider({
    defaultRowLimit: 10_000,
    exportRootPath,
    memoryLimitMb: 512,
    schemaSniffRows: 100,
  });
  const registry = new CanvasRegistry(provider, {
    absoluteCapMs: 168 * HOUR_MS,
    maxCanvasesPerTenant: 500,
    sweeperIntervalMs: 0,
    ttlMs: 24 * HOUR_MS,
  });
  const canvas = new DataCanvas(provider, registry);
  const session = createMockContext();
  const states = new Map([[session.tenantId, session.state]]);
  const stateOf = (tenantId: string | undefined) => {
    const state =
      states.get(tenantId) ?? createMockContext({ ...(tenantId && { tenantId }) }).state;
    states.set(tenantId, state);
    return state;
  };
  const kept = (ctx: Context): Context =>
    new Proxy(ctx, {
      get: (target, key) => (key === 'state' ? stateOf(ctx.tenantId) : Reflect.get(target, key)),
    });
  const real = createCanvasBridge(canvas);
  return {
    bridge: {
      describe: (ctx, ...rest) => real.describe(kept(ctx), ...rest),
      drop: (ctx, ...rest) => real.drop(kept(ctx), ...rest),
      query: (ctx, ...rest) => real.query(kept(ctx), ...rest),
      stage: (ctx, ...rest) => real.stage(kept(ctx), ...rest),
    },
    close: () => canvas.shutdown(session),
    stateOf,
  };
}
