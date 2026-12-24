/**
 * @fileoverview The server as a client starts it: a process of its own, run by Bun from the source, over stdio or on a free
 * loopback port. It gets a new home, working and cache directory, the variables given here and no others, and the fake platform
 * in place of the network.
 * @module tests/helpers/server-process
 */

import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ChildPlatform, ChildRequests } from './child-platform.js';
import { type Seed, seedCache } from './seed-cache.js';
import { answerOf, type ToolAnswer } from './use-tools.js';

const BUN = process.versions.bun ? process.execPath : 'bun';
const ENTRY = fileURLToPath(new URL('../../src/index.ts', import.meta.url));
const PLATFORM = fileURLToPath(new URL('./child-platform.ts', import.meta.url));
const PROTOCOL = '2025-06-18';

export interface ServerOptions {
  /** Variables besides the directories and the transport. */
  env?: Readonly<Record<string, string>>;
  /** What the platform has, and what it never answers. */
  platform?: Partial<Omit<ChildPlatform, 'record'>>;
  /** Rows of the cache it starts with. Without them there is no cache directory yet. */
  seed?: Seed;
  transport?: 'http' | 'stdio';
}

/** How a process ended. */
export interface Ended extends ChildRequests {
  code: number | null;
  signal: NodeJS.Signals | null;
}

/** One MCP connection. A JSON-RPC error rejects. */
export interface Client {
  call(tool: string, args?: Record<string, unknown>): Promise<ToolAnswer>;
  /** The answer to `initialize`. */
  hello: any;
  request(method: string, params?: Record<string, unknown>): Promise<any>;
}

export interface ServerProcess {
  /** Connects as a new client. Over stdio there is one. `headers` go with every HTTP request. */
  connect(headers?: Record<string, string>): Promise<Client>;
  /** The directory that holds its `cache`, `cwd` and `home`. */
  dir: string;
  /** Resolves when the process has ended, for whatever reason. */
  ended: Promise<Ended>;
  /** Closes its input, as a client that goes away does. */
  hangUp(): Promise<Ended>;
  /** Resolves when the log holds a match, and rejects when the process ends without one. */
  logged(pattern: RegExp): Promise<RegExpExecArray>;
  /** Everything written so far. */
  readonly output: { stderr: string; stdout: string };
  /** Sends SIGTERM. */
  stop(): Promise<Ended>;
}

type Message = { error?: { code: number; message: string }; id?: number; result?: any };
type Send = (message: object) => Promise<Message>;

const started = new Set<{ child: ChildProcess; dir: string; ended: Promise<Ended> }>();

/** Ends the processes that a test left running, and removes their directories. Call it after each test, or after all. */
export async function endServers(): Promise<void> {
  for (const { child, dir, ended } of started) {
    child.kill('SIGKILL');
    await ended;
    rmSync(dir, { force: true, recursive: true });
  }
  started.clear();
}

