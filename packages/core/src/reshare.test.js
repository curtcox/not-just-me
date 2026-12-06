import { describe, expect, it } from 'vitest';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { generateKeyPair } from './hpke.js';
import { deal, recover, rewrapForRequest } from './vault-crypto.js';
import { openShare } from './keys.js';
import { canReshare, checkContribution, combine, contribute } from './reshare.js';

const key = (key_id) => {
  const pair = generateKeyPair();
  return { key_id, public_key: bytesToHex(pair.publicKey), secretKey: pair.secretKey };
};
const proc = (require) => ({ format: 'notjustme-procedure/1', id: 'main', require });
const people = (...ids) => ids.map((person) => ({ person }));
const SECRET = 'sec_1';

function world() {
  const k = { vault: key('vault'), me: key('me1'), wife: key('wife1'), brother: key('bro1') };
  const keys = { vault: k.vault, people: { me: [k.me], wife: [k.wife], brother: [k.brother] } };
  const secretOf = (keyId) => Object.values(k).find((x) => x.key_id === keyId).secretKey;
  return { k, keys, secretOf };
}

/** Every old holder in `who` contributes its share at version 1 over `after`, as version 2. */
function contributions(dealt, w, who, after) {
  return dealt.shares.filter((s) => who.includes(s.key_id)).map((s) => contribute({ secret: SECRET, version: 2, from: s.path, share: openShare(w.secretOf(s.key_id), s, { secret: SECRET, version: 1 }), procedure: after, keys: w.keys }));
}

/** A request for version 2: the given holders release, and the value is recovered. */
function reveal(combined, w, holders, procedure, dealt) {
  const eph = generateKeyPair();
  const releases = combined.shares.filter((s) => holders.includes(s.key_id)).map((s) => ({ path: s.path, wrapped: rewrapForRequest({ secret: SECRET, version: 2, share: s, secretKey: w.secretOf(s.key_id), ephemeralKey: bytesToHex(eph.publicKey), digest: 'd', commitments: combined.commitments }) }));
  const out = recover({ secret: SECRET, version: 2, value_version: 1, procedure, digest: 'd', releases, ephemeralSecretKey: eph.secretKey, ciphertext: dealt.ciphertext, commitments: combined.commitments, fingerprint: dealt.fingerprint });
  return new TextDecoder().decode(out.value);
}

describe('re-sharing without reconstruction', () => {
  it('moves the same data key to a new procedure, so the old ciphertext opens under it', () => {
    const w = world();
    const before = proc({ threshold: 2, of: people('me', 'wife', 'brother') });
    const after = proc({ all: people('me', 'wife') });
    const dealt = deal({ secret: SECRET, version: 1, procedure: before, value: utf8ToBytes('4921'), keys: w.keys });
    const parts = contributions(dealt, w, ['vault', 'me1', 'wife1'], after);
    expect(parts.every((c) => checkContribution({ oldCommitments: dealt.commitments, procedure: after, contribution: c }))).toBe(true);
    const combined = combine({ before, contributions: parts });
    expect(combined.quorum).toHaveLength(3);
    expect(combined.shares.map((s) => s.holder).sort()).toEqual(['person:me', 'person:wife', 'vault']);
    expect(reveal(combined, w, ['vault', 'me1', 'wife1'], after, dealt)).toBe('4921');
    // Brother is gone from the new procedure: nothing in version 2 is wrapped to him.
    expect(combined.shares.some((s) => s.key_id === 'bro1')).toBe(false);
  });

  it('needs contributions that satisfy the old procedure, and refuses a forged one', () => {
    const w = world();
    const before = proc({ threshold: 2, of: people('me', 'wife', 'brother') });
    const after = proc({ any: people('me', 'wife') });
    const dealt = deal({ secret: SECRET, version: 1, procedure: before, value: utf8ToBytes('x'), keys: w.keys });
    expect(combine({ before, contributions: contributions(dealt, w, ['vault', 'me1'], after) })).toBe(null);
    const [forged] = contributions(dealt, w, ['me1'], after);
    const real = dealt.shares.find((s) => s.key_id === 'wife1');
    // Me's share dealt as if it were Wife's: its root does not match the commitment to her share.
    expect(checkContribution({ oldCommitments: dealt.commitments, procedure: after, contribution: { ...forged, from: real.path } })).toBe(false);
  });

  it('is offered only without a time witness or an anchor', () => {
    const plain = proc({ person: 'me' });
    expect(canReshare(plain, plain)).toBe(true);
    expect(canReshare(plain, { ...plain, time: { witness: 'clock' } })).toBe(false);
    expect(canReshare({ ...plain, place: { strength: 'witnessed', anchor: 'a', who: 'requester' } }, plain)).toBe(false);
  });
});

describe('distributed key generation (STATUS U3)', () => {
  it('sums parts from every contributor into a key nobody held, shared over the procedure', async () => {
    const { generatePart, checkGenerated, combineGenerated } = await import('./reshare.js');
    const { generateKeyPair } = await import('./hpke.js');
    const { openShare } = await import('./keys.js');
    const { effectiveTree: tree } = await import('./procedure.js');
    const { reconstruct } = await import('./sharing.js');
    const { commitmentsFromJson, verifyDealing, GROUPS, mulBase } = await import('./vss.js');
    const { bytesToHex: hex } = await import('@noble/hashes/utils.js');
    for (const group of ['p256', 'ed25519']) {
      const pairs = { vault: generateKeyPair(), a: generateKeyPair(), b: generateKeyPair() };
      const keys = { vault: { key_id: 'v', public_key: hex(pairs.vault.publicKey) }, people: { a: [{ key_id: 'ka', public_key: hex(pairs.a.publicKey) }], b: [{ key_id: 'kb', public_key: hex(pairs.b.publicKey) }] } };
      const procedure = { format: 'notjustme-procedure/1', id: 'g', require: { any: [{ person: 'a' }, { person: 'b' }] } };
      const parts = ['gen:a', 'gen:b'].map((from) => generatePart({ secret: 's', from, procedure, keys, group }));
      expect(parts.every((part) => checkGenerated({ procedure, part, group }))).toBe(true);
      const { commitments, shares } = combineGenerated({ parts, group });
      const t = tree(procedure);
      expect(verifyDealing(t, commitmentsFromJson(commitments, GROUPS[group]))).toBe(true);
      const opened = new Map(shares.map((s) => [s.path, openShare((s.holder === 'vault' ? pairs.vault : pairs[s.holder.slice(7)]).secretKey, s, { secret: 's', version: 1, order: GROUPS[group].ORDER })]));
      const key = reconstruct(t, opened, GROUPS[group].ORDER);
      expect(mulBase(key, GROUPS[group]).equals(commitmentsFromJson(commitments, GROUPS[group]).get('r')[0])).toBe(true);
    }
  });
});
