/**
 * HPKE (RFC 9180), base mode, single-shot, with one fixed suite: DHKEM(P-256, HKDF-SHA256),
 * HKDF-SHA256 and AES-256-GCM. It wraps leaf shares to holders' public keys (master plan §3.1).
 * Synchronous and pure (the @noble libraries), so the Worker, the witness, browsers and the native
 * shells compute the same bytes. Interoperability with an independent implementation is tested.
 */
import { p256 } from '@noble/curves/nist.js';
import { extract, expand } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { gcm } from '@noble/ciphers/aes.js';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';

const KEM_ID = 0x0010;
const KDF_ID = 0x0001;
const AEAD_ID = 0x0002;
const N_SECRET = 32;
const N_K = 32;
const N_N = 12;
export const N_ENC = 65;

const i2osp = (value, length) => {
  const out = new Uint8Array(length);
  for (let i = length - 1, v = value; i >= 0; i--, v >>= 8) out[i] = v & 0xff;
  return out;
};
const VERSION = utf8ToBytes('HPKE-v1');
const KEM_SUITE = concatBytes(utf8ToBytes('KEM'), i2osp(KEM_ID, 2));
const HPKE_SUITE = concatBytes(utf8ToBytes('HPKE'), i2osp(KEM_ID, 2), i2osp(KDF_ID, 2), i2osp(AEAD_ID, 2));
const EMPTY = new Uint8Array(0);

const labeledExtract = (suite, salt, label, ikm) => extract(sha256, concatBytes(VERSION, suite, utf8ToBytes(label), ikm), salt);
const labeledExpand = (suite, prk, label, info, length) => expand(sha256, prk, concatBytes(i2osp(length, 2), VERSION, suite, utf8ToBytes(label), info), length);

function dh(secretKey, publicKey) {
  // The x-coordinate of the shared point, as RFC 9180 §7.1.3 requires for the NIST curves.
  return p256.getSharedSecret(secretKey, publicKey, true).slice(1);
}

function sharedSecret(dhValue, enc, publicKeyR) {
  const prk = labeledExtract(KEM_SUITE, EMPTY, 'eae_prk', dhValue);
  return labeledExpand(KEM_SUITE, prk, 'shared_secret', concatBytes(enc, publicKeyR), N_SECRET);
}

function keySchedule(shared, info) {
  const pskIdHash = labeledExtract(HPKE_SUITE, EMPTY, 'psk_id_hash', EMPTY);
  const infoHash = labeledExtract(HPKE_SUITE, EMPTY, 'info_hash', info);
  const context = concatBytes(new Uint8Array([0]), pskIdHash, infoHash);
  const secret = labeledExtract(HPKE_SUITE, shared, 'secret', EMPTY);
  return { key: labeledExpand(HPKE_SUITE, secret, 'key', context, N_K), nonce: labeledExpand(HPKE_SUITE, secret, 'base_nonce', context, N_N) };
}

/**
 * Normalizes a public key to its 65-byte uncompressed form, validating that it is on the curve.
 * @param {Uint8Array} publicKey compressed or uncompressed
 */
export function uncompressed(publicKey) {
  return p256.Point.fromBytes(publicKey).toBytes(false);
}

/**
 * A new P-256 key pair. The public key is uncompressed (65 bytes).
 * @returns {{secretKey: Uint8Array, publicKey: Uint8Array}}
 */
export function generateKeyPair() {
  const secretKey = p256.utils.randomSecretKey();
  return { secretKey, publicKey: p256.getPublicKey(secretKey, false) };
}

/**
 * Encrypts to a recipient. Returns enc (65 bytes) followed by the ciphertext.
 * @param {Uint8Array} recipientPublicKey
 * @param {Uint8Array} plaintext
 * @param {{info?: Uint8Array, aad?: Uint8Array, ephemeralSecretKey?: Uint8Array}} [options] the ephemeral key is for test vectors only
 */
export function seal(recipientPublicKey, plaintext, { info = EMPTY, aad = EMPTY, ephemeralSecretKey } = {}) {
  const publicKeyR = uncompressed(recipientPublicKey);
  const secretKeyE = ephemeralSecretKey || p256.utils.randomSecretKey();
  const enc = p256.getPublicKey(secretKeyE, false);
  const { key, nonce } = keySchedule(sharedSecret(dh(secretKeyE, publicKeyR), enc, publicKeyR), info);
  return concatBytes(enc, gcm(key, nonce, aad).encrypt(plaintext));
}

/**
 * A recipient whose private key may live in hardware (STATUS M1): its public key, and the
 * Diffie-Hellman step alone, which returns the shared point's x-coordinate (32 bytes) for a
 * sender's encapsulated key. Secure Enclave and StrongBox keys can do this step but never export
 * the private key. A plain secret key is turned into one here.
 * @typedef {{publicKey: Uint8Array, dh: (enc: Uint8Array) => Uint8Array}} Recipient
 */

/**
 * @param {Uint8Array | Recipient} recipient
 * @returns {Recipient}
 */
export function recipientOf(recipient) {
  if (recipient instanceof Uint8Array) return { publicKey: p256.getPublicKey(recipient, false), dh: (enc) => dh(recipient, enc) };
  if (!recipient || typeof recipient.dh !== 'function' || !(recipient.publicKey instanceof Uint8Array)) throw new TypeError('recipient must be a secret key or {publicKey, dh}');
  return { publicKey: uncompressed(recipient.publicKey), dh: recipient.dh };
}

/** The sender's encapsulated key at the start of a sealed value: what a recipient's dh step needs. */
export function encOf(sealed) {
  if (sealed.length < N_ENC + 16) throw new Error('sealed value too short');
  return sealed.slice(0, N_ENC);
}

/**
 * Decrypts what `seal` produced. Throws if the ciphertext, info or aad do not match.
 * @param {Uint8Array | Recipient} recipient the secret key, or a hardware key's dh step
 * @param {Uint8Array} sealed enc followed by the ciphertext
 * @param {{info?: Uint8Array, aad?: Uint8Array}} [options]
 */
export function open(recipient, sealed, { info = EMPTY, aad = EMPTY } = {}) {
  const enc = encOf(sealed);
  const { publicKey: publicKeyR, dh: agree } = recipientOf(recipient);
  const shared = agree(enc);
  if (!(shared instanceof Uint8Array) || shared.length !== 32) throw new Error('dh must return the 32-byte x-coordinate');
  const { key, nonce } = keySchedule(sharedSecret(shared, enc, publicKeyR), info);
  return gcm(key, nonce, aad).decrypt(sealed.slice(N_ENC));
}
