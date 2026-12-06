import { describe, expect, it } from 'vitest';
import { combineContributions, dealVerifiable, mulG, reshareContribution, verifyContribution, verifyDealing, verifyShare } from './vss.js';
import { ORDER, coefficients, leaves, randomElement, reconstruct } from './sharing.js';
import { effectiveTree } from './procedure.js';

const people = (...ids) => ids.map((person) => ({ person }));
const tree = (require) => effectiveTree({ format: 'notjustme-procedure/1', id: 'x', require });
const subset = (shares, paths) => new Map(paths.map((p) => [p, shares.get(p)]));

describe('verifiable dealing', () => {
  const t = tree({ threshold: 2, of: [{ person: 'a' }, { all: people('b', 'c') }, { person: 'd' }] });

  it('produces shares that reconstruct and commitments that check out', () => {
    const secret = randomElement();
    const { shares, commitments } = dealVerifiable(t, secret);
    expect(reconstruct(t, shares)).toBe(secret);
    expect(verifyDealing(t, commitments, mulG(secret))).toBe(true);
    for (const [path, share] of shares) expect(verifyShare(commitments, path, share)).toBe(true);
  });

  it('detects a wrong share, a tampered commitment, and the wrong root', () => {
    const { shares, commitments } = dealVerifiable(t, 42n);
    const [path, share] = [...shares][2];
    expect(verifyShare(commitments, path, share + 1n)).toBe(false);
    const tampered = new Map(commitments);
    const inner = [...tampered.keys()].find((p) => p !== 'r');
    tampered.set(inner, tampered.get(inner).map((point, i) => (i === 0 ? point.add(mulG(1n)) : point)));
    expect(verifyDealing(t, tampered)).toBe(false);
    expect(verifyDealing(t, commitments, mulG(43n))).toBe(false);
  });
});

describe('re-sharing without reconstruction (spike S2)', () => {
  const oldTree = tree({ all: people('me', 'wife', 'brother') });
  // Remove brother, add a 2-of-3 with sister: a structural change.
  const newTree = tree({ any: [{ all: people('me', 'wife') }, { threshold: 2, of: people('me', 'wife', 'sister') }] });

  function reshare(secret, quorum, tamper) {
    const old = dealVerifiable(oldTree, secret);
    const contributions = quorum.map((path) => {
      const c = reshareContribution({ oldTree, quorum, path, share: old.shares.get(path), newTree });
      return tamper && path === quorum[0] ? tamper(c) : c;
    });
    const context = { oldTree, oldCommitments: old.commitments, quorum, newTree };
    return { old, contributions, context, combined: combineContributions(contributions) };
  }

  it('moves the same secret to the new structure, verifiably, with nobody holding it', () => {
    const secret = randomElement();
    const quorum = leaves(oldTree).map((l) => l.path);
    const { old, contributions, context, combined } = reshare(secret, quorum);
    for (const c of contributions) {
      expect(verifyContribution(context, c)).toBe(true);
      // No contribution's dealt value is the secret itself.
      expect(c.commitments.get('r')[0].equals(mulG(secret))).toBe(false);
    }
    // New commitments commit to the same secret, and every new share verifies.
    expect(verifyDealing(newTree, combined.commitments, old.commitments.get('r')[0])).toBe(true);
    for (const [path, share] of combined.shares) expect(verifyShare(combined.commitments, path, share)).toBe(true);
    // Every qualified set of the new tree recovers the secret; unqualified ones do not.
    const paths = leaves(newTree).map((l) => l.path);
    for (let mask = 0; mask < 1 << paths.length; mask++) {
      const chosen = paths.filter((_, i) => mask & (1 << i));
      const result = reconstruct(newTree, subset(combined.shares, chosen));
      if (coefficients(newTree, chosen)) expect(result).toBe(secret);
      else expect(result).toBeNull();
    }
  });

  it('catches a dealer who shifts the secret or deals inconsistently', () => {
    const quorum = leaves(oldTree).map((l) => l.path);
    const shifted = reshare(randomElement(), quorum, (c) => {
      const bad = reshareContribution({ oldTree, quorum, path: c.from, share: 0n, newTree });
      return { ...bad, from: c.from };
    });
    expect(verifyContribution(shifted.context, shifted.contributions[0])).toBe(false);
    expect(shifted.contributions.slice(1).every((c) => verifyContribution(shifted.context, c))).toBe(true);
    // A sub-share that does not match its dealer's commitments is caught by the recipient.
    const c = shifted.contributions[1];
    const [path, value] = [...c.shares][0];
    expect(verifyShare(c.commitments, path, (value + 1n) % ORDER)).toBe(false);
  });

  it('refuses a quorum that does not satisfy the old tree', () => {
    const old = dealVerifiable(oldTree, 5n);
    const quorum = leaves(oldTree).map((l) => l.path).slice(0, 3);
    expect(() => reshareContribution({ oldTree, quorum, path: quorum[0], share: old.shares.get(quorum[0]), newTree })).toThrow();
  });
});
