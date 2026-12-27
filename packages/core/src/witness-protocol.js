/**
 * What the time witness signs, and how anyone checks it (spec/witness.md). The witness signs with
 * Ed25519 over canonical JSON: receipts that fix when a request opened (so waits cannot be backdated),
 * and its share releases. A secret's version document names the procedure and who each person is;
 * the owner's device signs its digest, so the witness enforces the procedure the owner chose, not one
 * the vault reports.
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { canonicalJson } from './audit.js';

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const bytesOf = (value) => utf8ToBytes(canonicalJson(value));

/** base64url(SHA-256(canonical JSON)), the digest form used throughout. */
export const digestOf = (value) => b64url(sha256(bytesOf(value)));

/**
 * The document a version statement signs.
 * @param {{secret: string, version: number, procedure: any, custodians: Record<string, string>, fingerprint?: string, gate?: string, agents?: Record<string, {device: string, deviceKey: string}>}} v
 *   custodians maps person ids to DBA accounts
 */
export const versionDocument = ({ secret, version, procedure, custodians, fingerprint, agents, gate }) => ({ format: 'notjustme-version/1', secret, version, procedure, custodians, ...(fingerprint ? { fingerprint } : {}), ...(gate ? { gate } : {}), ...(agents && Object.keys(agents).length ? { agents } : {}) });

/**
 * Signs a witness statement (a receipt or a release).
 * @param {Record<string, unknown>} payload with typ
 * @param {Uint8Array} secretKey Ed25519 seed
 * @returns {string} hex signature
 */
export function witnessSign(payload, secretKey) {
  return bytesToHex(ed25519.sign(bytesOf(payload), secretKey));
}

/**
 * Checks a witness signature.
 * @param {Record<string, unknown>} payload
 * @param {string} signature hex
 * @param {string} publicKey hex
 */
export function witnessVerify(payload, signature, publicKey) {
  try {
    return ed25519.verify(hexToBytes(signature), bytesOf(payload), hexToBytes(publicKey));
  } catch {
    return false;
  }
}

/** The receipt payload for a request (spec/witness.md §2). */
export const receiptPayload = ({ witness, digest, opened_at }) => ({ typ: 'notjustme-receipt/1', witness, request: digest, opened_at });

/** The payload of a witness's share release (spec/witness.md §3). */
export const witnessReleasePayload = ({ witness, digest, path, wrapped }) => ({ typ: 'notjustme-witness-release/1', witness, request: digest, path, wrapped });
