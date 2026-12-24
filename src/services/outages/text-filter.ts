/**
 * @fileoverview Finds words in what operators wrote about an outage.
 * @module services/outages/text-filter
 */

import { normalizeName } from '@/services/areas/normalize.js';
import type { StoredNotice } from '@/services/types.js';

/** Tests whether every word given starts a word of the notice's reason or comment, ignoring case and accents. */
export function textFilter(text: string): (notice: StoredNotice) => boolean {
  const words = normalizeName(text).split(' ').filter(Boolean);
  // Operators repeat a few hundred texts over thousands of notices.
  const known = new Map<string, boolean>();
  return ({ comment, reason }) => {
    const written = `${reason ?? ''} ${comment ?? ''}`;
    const before = known.get(written);
    if (before !== undefined) return before;
    const searched = ` ${normalizeName(written)}`;
    const found = words.length > 0 && words.every((word) => searched.includes(` ${word}`));
    known.set(written, found);
    return found;
  };
}
