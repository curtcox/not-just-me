/**
 * Linear secret sharing over a procedure's effective tree (spec/sharing.md): nested Shamir, where
 * every node is "k of n" (all = n of n, any = 1 of n). Shares are field elements. Because the scheme
 * is linear, the secret is a weighted sum of leaf shares, and the weights (`coefficients`) also let
 * holders combine work "in the exponent" for threshold decryption without assembling the key.
 */
import { p256 } from '@noble/curves/nist.js';

/** The default field: the P-256 group order, so shares can also be P-256 scalars. */
export const ORDER = p256.Point.Fn.ORDER;

/** @typedef {import('./procedure.js').Node} Node */
/** @typedef {{path: string, holder: string, key: string}} Leaf */
/** @typedef {(mod: bigint) => bigint} Rng returns a uniform element of [0, mod) */

const mod = (a, m) => ((a % m) + m) % m;

/**
 * Modular inverse by the extended Euclidean algorithm. `m` must be prime.
 * @param {bigint} a
 * @param {bigint} m
 */
export function invert(a, m) {
  let [r0, r1] = [mod(a, m), m];
  let [s0, s1] = [1n, 0n];
  while (r1 !== 0n) {
    const q = r0 / r1;
    [r0, r1] = [r1, r0 - q * r1];
    [s0, s1] = [s1, s0 - q * s1];
  }
  if (r0 !== 1n) throw new Error('not invertible');
  return mod(s0, m);
}

/**
 * A uniform field element from the platform's CSPRNG: 64 random bytes reduced modulo `m`, so the
 * bias is below 2^-256 for the 256-bit default field.
 * @type {Rng}
 */
export function randomElement(m = ORDER) {
  const bytes = crypto.getRandomValues(new Uint8Array(64));
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  return n % m;
}

/**
 * Every leaf with its path. The root is "r"; child i of a node at path p is "p.i".
 * @param {Node} node
 * @param {string} [path]
 * @returns {Leaf[]}
 */
export function leaves(node, path = 'r') {
  if (node.type === 'leaf') return [{ path, holder: node.holder, key: node.key }];
  return node.children.flatMap((child, i) => leaves(child, `${path}.${i}`));
}

/**
 * Splits `secret` over the tree.
 * @param {Node} tree
 * @param {bigint} secret in [0, m)
 * @param {{rng?: Rng, m?: bigint}} [options]
 * @returns {Map<string, bigint>} leaf path -> share
 */
export function share(tree, secret, { rng = randomElement, m = ORDER } = {}) {
  if (typeof secret !== 'bigint' || secret < 0n || secret >= m) throw new RangeError('secret must be a field element');
  const out = new Map();
  const visit = (node, value, path) => {
    if (node.type === 'leaf') return out.set(path, value);
    // f(x) = value + a1 x + … + a(k-1) x^(k-1); child i gets f(i + 1).
    const coefficients = [value];
    for (let j = 1; j < node.k; j++) coefficients.push(rng(m));
    node.children.forEach((child, i) => {
      const x = BigInt(i + 1);
      let y = 0n;
      for (let j = coefficients.length - 1; j >= 0; j--) y = mod(y * x + coefficients[j], m);
      visit(child, y, `${path}.${i}`);
    });
  };
  visit(tree, secret, 'r');
  return out;
}

/**
 * Lagrange coefficients at 0 for the points xs.
 * @param {bigint[]} xs
 * @param {bigint} m
 */
export function lagrangeAtZero(xs, m = ORDER) {
  return xs.map((xi, i) => {
    let num = 1n;
    let den = 1n;
    xs.forEach((xj, j) => {
      if (i === j) return;
      num = mod(num * xj, m);
      den = mod(den * (xj - xi), m);
    });
    return mod(num * invert(den, m), m);
  });
}

/**
 * The weights that rebuild the secret from the available leaves: secret = Σ weight · share. Picks
 * the first k satisfiable children at each node, so the result is deterministic. Null when the
 * available leaves do not satisfy the tree.
 * @param {Node} tree
 * @param {Iterable<string>} available leaf paths whose shares are available
 * @param {bigint} [m]
 * @returns {Map<string, bigint> | null}
 */
export function coefficients(tree, available, m = ORDER) {
  const have = new Set(available);
  const visit = (node, path) => {
    if (node.type === 'leaf') return have.has(path) ? new Map([[path, 1n]]) : null;
    const chosen = [];
    for (let i = 0; i < node.children.length && chosen.length < node.k; i++) {
      const sub = visit(node.children[i], `${path}.${i}`);
      if (sub) chosen.push({ x: BigInt(i + 1), sub });
    }
    if (chosen.length < node.k) return null;
    const lambdas = lagrangeAtZero(chosen.map((c) => c.x), m);
    const result = new Map();
    chosen.forEach((c, i) => {
      for (const [leaf, weight] of c.sub) result.set(leaf, mod(weight * lambdas[i], m));
    });
    return result;
  };
  return visit(tree, 'r');
}

/**
 * Rebuilds the secret from shares, or null when they do not satisfy the tree.
 * @param {Node} tree
 * @param {Map<string, bigint>} shares leaf path -> share (any subset)
 * @param {bigint} [m]
 */
export function reconstruct(tree, shares, m = ORDER) {
  const weights = coefficients(tree, shares.keys(), m);
  if (!weights) return null;
  let secret = 0n;
  for (const [path, weight] of weights) secret = mod(secret + weight * shares.get(path), m);
  return secret;
}

/**
 * Whether a set of holders (people, witnesses, the vault) satisfies the tree, counting each holder
 * at every leaf it holds.
 * @param {Node} tree
 * @param {Iterable<string>} holders
 */
export function satisfiedBy(tree, holders) {
  const set = new Set(holders);
  const paths = leaves(tree).filter((leaf) => set.has(leaf.holder)).map((leaf) => leaf.path);
  return coefficients(tree, paths) !== null;
}

/**
 * Encodes a share or secret as 32 big-endian bytes.
 * @param {bigint} n
 */
export function toBytes(n) {
  const out = new Uint8Array(32);
  let v = n;
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  if (v !== 0n) throw new RangeError('value does not fit in 32 bytes');
  return out;
}

/**
 * Decodes 32 big-endian bytes.
 * @param {Uint8Array} bytes
 */
export function fromBytes(bytes) {
  if (bytes.length !== 32) throw new RangeError('expected 32 bytes');
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  return n;
}
