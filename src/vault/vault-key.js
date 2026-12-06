/**
 * The vault's own HPKE key pair (spec/keys.md), which its one share of every secret is wrapped to.
 * The private key is the Worker secret VAULT_HPKE_SECRET (32 bytes, hex), set by the owner
 * (docs/ops/setup.md). It never leaves the Worker and never appears in storage or logs.
 */
import { p256 } from '@noble/curves/nist.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { VaultError } from './errors.js';

const cache = new Map();
const HEX = /^[0-9a-f]{64}$/;

function pair(hex) {
  if (!cache.has(hex)) {
    const secretKey = hexToBytes(hex);
    const publicKey = p256.getPublicKey(secretKey, false);
    cache.set(hex, { key_id: `vault_${bytesToHex(sha256(publicKey)).slice(0, 16)}`, public_key: bytesToHex(publicKey), secretKey });
  }
  return cache.get(hex);
}

/**
 * The vault's key, and the one before it while a rotation runs (docs/ops/runbooks.md §4):
 * VAULT_HPKE_SECRET_PREVIOUS opens shares wrapped to the old key, which are re-wrapped to the new
 * one as each secret is next used.
 * @param {Record<string, any>} env
 * @returns {{key_id: string, public_key: string, secretKey: Uint8Array, previous?: {key_id: string, public_key: string, secretKey: Uint8Array}}}
 */
export function vaultKey(env) {
  const hex = env.VAULT_HPKE_SECRET;
  if (typeof hex !== 'string' || !HEX.test(hex)) throw new VaultError(503, 'not_configured', 'The vault key is not configured');
  const old = env.VAULT_HPKE_SECRET_PREVIOUS;
  if (old === undefined || old === '') return pair(hex);
  if (typeof old !== 'string' || !HEX.test(old) || old === hex) throw new VaultError(503, 'not_configured', 'The previous vault key is not valid');
  return { ...pair(hex), previous: pair(old) };
}

/**
 * The vault's secret key for a share it holds: the current key, or the previous one during a
 * rotation. A share wrapped to a key the vault no longer has cannot be opened.
 * @param {ReturnType<typeof vaultKey>} vault
 * @param {{key_id: string}} share
 */
export function keyFor(vault, share) {
  if (share.key_id === vault.key_id) return vault.secretKey;
  if (vault.previous && share.key_id === vault.previous.key_id) return vault.previous.secretKey;
  throw new VaultError(503, 'vault_key_missing', "The vault's share is wrapped to a key this deployment does not have");
}
