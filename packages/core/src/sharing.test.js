import { describe, expect, it } from 'vitest';
import { ORDER, coefficients, fromBytes, invert, lagrangeAtZero, leaves, randomElement, reconstruct, satisfiedBy, share, toBytes } from './sharing.js';
import { effectiveTree } from './procedure.js';

/** A small deterministic PRNG, so property tests are reproducible. */
function prng(seed) {
  let s = seed >>> 0 || 1;
  const next = () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s;
  };
  return { int: (n) => next() % n, element: (m) => (BigInt(next()) * 4294967296n + BigInt(next())) % m };
}

const leaf = (holder) => ({ type: 'leaf', holder, key: holder });
const node = (k, ...children) => ({ type: 'threshold', k, children });

/** A random tree of 2–9 leaves with distinct holders. */
function randomTree(rand) {
  let counter = 0;
  const build = (depth) => {
    if (depth >= 3 || (depth > 0 && rand.int(3) === 0)) return leaf(`h${counter++}`);
    const n = 1 + rand.int(3);
    const children = Array.from({ length: n }, () => build(depth + 1));
    return node(1 + rand.int(n), ...children);
  };
  let tree;
  do {
    counter = 0;
    tree = build(0);
  } while (leaves(tree).length < 2 || leaves(tree).length > 9);
  return tree;
}

function* subsets(items) {
  for (let mask = 0; mask < 1 << items.length; mask++) yield items.filter((_, i) => mask & (1 << i));
}

/** The reference: does a set of leaf paths satisfy the tree, by direct recursion? */
function satisfies(tree, paths, path = 'r') {
  if (tree.type === 'leaf') return paths.has(path);
  return tree.children.filter((child, i) => satisfies(child, paths, `${path}.${i}`)).length >= tree.k;
}

describe('field arithmetic', () => {
  it('inverts and interpolates', () => {
    expect((invert(3n, 11n) * 3n) % 11n).toBe(1n);
    expect(() => invert(0n, 11n)).toThrow();
    // f(x) = 5 + 2x over GF(11): f(1) = 7, f(2) = 9; λ = [2, -1].
    const [l1, l2] = lagrangeAtZero([1n, 2n], 11n);
    expect((l1 * 7n + l2 * 9n) % 11n).toBe(5n);
  });

  it('draws uniform elements below the modulus', () => {
    for (let i = 0; i < 50; i++) expect(randomElement(7n)).toBeLessThan(7n);
    expect(randomElement()).toBeLessThan(ORDER);
  });

  it('encodes values as 32 bytes', () => {
    expect(fromBytes(toBytes(ORDER - 1n))).toBe(ORDER - 1n);
    expect(() => toBytes(1n << 256n)).toThrow(RangeError);
  });
});

describe('share and reconstruct (property tests)', () => {
  it('rebuilds the secret from exactly the sets that satisfy the tree, over 200 random trees', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const rand = prng(seed);
      const tree = randomTree(rand);
      const secret = rand.element(ORDER);
      const shares = share(tree, secret, { rng: rand.element });
      const paths = leaves(tree).map((l) => l.path);
      expect(new Set(shares.keys())).toEqual(new Set(paths));
      for (const subset of subsets(paths)) {
        const available = new Map(subset.map((p) => [p, shares.get(p)]));
        const expected = satisfies(tree, new Set(subset));
        const result = reconstruct(tree, available);
        if (expected) expect(result, `seed ${seed} subset ${subset}`).toBe(secret);
        else expect(result, `seed ${seed} subset ${subset}`).toBeNull();
      }
    }
  });

  it('works with fresh platform randomness too', () => {
    const tree = node(2, leaf('a'), node(1, leaf('b'), leaf('c')), leaf('d'));
    const secret = randomElement();
    const shares = share(tree, secret);
    expect(reconstruct(tree, new Map([['r.0', shares.get('r.0')], ['r.1.1', shares.get('r.1.1')]]))).toBe(secret);
    expect(reconstruct(tree, new Map([['r.1.0', shares.get('r.1.0')], ['r.1.1', shares.get('r.1.1')]]))).toBeNull();
  });

  it('refuses secrets outside the field', () => {
    expect(() => share(leaf('a'), ORDER)).toThrow(RangeError);
    expect(() => share(leaf('a'), 5)).toThrow(RangeError);
  });
});

describe('perfect secrecy, by exhaustive enumeration over GF(11)', () => {
  // For every set of leaves that does NOT satisfy the tree, the joint distribution of its shares,
  // over all randomness, is the same whatever the secret: those shares say nothing about it.
  const M = 11n;
  const trees = [
    node(2, leaf('a'), leaf('b'), leaf('c')),
    node(2, leaf('a'), node(2, leaf('b'), leaf('c'))),
    node(1, node(2, leaf('a'), leaf('b')), node(2, leaf('c'), leaf('d'))),
    node(3, leaf('v'), leaf('t'), node(2, leaf('a'), leaf('b'), leaf('c'))),
  ];

  for (const [index, tree] of trees.entries()) {
    it(`tree ${index}`, () => {
      // Count how many random values one share() call draws, then enumerate them all.
      let draws = 0;
      share(tree, 0n, { m: M, rng: () => (draws++, 0n) });
      const paths = leaves(tree).map((l) => l.path);
      const unqualified = [...subsets(paths)].filter((s) => s.length && !satisfies(tree, new Set(s)));
      expect(unqualified.length).toBeGreaterThan(0);
      const histogram = (secret) => {
        const counts = unqualified.map(() => new Map());
        for (let r = 0; r < 11 ** draws; r++) {
          let rest = r;
          const shares = share(tree, secret, { m: M, rng: () => { const v = BigInt(rest % 11); rest = Math.floor(rest / 11); return v; } });
          unqualified.forEach((subset, i) => {
            const key = subset.map((p) => shares.get(p)).join(',');
            counts[i].set(key, (counts[i].get(key) || 0) + 1);
          });
        }
        return counts;
      };
      const zero = histogram(0n);
      for (const secret of [1n, 7n]) expect(histogram(secret)).toEqual(zero);
    });
  }
});

describe('coefficients and holders', () => {
  it('give weights whose weighted sum is the secret, so work can be combined in the exponent', () => {
    const tree = node(2, leaf('a'), leaf('b'), node(2, leaf('c'), leaf('d')));
    const shares = share(tree, 12345n);
    const weights = coefficients(tree, ['r.0', 'r.2.0', 'r.2.1']);
    expect([...weights.keys()]).toEqual(['r.0', 'r.2.0', 'r.2.1']);
    let sum = 0n;
    for (const [path, w] of weights) sum = (sum + w * shares.get(path)) % ORDER;
    expect(sum).toBe(12345n);
  });

  it("decides satisfaction by holder for the owner's example", () => {
    const tree = effectiveTree({ format: 'notjustme-procedure/1', id: 'x', require: { all: [{ person: 'me' }, { person: 'wife' }, { person: 'brother' }] }, time: { witness: 'clock', tz: 'America/Chicago', not_after: '2030-01-01T00:00:00Z' } });
    const everyone = ['vault', 'time:clock', 'person:me', 'person:wife', 'person:brother'];
    expect(satisfiedBy(tree, everyone)).toBe(true);
    for (const missing of everyone) expect(satisfiedBy(tree, everyone.filter((h) => h !== missing)), missing).toBe(false);
  });
});
