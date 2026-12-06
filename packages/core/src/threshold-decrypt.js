/**
 * Threshold decryption (STATUS U1, spec/inplace.md §2). A decryption key is a secret whose data key
 * is used in place as a P-256 private key: its public key is the dealing's root commitment s·G
 * (spec/keys.md §6), so anyone can encrypt to it, and nobody ever holds s.
 *
 * Encryption is ECIES: a fresh e gives E = e·G and Z = e·P; the content key is HKDF(Z, E). To decrypt,
 * each holder in a qualifying set sends Dₗ = sₗ·E with a Chaum–Pedersen proof that log_G Cₗ = log_E Dₗ,
 * where Cₗ is its share's commitment. The requester checks every proof and combines Z = Σ wₗ·Dₗ with
 * the procedure's weights. Z opens that one ciphertext and nothing else; s never exists anywhere.
 */
import { p256 } from '@noble/curves/nist.js';
import { gcm } from '@noble/ciphers/aes.js';
import { extract, expand } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { effectiveTree } from './procedure.js';
import { ORDER, coefficients, randomElement } from './sharing.js';
import { commitmentAt, commitmentsFromJson } from './vss.js';
import { open, seal } from './hpke.js';

const { Point } = p256;
const mod = (a) => ((a % ORDER) + ORDER) % ORDER;
const ECIES_INFO = utf8ToBytes('notjustme-ecies/1');
const POINT = /^0[23][0-9a-f]{64}$/;

/** The public key of a decryption key: its dealing's root commitment, compressed hex. */
export const publicKeyOf = (commitments) => commitments?.r?.[0] ?? null;

const contentKey = (z, e) => expand(sha256, extract(sha256, z.toBytes(true), e.toBytes(true)), ECIES_INFO, 32);

/**
 * Encrypts to a decryption key's public key. Anyone can do this; no approval is needed.
 * @param {string} publicKey compressed hex
 * @param {Uint8Array} plaintext
 * @param {Uint8Array} [aad] what the ciphertext is bound to, such as a document id
 * @returns {{e: string, iv: string, ct: string}} hex
 */
export function encryptTo(publicKey, plaintext, aad = new Uint8Array(0)) {
  const p = Point.fromHex(publicKey);
  const k = randomElement(ORDER) || 1n;
  const e = Point.BASE.multiply(k);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = gcm(contentKey(p.multiply(k), e), iv, aad).encrypt(plaintext);
  return { e: e.toHex(true), iv: bytesToHex(iv), ct: bytesToHex(ct) };
}

function challenge(digest, path, c, e, d, a1, a2) {
  const parts = [utf8ToBytes(`notjustme-partial/1|${digest}|${path}|`), ...[c, e, d, a1, a2].map((pt) => pt.toBytes(true))];
  return mod(BigInt(`0x${bytesToHex(sha256(concatBytes(...parts)))}`));
}

/**
 * A holder's partial decryption of E with its share, and the proof that it used the share the
 * commitments name. `digest` binds the proof to one request.
 * @param {{commitments: Record<string, string[]>, path: string, share: bigint, e: string, digest: string}} input
 * @returns {{d: string, c: string, z: string}} hex
 */
export function partialDecrypt({ commitments, path, share, e, digest }) {
  const ePoint = Point.fromHex(e);
  const cPoint = commitmentAt(commitmentsFromJson(commitments), path);
  if (mod(share) === 0n) throw new Error('a zero share cannot decrypt');
  const d = ePoint.multiply(mod(share));
  const k = randomElement(ORDER) || 1n;
  const a1 = Point.BASE.multiply(k);
  const a2 = ePoint.multiply(k);
  const c = challenge(digest, path, cPoint, ePoint, d, a1, a2);
  return { d: d.toHex(true), c: c.toString(16), z: mod(k + c * share).toString(16) };
}

/**
 * Checks a partial decryption against the commitments.
 * @param {{commitments: Record<string, string[]>, path: string, e: string, digest: string, partial: {d: string, c: string, z: string}}} input
 */
