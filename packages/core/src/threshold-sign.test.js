import { describe, expect, it } from 'vitest';
import { ed25519 } from '@noble/curves/ed25519.js';
import { ED25519_ORDER, aggregate, commit, publicKeyOf, session, sessionPublic, sessionSecret, signShare, verifyShare, verifyingShare } from './threshold-sign.js';
import { leaves, randomElement, share } from './sharing.js';
import { effectiveTree } from './procedure.js';

const people = (...ids) => ids.map((person) => ({ person }));
const tree = (require, extra = {}) => effectiveTree({ format: 'notjustme-procedure/1', id: 'x', require, ...extra });
const msg = new TextEncoder().encode('Transfer the deed, request req_42');

/** Runs both FROST rounds for the given signers; returns the signature and the session's pieces. */
function sign(t, shares, set, publicKey, { corrupt } = {}) {
  const members = session(t, set);
  const verifying = Object.fromEntries([...shares].map(([path, s]) => [path, verifyingShare(s)]));
  const pub = sessionPublic(members, publicKey, verifying);
  const secrets = members.map((m) => sessionSecret(m, corrupt === m.path ? (shares.get(m.path) + 1n) % ED25519_ORDER : shares.get(m.path)));
  const rounds = secrets.map((s) => commit(s));
  const list = rounds.map((r) => r.commitments);
  const sigShares = Object.fromEntries(secrets.map((s, i) => [s.identifier, signShare(s, pub, rounds[i].nonces, list, msg)]));
  const valid = members.map((m) => verifyShare(pub, list, msg, m.identifier, sigShares[m.identifier]));
  let signature = null;
  let error = null;
  try {
    signature = aggregate(pub, list, msg, sigShares);
  } catch (e) {
    error = e;
  }
  return { signature, error, valid, members };
}

describe('threshold Ed25519 signing over a procedure (spike S3)', () => {
  it("signs under the owner's example with a standard Ed25519 signature", () => {
    const t = tree({ all: people('me', 'wife', 'brother') }, { time: { witness: 'clock', tz: 'America/Chicago', not_after: '2030-01-01T00:00:00Z' } });
    const secret = randomElement(ED25519_ORDER);
    const publicKey = publicKeyOf(secret);
    const shares = share(t, secret, { m: ED25519_ORDER });
    const { signature, valid } = sign(t, shares, leaves(t).map((l) => l.path), publicKey);
    expect(valid.every(Boolean)).toBe(true);
    expect(ed25519.verify(signature, msg, publicKey)).toBe(true);
  });

  it('signs with every qualified set of a nested structure, and only those', () => {
    const t = tree({ any: [{ threshold: 2, of: people('a', 'b', 'c') }, { all: people('d', 'e') }] });
    const secret = randomElement(ED25519_ORDER);
    const publicKey = publicKeyOf(secret);
    const shares = share(t, secret, { m: ED25519_ORDER });
    const paths = leaves(t).map((l) => l.path);
    let signed = 0;
    for (let mask = 1; mask < 1 << paths.length; mask++) {
      const set = paths.filter((_, i) => mask & (1 << i));
      let members;
      try {
        members = session(t, set);
      } catch {
        continue;
      }
      expect(members.length).toBeGreaterThan(0);
      expect(ed25519.verify(sign(t, shares, set, publicKey).signature, msg, publicKey)).toBe(true);
      signed++;
    }
    expect(signed).toBeGreaterThan(5);
    // Without the vault's share, or with only one of a, b, c, there is no session.
    expect(() => session(t, paths.filter((p) => p !== 'r.0'))).toThrow();
    expect(() => session(t, ['r.0', 'r.1.0.0'])).toThrow();
  }, 30000); // Many qualified sets: slow on shared CI runners.

  it('catches a signer with a wrong share, and refuses to aggregate', () => {
    const t = tree({ threshold: 2, of: people('a', 'b', 'c') });
    const secret = randomElement(ED25519_ORDER);
    const publicKey = publicKeyOf(secret);
    const shares = share(t, secret, { m: ED25519_ORDER });
    const set = ['r.0', 'r.1.0', 'r.1.2'];
    const { signature, error, valid, members } = sign(t, shares, set, publicKey, { corrupt: 'r.1.2' });
    expect(valid).toEqual(members.map((m) => m.path !== 'r.1.2'));
    expect(signature).toBeNull();
    expect(error.message).toMatch(/aggregation failed/);
  });
});

describe('signing keys dealt verifiably (STATUS U2, U3)', () => {
  it('signs with shares of an imported Ed25519 key, checking signers against the commitments', async () => {
    const { commitmentsToJson, dealVerifiable, GROUPS } = await import('./vss.js');
    const { importSeed, verifyingSharesFrom } = await import('./threshold-sign.js');
    const seed = ed25519.utils.randomSecretKey();
    const { scalar, publicKey } = importSeed(seed);
    const t = tree({ threshold: 2, of: people('a', 'b', 'c') });
    const { shares, commitments } = dealVerifiable(t, scalar, { group: GROUPS.ed25519 });
    const json = commitmentsToJson(commitments);
    expect(json.r[0]).toBe(Buffer.from(publicKey).toString('hex'));
    const set = leaves(t).filter((l) => l.holder !== 'person:a').map((l) => l.path);
    const members = session(t, set);
    const pub = sessionPublic(members, publicKey, verifyingSharesFrom(json, set));
    const secrets = members.map((m) => sessionSecret(m, shares.get(m.path)));
    const rounds = secrets.map((s) => commit(s));
    const list = rounds.map((r) => r.commitments);
    const sigShares = Object.fromEntries(secrets.map((s, i) => [s.identifier, signShare(s, pub, rounds[i].nonces, list, msg)]));
    expect(ed25519.verify(aggregate(pub, list, msg, sigShares), msg, ed25519.getPublicKey(seed))).toBe(true);
  });
});
