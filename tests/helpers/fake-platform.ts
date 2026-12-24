/**
 * @fileoverview Stands in for the Transparency Platform and its help centre behind the global `fetch`. It checks each request the
 * way the real services do: the login's form, the bearer token, and the exact folder and name of a file.
 * @module tests/helpers/fake-platform
 */

import { createFetchMock } from '@cyanheads/mcp-ts-core/testing';
import type { Account } from '@/config/server-config.js';
import { zipOf } from './published-files.js';

/** The only login the platform accepts. Both values, and the tokens it hands out, are easy to find where they don't belong. */
export const ACCOUNT: Account = {
  email: 'marker-address@example.test',
  password: 'marker-password+&=%',
};
const TOKEN = 'marker-token';

/** Every form in which a credential could turn up in an error, a log line or a file. */
export const CREDENTIAL_MARKERS = ['marker-address', 'marker-password', TOKEN];

const LOGIN_URL = 'https://keycloak.tp.entsoe.eu/realms/tp/protocol/openid-connect/token';
const DOWNLOAD_URL = 'https://fms.tp.entsoe.eu/downloadFileContent';
const LISTING_URL = 'https://fms.tp.entsoe.eu/listFolder';
const ISSUES_URL =
  'https://transparencyplatform.zendesk.com/api/v2/help_center/en-us/articles/52667143477777.json';

/** What a request is for. `log` is the export log, `file` any other download. */
export type RequestKind = 'file' | 'issues' | 'list' | 'log' | 'login';

/** Answers the `nth` request of its kind, counted from when it was set; undefined leaves that to the platform. */
export type Answer = (
  nth: number,
  request: Request,
) => Promise<Response | undefined> | Response | undefined;

/** A published file: `2026_07_EnergyPrices_12.1.D_r3.1`. */
interface Upload {
  exported: number;
  zip: Uint8Array;
}

export interface FakePlatform {
  /** Replaces the platform's answers to one kind of request, or with undefined restores them. */
  answer(kind: RequestKind, answer: Answer | undefined): void;
  count(kind: RequestKind): number;
  /** Makes requests of one kind wait for their answers until the returned function is called. */
  hold(kind: RequestKind): () => void;
  /** Text served as the export log in place of the one made from the published files. */
  logText: string | undefined;
  /** Publishes a file, or a newer copy of it. `exported` is UTC: `2026-12-24T04:07:32Z`. */
  publish(name: string, content: string | Uint8Array, exported: string): void;
  /** Every request in order: `login`, `log`, `list <folder>`, `file <name>`, `issues`. */
  readonly requests: readonly string[];
  /** Makes every token handed out so far invalid. */
  revokeTokens(): void;
  /** Requests to addresses the platform doesn't have. */
  readonly strays: readonly string[];
}

/** An error in the shape the file service uses. It repeats the request, as a careless service might. */
export function errorAnswer(status: number, key: string, request: string): Response {
  const id = `usy-tp-archiving/fms/${key}`;
  return Response.json({ uuAppErrorMap: { [id]: { id, message: request } } }, { status });
}

/** A request that is never answered. It fails when the caller gives up on it. */
export function noAnswer(request: Request): Promise<Response> {
  return new Promise((_resolve, reject) => {
    const abort = () => reject(request.signal.reason);
    if (request.signal.aborted) abort();
    else request.signal.addEventListener('abort', abort, { once: true });
  });
}

/** An answer whose body starts and never ends. It fails, as a real one does, when the caller gives up on it. */
export function endlessAnswer(request: Request): Response {
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(Uint8Array.of(0x50));
      noAnswer(request).catch((reason: unknown) => controller.error(reason));
    },
  });
  return new Response(body);
}

