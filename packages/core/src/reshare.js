/**
 * Re-sharing a secret's data key over a new procedure without anyone rebuilding it (spec/sharing.md
 * §5, STATUS L2), from the S2 spike (packages/core/src/vss.js).
 *
 * Each holder l of the old tree deals its own share sₗ over the new tree, with Feldman commitments
 * whose root must equal the old commitment to sₗ. Once a set Q of contributions satisfies the old
 * tree, with Lagrange weights wₗ, new leaf j's share is Σ wₗ·sₗⱼ, and the new commitments are
 * Σ wₗ·Cₗ. Linearity makes that a sharing of the same data key over the new tree, so the value's
 * ciphertext stays as it is and nobody sees the value. Contributions are unweighted, so a holder
 * can contribute as it approves, before anyone knows which set Q will be used.
 */
import { p256 } from '@noble/curves/nist.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { effectiveTree } from './procedure.js';
import { ORDER, coefficients, leaves } from './sharing.js';
import { partKey, wrapShare } from './keys.js';
import { commitmentAt, commitmentsFromJson, commitmentsToJson, dealVerifiable, verifyDealing } from './vss.js';
import { receiversOf } from './vault-crypto.js';

const { Point } = p256;
const mod = (a) => ((a % ORDER) + ORDER) % ORDER;
const mul = (point, k) => (mod(k) === 0n || point.equals(Point.ZERO) ? Point.ZERO : point.multiply(mod(k)));

/**
 * Whether a change can be re-shared: the time witness and anchors do not take part yet, so the old
 * and new procedures must have neither (a change that needs them is applied by recovering, L1).
 * @param {any} before
 * @param {any} after
 */
export const canReshare = (before, after) => ![before, after].some((p) => p.time || p.place?.strength === 'witnessed');

/**
 * One holder's contribution: its share at old leaf `from`, dealt over the new procedure.
 * @param {{secret: string, version: number, from: string, share: bigint, procedure: any, keys: any}} input
 *   version: the new version; procedure: the new procedure; keys: as for deal
 * @returns {{from: string, commitments: Record<string, string[]>, shares: {path: string, holder: string, key: string, key_id: string, wrapped: string}[]}}
 */
export function contribute({ secret, version, from, share, procedure, keys }) {
  const tree = effectiveTree(procedure);
  const dealt = dealVerifiable(tree, share);
  const shares = [];
  for (const leaf of leaves(tree)) {
    const receivers = receiversOf(leaf, keys);
    if (!receivers.length) throw new Error(`no registered key for ${leaf.key}`);
    for (const r of receivers) {
      const wrapped = wrapShare(hexToBytes(r.public_key), dealt.shares.get(leaf.path), { secret, version, path: leaf.path, key: partKey(leaf.key, from) });
      shares.push({ path: leaf.path, holder: leaf.holder, key: leaf.key, key_id: r.key_id, wrapped: bytesToHex(wrapped) });
    }
  }
  return { from, commitments: commitmentsToJson(dealt.commitments), shares };
}

/**
 * Checks a contribution's commitments: one consistent dealing over the new tree, of exactly the
 * share the old commitments say leaf `from` holds. The wrapped parts are checked by their holders.
 * @param {{oldCommitments: Record<string, string[]>, procedure: any, contribution: {from: string, commitments: any}}} input
 */
export function checkContribution({ oldCommitments, procedure, contribution }) {
  const old = commitmentsFromJson(oldCommitments);
  const mine = commitmentsFromJson(contribution?.commitments);
  if (!old || !mine || typeof contribution.from !== 'string') return false;
  let expected;
  try {
    expected = commitmentAt(old, contribution.from);
  } catch {
    return false;
  }
  return verifyDealing(effectiveTree(procedure), mine, expected);
}

/**
 * Combines checked contributions into the new version's shares and commitments, using a set of
 * them that satisfies the old procedure; null when they do not.
 * @param {{before: any, contributions: {from: string, commitments: Record<string, string[]>, shares: any[]}[]}} input
 * @returns {{quorum: string[], commitments: Record<string, string[]>, shares: {path: string, holder: string, key: string, key_id: string, parts: {from: string, weight: string, wrapped: string}[]}[]} | null}
 */
export function combine({ before, contributions }) {
  const weights = coefficients(effectiveTree(before), contributions.map((c) => c.from));
  if (!weights) return null;
  const used = contributions.filter((c) => weights.has(c.from));
  const commitments = new Map();
  const shares = new Map();
  for (const c of used) {
    const w = weights.get(c.from);
    for (const [path, points] of commitmentsFromJson(c.commitments)) {
      const scaled = points.map((pt) => mul(pt, w));
      const sum = commitments.get(path);
      commitments.set(path, sum ? sum.map((pt, i) => pt.add(scaled[i])) : scaled);
    }
    for (const s of c.shares) {
      const id = `${s.path} ${s.key_id}`;
      if (!shares.has(id)) shares.set(id, { path: s.path, holder: s.holder, key: s.key, key_id: s.key_id, parts: [] });
      shares.get(id).parts.push({ from: c.from, weight: w.toString(16), wrapped: s.wrapped });
    }
  }
  return { quorum: used.map((c) => c.from), commitments: commitmentsToJson(commitments), shares: [...shares.values()] };
}
