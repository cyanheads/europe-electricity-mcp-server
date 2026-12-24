/**
 * @fileoverview Paced and retried requests to the File Library. Every request to an ENTSO-E host goes through here.
 * @module services/entsoe/client
 */

import { randomUUID } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import {
  createPacer,
  type FetchWithTimeoutOptions,
  fetchWithTimeout,
  requestContextService,
  withRetry,
} from '@cyanheads/mcp-ts-core/utils';
import { DamagedZipError } from '@/services/cache/zip.js';
import type { Auth } from '@/services/entsoe/auth.js';

const API = 'https://fms.tp.entsoe.eu';
const ROOT = 'TP_export';
const LIST_TIMEOUT_MS = 30_000;
const MAX_WAIT_MS = 60_000;
const RATE_LIMIT_PAUSE_MS = 600_000;
/** Statuses worth a second attempt. */
const PASSING = new Set<unknown>([500, 502, 503, 504]);

/** One POST. `read` takes what it needs from the answer, inside the time limit. */
export interface PostRequest<T>
  extends Pick<FetchWithTimeoutOptions, 'body' | 'expectedStatuses' | 'headers'> {
  read: (response: Response) => Promise<T>;
  timeoutMs: number;
  url: string;
}

/** Sends one request in its turn. Fails as a `RequestFailed`, as `rate_limited`, or with whatever `read` threw. */
export type Post = <T>(request: PostRequest<T>) => Promise<T>;

/** A request that failed for good, as `upstream_unavailable`. */
export class RequestFailed extends McpError {
  /** Undefined when no answer came. */
  readonly status: number | undefined;

  constructor(cause: McpError) {
    const status = typeof cause.data?.status === 'number' ? cause.data.status : undefined;
    const what =
      status !== undefined
        ? `answered with status ${status}`
        : cause.code === JsonRpcErrorCode.Timeout
          ? "didn't answer in time"
          : "couldn't be reached";
    super(
      JsonRpcErrorCode.ServiceUnavailable,
      `The ENTSO-E Transparency Platform ${what}.`,
      { reason: 'upstream_unavailable', retryable: true, ...(status !== undefined && { status }) },
      { cause },
    );
    this.status = status;
  }
}

/**
 * Builds the one way out to ENTSO-E: at most 80 requests a minute and 4 at a time, a second attempt when the first failed in
 * passing, and a pause of 10 minutes after a 429, during which every request fails at once. Aborting `signal` ends them all.
 */
export function createPost(signal: AbortSignal): Post {
  const pacer = createPacer({
    name: 'entsoe',
    limits: [{ requests: 80, perMs: 60_000 }],
    maxConcurrent: 4,
    cooldown: { baseMs: RATE_LIMIT_PAUSE_MS, maxMs: RATE_LIMIT_PAUSE_MS },
  });
  signal.addEventListener('abort', () => pacer.dispose(), { once: true });

  return async ({ read, timeoutMs, url, ...options }) => {
    const operation = `entsoe ${url.slice(url.lastIndexOf('/') + 1)}`;
    const context = requestContextService.createRequestContext({ operation });
    const send = async () =>
      read(
        await fetchWithTimeout(url, timeoutMs, context, {
          ...options,
          method: 'POST',
          signal,
          // A redirect could carry the login or the token elsewhere, and the logged body of an error could repeat them.
          redirect: 'error',
          errorBodyLimit: 0,
        }),
      );
    try {
      return await withRetry(() => pacer.run(send, { signal, maxWaitMs: MAX_WAIT_MS }), {
        context,
        isTransient,
        maxRetries: 1,
        operation,
        signal,
      });
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof McpError)) throw error;
      if (error.code !== JsonRpcErrorCode.RateLimited) throw new RequestFailed(error);
      // A request that wasn't sent says how long its turn is away. For the one that met the limit, it's the pause.
      const retryAfter =
        error.data?.reason === 'pacer_shed'
          ? Number(error.data.retryAfter)
          : Math.ceil(pacer.cooldown.remainingMs / 1000);
      throw new McpError(
        JsonRpcErrorCode.RateLimited,
        `ENTSO-E's request limit is reached. Downloads can go on in ${retryAfter} seconds.`,
        { reason: 'rate_limited', retryable: true, retryAfter },
        { cause: error },
      );
    }
  };
}

