/**
 * Verifiable nested secret sharing and re-sharing without reconstruction (spike S2,
 * done/spike-s2-resharing.md).
 *
 * Feldman commitments, generalized to the nested tree: for every inner node the dealer publishes
 * Aₘ = aₘ·G for its polynomial's coefficients. A child's value commitment is Σ Aₘ·xᵐ, and that must
 * equal the child's own A₀ (or, at a leaf, share·G). Anyone can check that a dealing is consistent,
 * and each holder can check its own share, without learning anything but discrete-log commitments.
 *
 * Re-sharing: a set Q that satisfies the old tree computes s = Σ wₗ·shareₗ. Each l ∈ Q deals
 * vₗ = wₗ·shareₗ verifiably over the NEW tree. New leaf j's share is the sum of what it receives.
 * Linearity makes the sums a sharing of s over the new tree, and nobody ever holds s.
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { p256 } from '@noble/curves/nist.js';
import { coefficients, randomElement } from './sharing.js';

/**
 * The groups a secret's key can live in: P-256 for values and decryption keys, Ed25519 for signing
 * keys (done/spike-s3-threshold-signing.md). A secret's group is fixed when it is created.
 */
export const GROUPS = {
  p256: { name: 'p256', Point: p256.Point, ORDER: p256.Point.Fn.ORDER },
  ed25519: { name: 'ed25519', Point: ed25519.Point, ORDER: ed25519.Point.Fn.ORDER },
};
const P256 = GROUPS.p256;

/** The group a point belongs to. */
const groupOf = (point) => (point instanceof ed25519.Point ? GROUPS.ed25519 : P256);
const mod = (a, n = P256.ORDER) => ((a % n) + n) % n;

/** k·B in the group, allowing k = 0. */
export const mulBase = (k, group = P256) => (mod(k, group.ORDER) === 0n ? group.Point.ZERO : group.Point.BASE.multiply(mod(k, group.ORDER)));
/** k·G on P-256, allowing k = 0. */
export const mulG = (k) => mulBase(k, P256);
/** k·P, allowing k = 0 and P = 0. */
const mul = (point, k) => {
  const { ORDER } = groupOf(point);
  return mod(k, ORDER) === 0n || point.equals(groupOf(point).Point.ZERO) ? groupOf(point).Point.ZERO : point.multiply(mod(k, ORDER));
};

/** @typedef {import('./procedure.js').Node} Node */
/** @typedef {Map<string, any[]>} Commitments inner-node path -> [A₀ … Aₖ₋₁] */

/**
 * Deals `secret` over the tree and returns the shares and the commitments.
 * @param {Node} tree
 * @param {bigint} secret
 * @param {{rng?: (m: bigint) => bigint, group?: typeof GROUPS.p256}} [options]
 * @returns {{shares: Map<string, bigint>, commitments: Commitments}}
 */
export function dealVerifiable(tree, secret, { rng = randomElement, group = P256 } = {}) {
  const ORDER = group.ORDER;
  const shares = new Map();
  const commitments = new Map();
  const visit = (node, value, path) => {
    if (node.type === 'leaf') return shares.set(path, value);
    const coeffs = [value];
    for (let j = 1; j < node.k; j++) coeffs.push(rng(ORDER));
    commitments.set(path, coeffs.map((c) => mulBase(c, group)));
    node.children.forEach((child, i) => {
      const x = BigInt(i + 1);
      let y = 0n;
      for (let j = coeffs.length - 1; j >= 0; j--) y = mod(y * x + coeffs[j], ORDER);
      visit(child, y, `${path}.${i}`);
    });
  };
  visit(tree, mod(secret, ORDER), 'r');
  return { shares, commitments };
}

/** Σ Aₘ·xᵐ: the commitment to child x of a node. */
function evaluateCommitment(points, x) {
  let acc = groupOf(points[0]).Point.ZERO;
  for (let j = points.length - 1; j >= 0; j--) acc = mul(acc, x).add(points[j]);
  return acc;
}

/**
 * The value commitment (value·G) of any node or leaf, from the commitments.
 * @param {Commitments} commitments
 * @param {string} path
 */
export function commitmentAt(commitments, path) {
  if (commitments.has(path)) return commitments.get(path)[0];
  const parent = path.slice(0, path.lastIndexOf('.'));
  const index = BigInt(Number(path.slice(path.lastIndexOf('.') + 1)) + 1);
  return evaluateCommitment(commitments.get(parent), index);
}

/**
 * Checks that commitments describe one consistent dealing over the tree, optionally of a known
 * root commitment (secret·G).
 * @param {Node} tree
 * @param {Commitments} commitments
 * @param {any} [root] a point of the same group
 */