/** Puts a fresh platform behind `fetch` until `restore()`. In a test, `useFakePlatform()` does that and more. */
export function createFakePlatform(): FakePlatform & { restore(): void } {
  const uploads = new Map<string, Upload>();
  const answers = new Map<RequestKind, { answer: Answer; seen: number }>();
  const gates = new Map<RequestKind, Promise<void>>();
  const requests: { kind: RequestKind; name: string }[] = [];
  const strays: string[] = [];
  const tokens = new Set<string>();
  let issued = 0;

  const http = createFetchMock([], {
    onUnhandled: async (request) => {
      const kind = await kindOf(request);
      if (!kind) {
        strays.push(`${request.method} ${request.url}`);
        throw new TypeError('fetch failed');
      }
      const body = await request.clone().text();
      requests.push({ kind, name: nameOf(kind, body) });
      const own = answers.get(kind);
      const nth = own ? ++own.seen : 0;
      const gate = gates.get(kind);
      if (gate) await Promise.race([gate, noAnswer(request)]);
      return (await own?.answer(nth, request)) ?? usualAnswer(kind, request, body);
    },
  });
  http.install();

  function usualAnswer(kind: RequestKind, request: Request, body: string): Response {
    if (kind === 'issues') return Response.json({}, { status: 404 });
    if (kind === 'login') return login(body);
    const authorization = request.headers.get('authorization') ?? '';
    if (!tokens.has(authorization.replace(/^Bearer /, ''))) {
      return Response.json({ refused: authorization }, { status: 401 });
    }
    const asked = JSON.parse(body) as Record<string, unknown>;
    if (kind === 'list') {
      return listing(String(asked.path)) ?? errorAnswer(400, 'folder/list/emptyFolder', body);
    }
    if (kind === 'log') return zipAnswer(zipOf(platform.logText ?? exportLog()));
    const name = String(asked.filename).replace(/\.csv$/, '');
    const upload = uploads.get(name);
    const wellFormed =
      asked.folder === `/TP_export/${folderOf(name)}/` &&
      asked.topLevelFolder === 'TP_export' &&
      asked.downloadAsZip === true;
    if (!upload || !wellFormed) return errorAnswer(400, 'file/download/fileNotFound', body);
    return zipAnswer(upload.zip);
  }

  function login(body: string): Response {
    const form = Object.fromEntries(new URLSearchParams(body));
    const accepted =
      form.client_id === 'tp-fms-public' &&
      form.grant_type === 'password' &&
      form.username === ACCOUNT.email &&
      form.password === ACCOUNT.password;
    if (!accepted) {
      return Response.json({ error: 'invalid_grant', error_description: body }, { status: 401 });
    }
    const token = `${TOKEN}-${++issued}`;
    tokens.add(token);
    return Response.json({ access_token: token, expires_in: 900 });
  }

  function listing(path: string): Response | undefined {
    const folder = /^\/TP_export\/(?:(.+)\/)?$/.exec(path)?.[1];
    const entries = [...uploads].flatMap(([name, { exported }]) => {
      const lastUpdatedTimestamp = new Date(exported).toISOString();
      if (folder === undefined) return [{ name: folderOf(name), lastUpdatedTimestamp }];
      return folderOf(name) === folder ? [{ name: `${name}.csv`, lastUpdatedTimestamp }] : [];
    });
    return entries.length > 0 ? Response.json({ contentItemList: entries }) : undefined;
  }

  /** Lists every file but the unit registry, as the real log does. */
  function exportLog(): string {
    const lines = [...uploads]
      .filter(([name]) => !name.startsWith('ProductionAndGenerationUnits'))
      .map(([name, { exported }]) => {
        const [, year = '', month = ''] = /^(\d{4})_(?:(\d{2})_)?/.exec(name) ?? [];
        return [name, year, month, logTime(exported - 600_000), logTime(exported)].join('\t');
      });
    const header = 'file_name\tyear\tmonth\tmax_update_time(UTC)\texport_time(UTC)';
    return [header, ...lines, ''].join('\r\n');
  }

  const platform: FakePlatform & { restore(): void } = {
    logText: undefined,
    strays,
    get requests() {
      return requests.map(({ name }) => name);
    },
    answer(kind, answer) {
      if (answer) answers.set(kind, { answer, seen: 0 });
      else answers.delete(kind);
    },
    count: (kind) => requests.filter((request) => request.kind === kind).length,
    hold(kind) {
      const { promise, resolve } = Promise.withResolvers<void>();
      gates.set(kind, promise);
      return () => {
        gates.delete(kind);
        resolve();
      };
    },
    publish(name, content, exported) {
      const zip = typeof content === 'string' ? zipOf(content, `${name}.csv`) : content;
      uploads.set(name, { zip, exported: Date.parse(exported) });
    },
    restore: http.restore,
    revokeTokens: () => tokens.clear(),
  };
  return platform;
}

async function kindOf(request: Request): Promise<RequestKind | undefined> {
  if (request.method === 'GET') return request.url === ISSUES_URL ? 'issues' : undefined;
  if (request.url === LOGIN_URL) return 'login';
  if (request.url === LISTING_URL) return 'list';
  if (request.url !== DOWNLOAD_URL) return;
  const { filename } = (await request.clone().json()) as { filename?: unknown };
  return filename === 'Export_log_r3.csv' ? 'log' : 'file';
}

function nameOf(kind: RequestKind, body: string): string {
  if (kind === 'file') return `file ${(JSON.parse(body) as { filename: string }).filename}`;
  if (kind === 'list') {
    const { path } = JSON.parse(body) as { path: string };
    return `list ${path.replace(/^\/TP_export\/|\/$/g, '')}`.trim();
  }
  return kind;
}

/** `2026_07_EnergyPrices_12.1.D_r3.1` lies in `EnergyPrices_12.1.D_r3.1`. */
const folderOf = (name: string) => name.replace(/^\d{4}_(\d{2}_)?/, '');

/** `24-12-2026 04:07:32`. */
function logTime(ms: number): string {
  const [date = '', time = ''] = new Date(ms).toISOString().split(/[T.]/);
  return `${date.split('-').reverse().join('-')} ${time}`;
}

/** The body is copied, since `Response` takes no `Buffer` that shares its memory. */
const zipAnswer = (zip: Uint8Array) => new Response(new Uint8Array(zip));