function isTransient(error: unknown): boolean {
  if (!(error instanceof McpError)) return false;
  if (error.data?.status !== undefined) return PASSING.has(error.data.status);
  return (
    error.code === JsonRpcErrorCode.Timeout || error.code === JsonRpcErrorCode.ServiceUnavailable
  );
}

/** Checks a JSON answer against `schema`. The error leaves out why it failed, since that could quote the answer. */
export function parseAnswer<T>(schema: z.ZodType<T>, text: string, what: string): T {
  let answer: unknown;
  try {
    answer = JSON.parse(text);
  } catch {
    // Stays undefined, which the schema refuses.
  }
  const parsed = schema.safeParse(answer);
  if (parsed.success) return parsed.data;
  throw formatChanged(`${what} no longer has the shape this version reads.`);
}

/** An `upstream_format_changed` error. `detail` says what is wrong, in our words. */
export function formatChanged(message: string, detail?: string): McpError {
  return new McpError(JsonRpcErrorCode.ServiceUnavailable, message, {
    reason: 'upstream_format_changed',
    retryable: false,
    ...(detail !== undefined && { detail }),
  });
}

/** The File Library, by folder and file name. The empty folder name is the root. */
export interface FileLibrary {
  /**
   * Downloads one file's zip into `dir`, passes its path to `use`, and deletes it. A `DamagedZipError` from `use` repeats all
   * that once, and then fails as `upstream_unavailable`.
   */
  download<T>(
    file: { filename: string; folder: string },
    opts: { dir: string; timeoutMs: number },
    use: (zip: string) => Promise<T>,
  ): Promise<T>;
  /** What a folder holds, folders included, with update times in epoch seconds. */
  list(folder: string): Promise<{ name: string; updated: number }[]>;
}

const ListingSchema = z.object({
  contentItemList: z.array(z.object({ name: z.string(), lastUpdatedTimestamp: z.iso.datetime() })),
});

export function createFileLibrary(auth: Auth, post: Post): FileLibrary {
  const pathOf = (folder: string) => (folder ? `/${ROOT}/${folder}/` : `/${ROOT}/`);

  /** Has the token before it queues, so that a login never waits for a turn that this request holds. */
  async function call<T>(
    endpoint: string,
    body: Record<string, unknown>,
    opts: Pick<PostRequest<T>, 'read' | 'timeoutMs'>,
  ): Promise<T> {
    const send = (token: string) =>
      post({
        ...opts,
        url: `${API}/${endpoint}`,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        expectedStatuses: [401],
      });
    const token = await auth.token();
    try {
      return await send(token);
    } catch (error) {
      if (!(error instanceof RequestFailed) || error.status !== 401) throw error;
      auth.drop(token);
      return send(await auth.token());
    }
  }

  return {
    async download({ filename, folder }, { dir, timeoutMs }, use) {
      const body = { folder: pathOf(folder), filename, topLevelFolder: ROOT, downloadAsZip: true };
      for (let attempt = 1; ; attempt++) {
        const zip = join(dir, `${randomUUID()}.zip`);
        try {
          await call('downloadFileContent', body, {
            timeoutMs,
            read: (response) => writeFile(zip, response.body ?? ''),
          });
          return await use(zip);
        } catch (cause) {
          if (!(cause instanceof DamagedZipError)) throw cause;
          if (attempt === 2) {
            throw new McpError(
              JsonRpcErrorCode.ServiceUnavailable,
              'A file from the ENTSO-E Transparency Platform arrived damaged twice.',
              { reason: 'upstream_unavailable', retryable: true },
              { cause },
            );
          }
        } finally {
          // Windows refuses for a moment while another program, such as a virus scanner, has the file open.
          await rm(zip, { force: true, maxRetries: 3 });
        }
      }
    },

    async list(folder) {
      const body = {
        path: pathOf(folder),
        sorterList: [{ key: 'periodCovered.from', ascending: true }],
        pageInfo: { pageIndex: 0, pageSize: 5000 },
      };
      const text = await call('listFolder', body, {
        timeoutMs: LIST_TIMEOUT_MS,
        read: (response) => response.text(),
      });
      const { contentItemList } = parseAnswer(ListingSchema, text, "The File Library's listing");
      return contentItemList.map(({ lastUpdatedTimestamp, name }) => ({
        name,
        updated: Math.floor(Date.parse(lastUpdatedTimestamp) / 1000),
      }));
    },
  };
}
