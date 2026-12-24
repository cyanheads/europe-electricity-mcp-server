/**
 * @fileoverview Loaded by Bun ahead of the server in a process of its own: puts the fake platform behind `fetch`, so that the
 * process has no network, and writes down at its end what was asked of the platform.
 * @module tests/helpers/child-platform
 */

import { writeFileSync } from 'node:fs';
import { isMainThread } from 'node:worker_threads';
import {
  createFakePlatform,
  endlessAnswer,
  type FakePlatform,
  type RequestKind,
} from './fake-platform.js';

/** The `FAKE_PLATFORM` variable, as JSON. */
export interface ChildPlatform {
  /** Answers to requests of this kind start and never end. */
  endless?: RequestKind;
  published: { content: string; exported: string; name: string }[];
  /** Path for the `ChildRequests`, as JSON. */
  record: string;
}

/** What the process asked for. */
export type ChildRequests = Pick<FakePlatform, 'requests' | 'strays'>;

// The thread that stores files can be loaded this way too, and sends nothing.
if (isMainThread) {
  const { endless, published, record }: ChildPlatform = JSON.parse(process.env.FAKE_PLATFORM ?? '');
  const platform = createFakePlatform();
  for (const { content, exported, name } of published) platform.publish(name, content, exported);
  if (endless) platform.answer(endless, (_nth, request) => endlessAnswer(request));
  process.on('exit', () => {
    const { requests, strays }: ChildRequests = platform;
    writeFileSync(record, JSON.stringify({ requests, strays }));
  });
}
