/**
 * The per-secret audit chain (master plan §3.5, R8.4). Each entry commits to the previous entry's
 * hash, so a client that remembers a chain head can tell whether later entries extend it or whether
 * history was rewritten. Witnesses countersign heads (phase 3).
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

export const GENESIS = '0'.repeat(64);

/**
 * Canonical JSON: object keys sorted by UTF-16 code units, no whitespace, integers only (as in RFC
 * 8785 for the subset used here). Floats, NaN, undefined and other types are refused, so every
 * implementation hashes the same bytes.
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalJson(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new TypeError('canonical JSON allows only safe integers');
    return String(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  throw new TypeError(`canonical JSON cannot encode ${typeof value}`);
}

/**
 * SHA-256 of an entry's canonical JSON, without its own `hash` member.
 * @param {{seq: number, prev: string, at: string, kind: string, body: unknown}} entry
 */
export function entryHash({ seq, prev, at, kind, body }) {
  return bytesToHex(sha256(utf8ToBytes(canonicalJson({ seq, prev, at, kind, body }))));
}

/**
 * The next entry after `head` (null for the first entry).
 * @param {{seq: number, hash: string} | null} head
 * @param {{at: string, kind: string, body: unknown}} event
 */
export function appendEntry(head, { at, kind, body }) {
  const entry = { seq: head ? head.seq + 1 : 0, prev: head ? head.hash : GENESIS, at, kind, body };
  return { ...entry, hash: entryHash(entry) };
}

/**
 * Checks a run of entries. With `known` (a head the client remembered), the run must contain that
 * exact entry or start right after it, so a rewritten history is detected.
 * @param {object[]} entries consecutive entries, oldest first
 * @param {{known?: {seq: number, hash: string}}} [options]
 * @returns {{ok: true, head: object | null} | {ok: false, index: number, reason: string}}
 */
export function verifyChain(entries, { known } = {}) {
  let previous = null;
  for (const [index, entry] of entries.entries()) {
    if (entryHash(entry) !== entry.hash) return { ok: false, index, reason: 'hash does not match the entry' };
    if (previous) {
      if (entry.seq !== previous.seq + 1 || entry.prev !== previous.hash) return { ok: false, index, reason: 'entry does not follow the previous one' };
      if (entry.at < previous.at) return { ok: false, index, reason: 'time goes backwards' };
    } else if (entry.seq === 0 && entry.prev !== GENESIS) return { ok: false, index, reason: 'first entry must follow the genesis value' };
    previous = entry;
  }
  if (known) {
    const first = entries[0];
    const match = entries.find((e) => e.seq === known.seq);
    const extends_ = match ? match.hash === known.hash : first && first.seq === known.seq + 1 && first.prev === known.hash;
    if (!extends_) return { ok: false, index: 0, reason: 'does not extend the head this client remembered' };
  }
  return { ok: true, head: previous };
}
