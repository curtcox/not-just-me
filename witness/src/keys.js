/**
 * The witness's keys, both derived from the Worker secret WITNESS_SECRET (32 bytes, hex, set in
 * account B only): an Ed25519 key that signs receipts and releases, and a P-256 HPKE key that its
 * share of each secret is wrapped to (spec/witness.md §1).
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { extract, expand } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { deriveLeafKey } from '../../packages/core/src/keys.js';
import { VaultError } from '../../src/vault/errors.js';

const cache = new Map();
const HEX = /^[0-9a-f]{64}$/;

/**
 * The witness's keys. During a rotation (docs/ops/runbooks.md §4), WITNESS_SECRET_PREVIOUS still
 * opens shares wrapped to the old HPKE key, until every secret it keeps has a version dealt to the new
 * one; receipts and releases are signed with the new key at once.
 * @param {Record<string, any>} env
 * @returns {{id: string, signSecret: Uint8Array, sign_key: string, hpkeSecret: Uint8Array, hpke_key: string, previousHpkeSecret?: Uint8Array}}
 */
export function witnessKeys(env) {
  const current = derive(env, env.WITNESS_SECRET);
  const old = env.WITNESS_SECRET_PREVIOUS;
  if (old === undefined || old === '') return current;
  if (typeof old !== 'string' || !HEX.test(old) || old === env.WITNESS_SECRET) throw new VaultError(503, 'not_configured', 'The previous witness key is not valid');
  return { ...current, previousHpkeSecret: derive(env, old).hpkeSecret };
}

function derive(env, hex) {
  if (typeof hex !== 'string' || !HEX.test(hex)) throw new VaultError(503, 'not_configured', 'The witness key is not configured');
  const id = env.WITNESS_ID || 'clock';
  const key = `${id} ${hex}`;
  if (!cache.has(key)) {
    const prk = extract(sha256, hexToBytes(hex), utf8ToBytes('notjustme-witness/1'));
    const signSecret = expand(sha256, prk, utf8ToBytes('sign'), 32);
    const hpke = deriveLeafKey(expand(sha256, prk, utf8ToBytes('hpke'), 32), 'witness');
    cache.set(key, { id, signSecret, sign_key: bytesToHex(ed25519.getPublicKey(signSecret)), hpkeSecret: hpke.secretKey, hpke_key: bytesToHex(hpke.publicKey) });
  }
  return cache.get(key);
}
