/**
 * The vault's client for the time witnesses it works with (spec/witness.md). WITNESSES is JSON:
 * [{"id": "clock", "url": "https://witness.example"}]. The witness runs in another Cloudflare
 * account (P5); anything but a clear answer from it fails closed.
 */
import { MINUTE_MS } from '../../packages/core/src/durations.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { check, VaultError } from './errors.js';

const KEY_TTL_MS = 10 * MINUTE_MS;
/** Witness keys by URL, shared by the clients in one isolate. */
const cache = new Map();

/**
 * @param {Record<string, any>} env
 * @param {{fetch?: typeof fetch, now?: () => number}} [options]
 */
export function witnessClient(env, { fetch = (...args) => globalThis.fetch(...args), now = () => Date.now() } = {}) {
  let list = [];
  try {
    list = env.WITNESSES ? JSON.parse(env.WITNESSES) : [];
  } catch {
    list = [];
  }
  const find = (id) => {
    const w = list.find((x) => x.id === id);
    check(w, 400, 'unknown_witness', `This vault does not work with a time witness called ${id}`);
    return w;
  };
  const call = async (id, path, body) => {
    const w = find(id);
    let response;
    try {
      response = await fetch(new Request(`${w.url}${path}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
    } catch {
      throw new VaultError(503, 'witness_unavailable', `The time witness ${id} cannot be reached; nothing was changed`);
    }
    const answer = await response.json().catch(() => ({}));
    if (response.ok) return answer;
    if (response.status >= 500) throw new VaultError(503, 'witness_unavailable', `The time witness ${id} is not answering; nothing was changed`);
    throw new VaultError(response.status, answer.code || 'witness_refused', `The time witness ${id} says: ${answer.error || 'no'}`, answer.details);
  };
  return {
    /** The witnesses this vault works with, as listed to clients. */
    list: () => list.map(({ id, url }) => ({ id, url })),
    /** A witness's public keys, as a dealing receiver. */
    async keys(id) {
      const hit = cache.get(`${find(id).url} ${id}`);
      if (hit && now() - hit.at < KEY_TTL_MS) return hit.keys;
      const k = await call(id, '/.well-known/notjustme-witness.json');
      check(k.id === id && /^[0-9a-f]{64}$/.test(k.sign_key || '') && /^04[0-9a-f]{128}$/.test(k.hpke_key || ''), 503, 'witness_unavailable', `The time witness ${id} published bad keys`);
      const keys = { key_id: `witness_${bytesToHex(sha256(hexToBytes(k.hpke_key))).slice(0, 16)}`, public_key: k.hpke_key, sign_key: k.sign_key };
      cache.set(`${find(id).url} ${id}`, { at: now(), keys });
      return keys;
    },
    acceptVersion: (id, secret, body) => call(id, `/v1/secrets/${secret}/versions`, body),
    receipt: (id, secret, request, proposal) => call(id, `/v1/secrets/${secret}/receipts`, { request, ...(proposal ? { proposal } : {}) }),
    release: (id, secret, digest, body) => call(id, `/v1/secrets/${secret}/requests/${digest}/release`, body),
    contribute: (id, secret, digest, body) => call(id, `/v1/secrets/${secret}/requests/${digest}/contribute`, body),
  };
}
