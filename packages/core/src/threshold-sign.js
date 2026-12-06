/**
 * Threshold Ed25519 signing over a procedure's access structure (spike S3,
 * done/spike-s3-threshold-signing.md). It produces ordinary Ed25519 signatures, checked by any
 * standard verifier, without the private key ever being assembled.
 *
 * FROST (RFC 9591, noble's implementation) weights signers by Lagrange coefficients over their
 * identifiers, which only covers flat thresholds. For a qualified set S of size t from our tree, each
 * signer i ∈ S uses identifier i (1…t) and the session share s′ᵢ = wᵢ·sᵢ·λᵢ⁻¹, where wᵢ is its
 * LSSS weight (sharing.js `coefficients`) and λᵢ the Lagrange coefficient for {1…t} at 0. Then
 * Σ λᵢ·s′ᵢ = Σ wᵢ·sᵢ = s, so FROST t-of-t over the session shares signs with s. Weights and
 * identifiers are public, so each signer computes its own session share locally.
 */
import { ed25519, ed25519_FROST as frost } from '@noble/curves/ed25519.js';
import { coefficients, invert, lagrangeAtZero } from './sharing.js';

/** The Ed25519 group order: shares of a signing key live in this field. */
export const ED25519_ORDER = ed25519.Point.Fn.ORDER;
const L = ED25519_ORDER;

const scalarBytes = (n) => {
  const out = new Uint8Array(32);
  let v = n;
  for (let i = 0; i < 32; i++, v >>= 8n) out[i] = Number(v & 0xffn);
  return out;
};
const mulB = (k) => ed25519.Point.BASE.multiply(k).toBytes();

/**
 * The public key for a group secret scalar.
 * @param {bigint} secret
 */
export function publicKeyOf(secret) {
  return mulB(secret);
}

/**
 * The signing session for a qualified set, in a fixed order (the order of `set`).
 * @param {import('./procedure.js').Node} tree
 * @param {string[]} set leaf paths taking part
 */
export function session(tree, set) {
  const weights = coefficients(tree, set, L);
  if (!weights) throw new Error('the signers do not satisfy the procedure');
  // coefficients() may choose fewer leaves than offered; only the chosen ones sign.
  const signers = set.filter((path) => weights.has(path));
  const lambdas = lagrangeAtZero(signers.map((_, i) => BigInt(i + 1)), L);
  return signers.map((path, i) => ({ path, identifier: frost.Identifier.fromNumber(i + 1), factor: (weights.get(path) * invert(lambdas[i], L)) % L }));
}

/**
 * A signer's FROST secret package for this session, from its share.
 * @param {{identifier: string, factor: bigint}} member from `session`
 * @param {bigint} share
 */
export function sessionSecret(member, share) {
  return { identifier: member.identifier, signingShare: scalarBytes((member.factor * share) % L) };
}

/**
 * The coordinator's public package for the session. `verifyingShares` maps each path to that leaf's
 * verifying share (shareₗ·B); in production they come from the dealing's commitments.
 * @param {ReturnType<typeof session>} members
 * @param {Uint8Array} groupPublicKey
 * @param {Record<string, Uint8Array>} verifyingShares
 */
export function sessionPublic(members, groupPublicKey, verifyingShares) {
  const scaled = Object.fromEntries(members.map((m) => [m.identifier, ed25519.Point.fromBytes(verifyingShares[m.path]).multiply(m.factor).toBytes()]));
  return { signers: { min: members.length, max: members.length }, commitments: [groupPublicKey], verifyingShares: scaled };
}

/** Round one for a signer: fresh nonces and their public commitments. */
export const commit = (secret) => frost.commit(secret);
/** Round two for a signer: its signature share. */
export const signShare = (secret, pub, nonces, commitmentList, message) => frost.signShare(secret, pub, nonces, commitmentList, message);
/** The coordinator checks one signature share. */
export const verifyShare = (pub, commitmentList, message, identifier, sigShare) => frost.verifyShare(pub, commitmentList, message, identifier, sigShare);
/** The coordinator combines the shares into one Ed25519 signature. */
export const aggregate = (pub, commitmentList, message, sigShares) => frost.aggregate(pub, commitmentList, message, sigShares);

/**
 * The verifying share of a leaf: shareₗ·B.
 * @param {bigint} share
 */
export const verifyingShare = (share) => mulB(share);
