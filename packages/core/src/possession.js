/**
 * Proof that a holder can open its share, without showing it (STATUS L4, R9.8). A drill asks every
 * holder for one, so a path that no longer works (a lost key, a share that does not open) is found
 * before the secret is needed.
 *
 * Schnorr proof of knowledge of s with s·G = C, where C is the share's value commitment from the
 * version's Feldman commitments (spec/keys.md §6), bound to one request and leaf:
 *   R = k·G,  e = H("notjustme-possession/1", digest, path, C, R) mod n,  z = k + e·s mod n.
 * It verifies when z·G = R + e·C. It shows nothing about s.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { randomElement } from './sharing.js';
import { GROUPS, commitmentAt, commitmentsFromJson, mulBase } from './vss.js';

function challenge(digest, path, commitment, r, ORDER) {
  const parts = ['notjustme-possession/1', digest, path, commitment.toHex(true), r.toHex(true)].map((x) => utf8ToBytes(x));
  const joined = new Uint8Array(parts.reduce((n, p) => n + p.length + 1, 0));
  let at = 0;
  for (const p of parts) {
    joined.set(p, at);
    at += p.length + 1;
  }
  return BigInt(`0x${bytesToHex(sha256(joined))}`) % ORDER;
}

/**
 * Proves possession of the share at `path` for one request.
 * @param {{commitments: Record<string, string[]>, path: string, share: bigint, digest: string, group?: string}} input
 *   group: 'ed25519' for a signing key's shares
 * @returns {{r: string, z: string}} hex
 */
export function proveShare({ commitments, path, share, digest, group = 'p256' }) {
  const G = GROUPS[group];
  const c = commitmentAt(commitmentsFromJson(commitments, G), path);
  const k = randomElement(G.ORDER) || 1n;
  const r = mulBase(k, G);
  const e = challenge(digest, path, c, r, G.ORDER);
  return { r: r.toHex(true), z: ((((k + e * share) % G.ORDER) + G.ORDER) % G.ORDER).toString(16) };
}

/**
 * Checks a possession proof against the version's commitments.
 * @param {{commitments: Record<string, string[]>, path: string, digest: string, proof: {r: string, z: string}, group?: string}} input
 */
export function verifyPossession({ commitments, path, digest, proof, group = 'p256' }) {
  try {
    const G = GROUPS[group];
    const c = commitmentAt(commitmentsFromJson(commitments, G), path);
    const r = G.Point.fromHex(proof.r);
    if (!/^[0-9a-f]{1,64}$/.test(proof.z) || (group !== 'p256' && !r.isTorsionFree())) return false;
    const e = challenge(digest, path, c, r, G.ORDER);
    const left = mulBase(BigInt(`0x${proof.z}`), G);
    const right = e === 0n || c.equals(G.Point.ZERO) ? r : r.add(c.multiply(e));
    return left.equals(right);
  } catch {
    return false;
  }
}
