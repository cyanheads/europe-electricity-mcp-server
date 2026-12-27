/**
 * @fileoverview Calls tools as a client does, on a cache made from literal rows. Everything behind a tool is real except the
 * loader: a file is there when the seed holds rows of it, unless a test says it is loading, out of date or failed.
 * @module tests/helpers/use-tools
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { McpError } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest';
import { INPUT_OPTIONS } from '@/mcp-server/tools/inputs.js';
import { disposeServices, initServices, type ServiceSet } from '@/services/app-services.js';
import { openCache } from '@/services/cache/cache-db.js';
import type { EnsureResult } from '@/services/cache/loader.js';
import { readFile, readUnits } from '@/services/cache/reader.js';
import type { FileKey, KnownIssue } from '@/services/types.js';
import { createUnitIndex } from '@/services/units/registry.js';
import { loadText } from './load-text.js';
import { type PublishedRow, publishedText } from './published-files.js';
import { openCanvas } from './real-canvas.js';
import { type Seed, seedCache } from './seed-cache.js';

type Definition = Parameters<typeof runToolContract>[0];

/** A tool's answer on both surfaces. */
export interface ToolAnswer {
  /** `structuredContent`, which the runner has checked against the tool's own schema. An error's is `{ error }`. */
  data: any;
  /** Set when the call failed. */
  error?: { hint?: string; message: string; reason?: string };
  /** The text blocks of `content`, joined by blank lines. */
  text: string;
}

/** Both surfaces of a `tools/call` result. */
export function answerOf(result: Awaited<ReturnType<typeof runToolContract>>): ToolAnswer {
  const data: ToolAnswer['data'] = result.structuredContent;
  const text = result.content
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('\n\n');
  if (!result.isError) return { data, text };
  const { message, data: detail } = data.error;
  return {
    data,
    text,
    error: { message, reason: detail?.reason, hint: detail?.recovery?.hint },
  };
}

/** What becomes of a file that isn't simply there or absent. */
export type FileState = { failed: McpError } | { stale: string } | 'loading';

export interface Tools {
  call(tool: Definition, args?: Record<string, unknown>): Promise<ToolAnswer>;
  /** Files asked of the loader by the calls of this test, in order, without repeats: `prices 2026-07`. */
  readonly loaded: readonly string[];
  /** Load a file through the production parser, replacing any earlier copy. */
  publish(file: FileKey, rows: readonly PublishedRow[]): Promise<void>;
  /** Sets what the loader says of a file for the rest of the test. */
  setFile(file: FileKey, state: FileState): void;
  /** Sets the platform's announcements for the rest of the test, or an error for a page that can't be read. */
  setIssues(issues: readonly KnownIssue[] | McpError): void;
  /** Adds rows to the cache, for the rest of the `describe`: what other calls have left there. */
  store(seed: Seed): void;
}

/**
 * Seeds one cache for the file, or for the `describe` it is called in, and hands the tools their services. `now` is a UTC
 * time: `2026-12-24T05:00Z`.
 */
export function useTools(seed: Seed, opts: { canvas?: boolean; now: string }): Tools {
  const now = Date.parse(opts.now) / 1000;
  const states = new Map<string, FileState>();
  const loaded = new Set<string>();
  const nameOf = ({ dataset, period }: FileKey) => `${dataset} ${period}`;
  let issues: readonly KnownIssue[] | McpError = [];
  let dir = '';
  let path = '';
  let services: ServiceSet;

  beforeAll(async () => {
    // The canvas loads its native module on first use, which is no part of what a test waits for.
    if (opts.canvas) await import('@duckdb/node-api');
    dir = mkdtempSync(join(tmpdir(), 'eurogrid-tools-'));
    path = join(dir, 'cache-v2.db');
    seedCache(path, seed);
    const db = openCache(path, { reader: true });
    const units = createUnitIndex(readUnits(db));
    const canvas = opts.canvas ? openCanvas(dir) : undefined;
    services = {
      canvas: canvas?.bridge,
      db: () => db,
      knownIssues: {
        async list() {
          if (issues instanceof Error) throw issues;
          return [...issues];
        },
      },
      loader: {
        dispose: async () => {},
        async ensure(files) {
          const result: EnsureResult = {
            absent: [],
            failed: [],
            pending: [],
            ready: [],
            [Symbol.dispose]() {},
          };
          for (const file of files) {
            loaded.add(nameOf(file));
            const state = states.get(nameOf(file));
            const stored = readFile(db, file);
            if (state === 'loading') result.pending.push(file);
            else if (state && 'failed' in state) result.failed.push({ error: state.failed, file });
            else if (stored) {
              const { duplicates, sourceUpdated } = stored;
              result.ready.push({ duplicates, file, sourceUpdated, ...state });
            } else result.absent.push(file);
          }
          const [failure] = result.failed;
          if (failure && result.ready.length + result.pending.length === 0) throw failure.error;
          return result;
        },
      },
      now: () => now,
      units: () => units,
      async dispose() {
        await canvas?.close();
        db.close();
      },
    };
    initServices(services);
  });
  // Tests that follow a block with a cache of its own get this one back.
  beforeEach(() => {
    initServices(services);
  });
  afterEach(() => {
    states.clear();
    loaded.clear();
    issues = [];
  });
  afterAll(async () => {
    initServices(services);
    await disposeServices();
    rmSync(dir, { force: true, recursive: true });
  });

  return {
    async call(tool, args = {}) {
      return answerOf(await runToolContract(tool, args, { input: INPUT_OPTIONS }));
    },
    get loaded() {
      return [...loaded];
    },
    async publish(file, rows) {
      const reply = await loadText(dir, file, publishedText(file.dataset, rows), { db: path });
      if (reply.kind === 'failed') throw new Error(reply.message);
      if (reply.badRows) throw new Error(`Skipped ${reply.badRows} bad rows.`);
    },
    setFile: (file, state) => void states.set(nameOf(file), state),
    setIssues(next) {
      issues = next;
    },
    store: (more) => void seedCache(path, more),
  };
}
