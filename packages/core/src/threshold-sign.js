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
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { open, seal } from './hpke.js';
import { effectiveTree } from './procedure.js';
import { coefficients, invert, lagrangeAtZero, randomElement } from './sharing.js';
import { GROUPS, commitmentAt, commitmentsFromJson } from './vss.js';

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

/**
 * Each signer's verifying share from an Ed25519 dealing's commitments (spec/keys.md §6), so they never
 * come from the signers themselves.
 * @param {Record<string, string[]>} commitments JSON, Ed25519 points
 * @param {string[]} paths
 * @returns {Record<string, Uint8Array>}
 */
export function verifyingSharesFrom(commitments, paths) {
  const parsed = commitmentsFromJson(commitments, GROUPS.ed25519);
  if (!parsed) throw new Error('the commitments are not Ed25519 commitments');
  return Object.fromEntries(paths.map((path) => [path, commitmentAt(parsed, path).toBytes()]));
}

/**
 * The scalar of an existing Ed25519 key, from its 32-byte seed (RFC 8032 §5.1.5), to import it as a
 * signing key. Signatures made with shares of it verify under the same public key.
 * @param {Uint8Array} seed
 * @returns {{scalar: bigint, publicKey: Uint8Array}}
 */
export function importSeed(seed) {
  if (!(seed instanceof Uint8Array) || seed.length !== 32) throw new RangeError('an Ed25519 seed is 32 bytes');
  const { scalar, pointBytes } = ed25519.utils.getExtendedPublicKey(seed);
  return { scalar: scalar % L, publicKey: pointBytes };
}

// ---- Signing through the vault as coordinator (STATUS U2, spec/inplace.md §3) -------------------

const NONCE_INFO = utf8ToBytes('notjustme-nonces/1');
const nonceAad = ({ secret, digest, path }) => utf8ToBytes(JSON.stringify(['notjustme-nonces/1', secret, digest, path]));
const PLACEHOLDER = frost.Identifier.fromNumber(1);

/**
 * Round one for one leaf: fresh nonces, their commitments, and the nonces sealed to the holder's own
 * leaf key, so the holder can sign later from another visit. The commitments' identifier is set when
 * the session is fixed.
 * @param {{secret: string, digest: string, path: string, share?: bigint, publicKey: string}} input publicKey: the holder's leaf key, hex.
 *   share only hedges the nonces against a weak random source; without it, no key needs unlocking yet
 * @returns {{hiding: string, binding: string, sealed: string}} hex
 */
export function roundOne({ secret, digest, path, share, publicKey }) {
  const hedge = scalarBytes(share === undefined ? randomElement(L) : share % L);
  const { nonces, commitments } = frost.commit({ identifier: PLACEHOLDER, signingShare: hedge });
  const sealed = seal(hexToBytes(publicKey), concatBytes(nonces.hiding, nonces.binding), { info: NONCE_INFO, aad: nonceAad({ secret, digest, path }) });
  nonces.hiding.fill(0);
  nonces.binding.fill(0);
  return { hiding: bytesToHex(commitments.hiding), binding: bytesToHex(commitments.binding), sealed: bytesToHex(sealed) };
}

/** A session's commitment list from its JSON form. */
export const listFromJson = (list) => list.map((c) => ({ identifier: c.identifier, hiding: hexToBytes(c.hiding), binding: hexToBytes(c.binding) }));

/**
 * Fixes a session (the coordinator's step): the members in order, their commitment list, and the
 * public package. `commits` maps each offered path to its round-one commitments.
 * @param {{procedure: any, commits: Record<string, {hiding: string, binding: string}>}} input
 */
export function fixSession({ procedure, commits }) {
  const tree = effectiveTree(procedure);
  const members = session(tree, Object.keys(commits));
  const list = members.map((m) => ({ identifier: m.identifier, hiding: commits[m.path].hiding, binding: commits[m.path].binding }));
  return { members: members.map((m) => ({ path: m.path, identifier: m.identifier, factor: m.factor.toString(16) })), list };
}

/** The public package of a fixed session, from the key's commitments. */
export function sessionPackage(fixed, commitments) {
  const members = fixed.members.map((m) => ({ ...m, factor: BigInt(`0x${m.factor}`) }));
  return sessionPublic(members, hexToBytes(commitments.r[0]), verifyingSharesFrom(commitments, members.map((m) => m.path)));
}

/**
 * Round two for one leaf: open the sealed nonces and make the signature share.
 * @param {{secret: string, digest: string, fixed: any, commitments: Record<string, string[]>, path: string, share: bigint, sealed: string, secretKey: Uint8Array, message: Uint8Array}} input
 * @returns {string} hex
 */
export function roundTwo({ secret, digest, fixed, commitments, path, share, sealed, secretKey, message }) {
  const member = fixed.members.find((m) => m.path === path);
  if (!member) throw new Error(`${path} is not in the session`);
  const both = open(secretKey, hexToBytes(sealed), { info: NONCE_INFO, aad: nonceAad({ secret, digest, path }) });
  const nonces = { hiding: both.slice(0, 32), binding: both.slice(32) };
  const mine = sessionSecret({ identifier: member.identifier, factor: BigInt(`0x${member.factor}`) }, share);
  return bytesToHex(signShare(mine, sessionPackage(fixed, commitments), nonces, listFromJson(fixed.list), message));
}

/**
 * Both rounds at once, for a holder that is present when the session is fixed (the vault): its
 * commitments must be in the list before anyone signs, so it commits first, then signs.
 * @param {bigint} share
 */
export function presentCommit(share) {
  return frost.commit({ identifier: PLACEHOLDER, signingShare: scalarBytes(share % L) });
}
