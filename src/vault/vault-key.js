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

/**
 * @param {Record<string, any>} env
 * @returns {{key_id: string, public_key: string, secretKey: Uint8Array}}
 */
export function vaultKey(env) {
  const hex = env.VAULT_HPKE_SECRET;
  if (typeof hex !== 'string' || !/^[0-9a-f]{64}$/.test(hex)) throw new VaultError(503, 'not_configured', 'The vault key is not configured');
  if (!cache.has(hex)) {
    const secretKey = hexToBytes(hex);
    const publicKey = p256.getPublicKey(secretKey, false);
    cache.set(hex, { key_id: `vault_${bytesToHex(sha256(publicKey)).slice(0, 16)}`, public_key: bytesToHex(publicKey), secretKey });
  }
  return cache.get(hex);
}