export function startServer({
  env = {},
  platform = {},
  seed,
  transport = 'stdio',
}: ServerOptions = {}): ServerProcess {
  const dir = mkdtempSync(join(tmpdir(), 'eurogrid-server-'));
  const paths = { cache: join(dir, 'cache'), cwd: join(dir, 'cwd'), home: join(dir, 'home') };
  mkdirSync(paths.cwd);
  mkdirSync(paths.home);
  if (seed) {
    mkdirSync(paths.cache);
    seedCache(join(paths.cache, 'cache-v1.db'), seed);
  }
  const record = join(dir, 'requests.json');
  const child = spawn(BUN, ['--preload', PLATFORM, ENTRY], {
    cwd: paths.cwd,
    env: {
      PATH: process.env.PATH,
      HOME: paths.home,
      TMPDIR: dir,
      // Bun would keep compiled copies of these helpers in the home directory.
      BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
      // Under `test`, which this process may run as, the server keeps no log.
      NODE_ENV: 'production',
      MCP_LOG_LEVEL: 'debug',
      MCP_TRANSPORT_TYPE: transport,
      MCP_HTTP_HOST: '127.0.0.1',
      MCP_HTTP_PORT: '0',
      EUROGRID_CACHE_DIR: paths.cache,
      FAKE_PLATFORM: JSON.stringify({ published: [], ...platform, record } satisfies ChildPlatform),
      ...env,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const output = { stderr: '', stdout: '' };
  const onLog = new Set<() => void>();
  child.stdout.setEncoding('utf8').on('data', (text: string) => {
    output.stdout += text;
  });
  child.stderr.setEncoding('utf8').on('data', (text: string) => {
    output.stderr += text;
    for (const look of onLog) look();
  });
  // `close` comes after the last output.
  const ended = once(child, 'close').then(([code, signal]): Ended => {
    const asked = JSON.parse(readFileSync(record, 'utf8')) as ChildRequests;
    return { code, signal, ...asked };
  });
  // A killed process leaves no record. Whoever waits for the end sees that.
  const settled = ended.catch(
    (): Ended => ({ code: null, signal: null, requests: [], strays: [] }),
  );
  started.add({ child, dir, ended: settled });

  /** Rejects when the process ends before `work` has settled. */
  const whileRunning = <T>(work: Promise<T>): Promise<T> =>
    Promise.race([
      work,
      settled.then(({ code }) => {
        throw new Error(`The server ended with ${code}: ${output.stderr.slice(-2000)}`);
      }),
    ]);

  const logged = (pattern: RegExp) => {
    const found = new Promise<RegExpExecArray>((resolve) => {
      const look = () => {
        const match = pattern.exec(output.stderr);
        if (!match) return;
        onLog.delete(look);
        resolve(match);
      };
      onLog.add(look);
      look();
    });
    return whileRunning(found);
  };

  return {
    dir,
    ended,
    logged,
    output,
    async connect(headers = {}) {
      if (transport === 'stdio') return openClient(overStdio(child, whileRunning));
      const [, url = ''] = await logged(/HTTP transport listening at (http:[^\s"]+)/);
      return openClient(overHttp(url, headers));
    },
    hangUp() {
      child.stdin.end();
      return ended;
    },
    stop() {
      child.kill('SIGTERM');
      return ended;
    },
  };
}

async function openClient(send: Send): Promise<Client> {
  let id = 0;
  const request: Client['request'] = async (method, params = {}) => {
    const { error, result } = await send({ jsonrpc: '2.0', id: ++id, method, params });
    if (error) throw Object.assign(new Error(error.message), { code: error.code });
    return result;
  };
  const hello = await request('initialize', {
    protocolVersion: PROTOCOL,
    capabilities: {},
    clientInfo: { name: 'test-client', version: '1.0.0' },
  });
  await send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  return {
    hello,
    request,
    call: async (tool, args = {}) =>
      answerOf(await request('tools/call', { name: tool, arguments: args })),
  };
}

function overStdio(child: ChildProcess, whileRunning: <T>(work: Promise<T>) => Promise<T>): Send {
  const waiting = new Map<number, (message: Message) => void>();
  let rest = '';
  child.stdout?.on('data', (text: string) => {
    const lines = `${rest}${text}`.split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) {
      // A line that is no JSON-RPC fails here, and with it the test.
      const message = JSON.parse(line) as Message;
      if (message.id !== undefined) waiting.get(message.id)?.(message);
    }
  });
  return async (message) => {
    const { id } = message as Message;
    child.stdin?.write(`${JSON.stringify(message)}\n`);
    if (id === undefined) return {};
    return whileRunning(new Promise((resolve) => waiting.set(id, resolve)));
  };
}

function overHttp(url: string, headers: Record<string, string>): Send {
  let session: string | null = null;
  return async (message) => {
    const { id } = message as Message;
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        ...(session && { 'mcp-session-id': session, 'mcp-protocol-version': PROTOCOL }),
        ...headers,
      },
      body: JSON.stringify(message),
    });
    const text = await response.text();
    if (!response.ok) throw Object.assign(new Error(text), { status: response.status });
    session ??= response.headers.get('mcp-session-id');
    if (id === undefined) return {};
    const messages: Message[] = response.headers.get('content-type')?.includes('event-stream')
      ? [...text.matchAll(/^data: (.+)$/gm)].map(([, data = '']) => JSON.parse(data))
      : [JSON.parse(text)];
    const answer = messages.find((each) => each.id === id);
    if (!answer) throw new Error(`No answer to request ${id}: ${text}`);
    return answer;
  };
}