export function verifyPartial({ commitments, path, e, digest, partial }) {
  try {
    if (!POINT.test(partial.d) || !/^[0-9a-f]{1,64}$/.test(partial.c) || !/^[0-9a-f]{1,64}$/.test(partial.z)) return false;
    const ePoint = Point.fromHex(e);
    const cPoint = commitmentAt(commitmentsFromJson(commitments), path);
    const d = Point.fromHex(partial.d);
    const c = BigInt(`0x${partial.c}`);
    const z = BigInt(`0x${partial.z}`);
    if (c >= ORDER || z >= ORDER || z === 0n) return false;
    const neg = (pt) => (c === 0n || pt.equals(Point.ZERO) ? Point.ZERO : pt.multiply(c).negate());
    const a1 = Point.BASE.multiply(z).add(neg(cPoint));
    const a2 = ePoint.multiply(z).add(neg(d));
    return challenge(digest, path, cPoint, ePoint, d, a1, a2) === c;
  } catch {
    return false;
  }
}

/** Partials whose proofs do not check out. */
export class BadPartialError extends Error {
  /** @param {string[]} paths */
  constructor(paths) {
    super(`the partial decryptions at ${paths.join(', ')} do not match the key's commitments`);
    this.paths = paths;
  }
}

/**
 * The requester's step: check every partial and combine a qualifying set into the shared point,
 * then open the ciphertext.
 * @param {{procedure: any, commitments: Record<string, string[]>, digest: string, partials: {path: string, partial: {d: string, c: string, z: string}}[], ciphertext: {e: string, iv: string, ct: string}, aad?: Uint8Array}} input
 * @returns {Uint8Array} the plaintext
 */
export function thresholdDecrypt({ procedure, commitments, digest, partials, ciphertext, aad = new Uint8Array(0) }) {
  const bad = partials.filter((p) => !verifyPartial({ commitments, path: p.path, e: ciphertext.e, digest, partial: p.partial })).map((p) => p.path);
  if (bad.length) throw new BadPartialError(bad);
  const weights = coefficients(effectiveTree(procedure), partials.map((p) => p.path));
  if (!weights) throw new Error('the partial decryptions do not satisfy the procedure');
  let z = Point.ZERO;
  for (const p of partials) if (weights.has(p.path) && mod(weights.get(p.path))) z = z.add(Point.fromHex(p.partial.d).multiply(mod(weights.get(p.path))));
  const e = Point.fromHex(ciphertext.e);
  return gcm(contentKey(z, e), hexToBytes(ciphertext.iv), aad).decrypt(hexToBytes(ciphertext.ct));
}

/** Bytes of a partial for wrapping to the requester: d ‖ c ‖ z, 33 + 32 + 32. */
export function partialToBytes({ d, c, z }) {
  return concatBytes(hexToBytes(d), hexToBytes(c.padStart(64, '0')), hexToBytes(z.padStart(64, '0')));
}

/** The inverse of partialToBytes. */
export function partialFromBytes(bytes) {
  if (bytes.length !== 97) throw new Error('a partial is 97 bytes');
  const scalar = (b) => BigInt(`0x${bytesToHex(b)}`).toString(16);
  return { d: bytesToHex(bytes.slice(0, 33)), c: scalar(bytes.slice(33, 65)), z: scalar(bytes.slice(65)) };
}

const PARTIAL_INFO = utf8ToBytes('notjustme-partial/1');
const partialAad = ({ secret, version, path, digest }) => utf8ToBytes(JSON.stringify(['notjustme-partial/1', secret, version, path, digest]));

/**
 * A holder's step for a decrypt request: open its share, check it, compute the partial decryption
 * and wrap it to the request's ephemeral key. Only the requester can read it, so the vault never
 * holds enough partials to decrypt (D2).
 * @param {{secret: string, version: number, path: string, share: bigint, commitments: Record<string, string[]>, target: string, digest: string, ephemeralKey: string}} input
 * @returns {string} hex
 */
export function wrapPartial({ secret, version, path, share, commitments, target, digest, ephemeralKey }) {
  const partial = partialDecrypt({ commitments, path, share, e: target, digest });
  return bytesToHex(seal(hexToBytes(ephemeralKey), partialToBytes(partial), { info: PARTIAL_INFO, aad: partialAad({ secret, version, path, digest }) }));
}

/**
 * The requester opens a wrapped partial.
 * @param {Uint8Array} ephemeralSecretKey
 * @param {string} wrapped hex
 * @param {{secret: string, version: number, path: string, digest: string}} where
 */
export function unwrapPartial(ephemeralSecretKey, wrapped, where) {
  return partialFromBytes(open(ephemeralSecretKey, hexToBytes(wrapped), { info: PARTIAL_INFO, aad: partialAad(where) }));
}
