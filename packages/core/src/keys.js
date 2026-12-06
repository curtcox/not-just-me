/**
 * Leaf keys and share wrapping (master plan §3.1, §3.4).
 *
 * A holder's leaf key is a P-256 key pair. On the web it is derived from a WebAuthn PRF output, so
 * the private key exists only while the authenticator answers, and is never stored. Its public key is
 * registered once, which lets anyone (the dealer, a re-sharing quorum) wrap a share to it while the
 * holder is offline. Wrapped shares are bound with associated data to the secret, its version and the
 * leaf, so a wrapped share cannot be replayed into another position.
 */
import { p256 } from '@noble/curves/nist.js';
import { extract, expand } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { open, seal } from './hpke.js';
import { ORDER, fromBytes, toBytes } from './sharing.js';

/** The WebAuthn PRF input (`prf.eval.first`) every client sends for leaf keys. */
export const PRF_SALT = sha256(utf8ToBytes('notjustme-leaf-key/1 prf input'));
const HKDF_SALT = utf8ToBytes('notjustme-leaf-key/1');
const WRAP_INFO = utf8ToBytes('notjustme-share/1');

/**
 * Derives a leaf key pair from a 32-byte PRF output. 48 bytes of HKDF output reduced modulo n − 1,
 * plus one, give a nonzero scalar with negligible bias.
 * @param {Uint8Array} prfOutput
 * @param {string} [context] distinguishes several keys from one authenticator
 */
export function deriveLeafKey(prfOutput, context = 'leaf') {
  if (!(prfOutput instanceof Uint8Array) || prfOutput.length !== 32) throw new RangeError('PRF output must be 32 bytes');
  const okm = expand(sha256, extract(sha256, prfOutput, HKDF_SALT), utf8ToBytes(context), 48);
  let n = 0n;
  for (const b of okm) n = (n << 8n) | BigInt(b);
  const secretKey = toBytes((n % (ORDER - 1n)) + 1n);
  return { secretKey, publicKey: p256.getPublicKey(secretKey, false) };
}

/**
 * The associated data that binds a wrapped share to its place.
 * @param {{secret: string, version: number, path: string, key: string}} where
 */
export function shareAad({ secret, version, path, key }) {
  return utf8ToBytes(JSON.stringify(['notjustme-share/1', secret, version, path, key]));
}

/**
 * Wraps a share (a field element) to a holder's leaf public key.
 * @param {Uint8Array} publicKey
 * @param {bigint} share
 * @param {{secret: string, version: number, path: string, key: string}} where
 */
export function wrapShare(publicKey, share, where) {
  return seal(publicKey, toBytes(share), { info: WRAP_INFO, aad: shareAad(where) });
}

/**
 * Unwraps a share. Throws if the key or the binding is wrong.
 * @param {Uint8Array} secretKey
 * @param {Uint8Array} wrapped
 * @param {{secret: string, version: number, path: string, key: string}} where
 * @param {bigint} [order] the field of the secret's group (P-256 unless it is a signing key)
 */
export function unwrapShare(secretKey, wrapped, where, order = ORDER) {
  const share = fromBytes(open(secretKey, wrapped, { info: WRAP_INFO, aad: shareAad(where) }));
  if (share >= order) throw new RangeError('share is not a field element');
  return share;
}

/** The receiving-key label of contributor `from`'s part of a leaf, so parts cannot be swapped. */
export const partKey = (key, from) => `${key}<${from}`;

/**
 * Opens a stored share with its holder's key: a dealt share, or the weighted sum of re-shared parts.
 * @param {Uint8Array} secretKey
 * @param {{path: string, key: string, wrapped?: string, parts?: {from: string, weight: string, wrapped: string}[]}} share
 * @param {{secret: string, version: number, order?: bigint}} where
 * @returns {bigint}
 */
export function openShare(secretKey, share, { secret, version, order = ORDER }) {
  if (!share.parts) return unwrapShare(secretKey, hexToBytes(share.wrapped), { secret, version, path: share.path, key: share.key }, order);
  let sum = 0n;
  for (const part of share.parts) {
    const value = unwrapShare(secretKey, hexToBytes(part.wrapped), { secret, version, path: share.path, key: partKey(share.key, part.from) }, order);
    sum = (sum + BigInt(`0x${part.weight}`) * value) % order;
  }
  return sum;
}