export function verifyDealing(tree, commitments, root) {
  const visit = (node, path) => {
    if (node.type === 'leaf') return true;
    const points = commitments.get(path);
    if (!points || points.length !== node.k) return false;
    return node.children.every((child, i) => {
      const childPath = `${path}.${i}`;
      if (child.type === 'leaf') return true;
      const childPoints = commitments.get(childPath);
      return childPoints && evaluateCommitment(points, BigInt(i + 1)).equals(childPoints[0]) && visit(child, childPath);
    });
  };
  if (!visit(tree, 'r')) return false;
  return !root || commitments.get('r')[0].equals(root);
}

/**
 * Checks one holder's share against the commitments.
 * @param {Commitments} commitments
 * @param {string} path
 * @param {bigint} share
 */
export function verifyShare(commitments, path, share) {
  const c = commitmentAt(commitments, path);
  return c.equals(mulBase(share, groupOf(c)));
}

/**
 * One re-sharing contribution: holder `path` of the old tree, part of the qualified set `quorum`,
 * deals its weighted share over the new tree.
 * @param {{oldTree: Node, quorum: string[], path: string, share: bigint, newTree: Node, rng?: (m: bigint) => bigint, group?: typeof GROUPS.p256}} input
 * @returns {{from: string, shares: Map<string, bigint>, commitments: Commitments}}
 */
export function reshareContribution({ oldTree, quorum, path, share, newTree, rng, group = P256 }) {
  const weights = coefficients(oldTree, quorum, group.ORDER);
  if (!weights || !weights.has(path)) throw new Error('the quorum does not satisfy the old tree with this holder in it');
  const dealt = dealVerifiable(newTree, mod(weights.get(path) * share, group.ORDER), { rng, group });
  return { from: path, ...dealt };
}

/**
 * Checks a contribution against the old commitments: its root must commit to wₗ·shareₗ, which
 * anyone can compute from the old dealing as wₗ·Cₗ, and its dealing must be consistent.
 * @param {{oldTree: Node, oldCommitments: Commitments, quorum: string[], newTree: Node}} context
 * @param {{from: string, commitments: Commitments}} contribution
 */
export function verifyContribution({ oldTree, oldCommitments, quorum, newTree }, contribution) {
  const weights = coefficients(oldTree, quorum, groupOf(oldCommitments.get('r')[0]).ORDER);
  if (!weights?.has(contribution.from)) return false;
  const expected = mul(commitmentAt(oldCommitments, contribution.from), weights.get(contribution.from));
  return verifyDealing(newTree, contribution.commitments, expected);
}

/**
 * Combines verified contributions: each new leaf's share is the sum of its sub-shares, and the new
 * commitments are the point-wise sums (Feldman commitments add).
 * @param {{shares: Map<string, bigint>, commitments: Commitments}[]} contributions one per quorum member
 * @returns {{shares: Map<string, bigint>, commitments: Commitments}}
 */
export function combineContributions(contributions) {
  const shares = new Map();
  const commitments = new Map();
  const { ORDER } = groupOf(contributions[0].commitments.get('r')[0]);
  for (const c of contributions) {
    for (const [path, value] of c.shares) shares.set(path, mod((shares.get(path) || 0n) + value, ORDER));
    for (const [path, points] of c.commitments) {
      const current = commitments.get(path);
      commitments.set(path, current ? current.map((p, i) => p.add(points[i])) : points);
    }
  }
  return { shares, commitments };
}

/**
 * Commitments as JSON: inner-node path -> compressed points in hex.
 * @param {Commitments} commitments
 * @returns {Record<string, string[]>}
 */
export function commitmentsToJson(commitments) {
  return Object.fromEntries([...commitments].map(([path, points]) => [path, points.map((pt) => (pt.equals(groupOf(pt).Point.ZERO) ? '00' : pt.toHex(true)))]));
}

/**
 * Commitments from JSON; null if any point is not on the curve.
 * @param {any} json
 * @param {typeof GROUPS.p256} [group]
 * @returns {Commitments | null}
 */
export function commitmentsFromJson(json, group = P256) {
  const { Point } = group;
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
  try {
    return new Map(Object.entries(json).map(([path, points]) => {
      if (!/^r(\.\d{1,3}){0,16}$/.test(path) || !Array.isArray(points) || points.length > 64) throw new Error('bad');
      return [path, points.map((hex) => {
        if (hex === '00') return Point.ZERO;
        const point = Point.fromHex(hex);
        // An Ed25519 point outside the prime-order subgroup could hide a share's value.
        if (group !== P256 && !point.isTorsionFree()) throw new Error('bad');
        return point;
      })];
    }));
  } catch {
    return null;
  }
}
