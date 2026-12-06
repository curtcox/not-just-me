import { describe, expect, it } from 'vitest';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { generateKeyPair } from './hpke.js';
import { deal, recover, rewrapForRequest } from './vault-crypto.js';

const key = (key_id, label) => {
  const pair = generateKeyPair();
  return { key_id, label, public_key: bytesToHex(pair.publicKey), secretKey: pair.secretKey };
};
const procedure = { format: 'notjustme-procedure/1', id: 'p', require: { any: [{ threshold: 2, of: [{ person: 'me' }, { person: 'wife' }, { person: 'brother' }] }, { person: 'kid', factors: { all: [{ authenticator: 'phone' }, { authenticator: 'yubikey' }] } }] } };

function setup() {
  const k = { vault: key('vault'), me: [key('me1'), key('me2')], wife: [key('wife1')], brother: [key('bro1')], kid: [key('kid1', 'phone'), key('kid2', 'yubikey')] };
  const keys = { vault: k.vault, people: { me: k.me, wife: k.wife, brother: k.brother, kid: k.kid } };
  const where = { secret: 'sec_1', version: 1 };
  const dealt = deal({ ...where, procedure, value: utf8ToBytes('hunter2'), keys });
  const eph = generateKeyPair();
  const digest = 'digest-1';
  const all = [k.vault, ...k.me, ...k.wife, ...k.brother, ...k.kid];
  const release = (keyId) => {
    const s = dealt.shares.find((x) => x.key_id === keyId);
    return { path: s.path, wrapped: rewrapForRequest({ ...where, share: s, secretKey: all.find((x) => x.key_id === keyId).secretKey, ephemeralKey: bytesToHex(eph.publicKey), digest }) };
  };
  const open = (releases, d = digest) => new TextDecoder().decode(recover({ ...where, procedure, digest: d, releases, ephemeralSecretKey: eph.secretKey, ciphertext: dealt.ciphertext }));
  return { dealt, release, open };
}

describe('deal and recover', () => {
  it('wraps each leaf to every key of a person, and to labelled keys for factors', () => {
    const { dealt } = setup();
    expect(dealt.shares.filter((s) => s.holder === 'person:me').map((s) => s.key_id)).toEqual(['me1', 'me2']);
    expect(dealt.shares.filter((s) => s.holder === 'person:kid').map((s) => [s.key, s.key_id])).toEqual([['person:kid#phone', 'kid1'], ['person:kid#yubikey', 'kid2']]);
  });
  it('recovers the value from the vault and a qualifying set', () => {
    const { release, open } = setup();
    expect(open([release('vault'), release('me2'), release('bro1')])).toBe('hunter2');
    expect(open([release('vault'), release('kid1'), release('kid2')])).toBe('hunter2');
  });
  it('fails without the vault, with too few people, or with shares for another request', () => {
    const { release, open } = setup();
    expect(() => open([release('me1'), release('wife1'), release('bro1')])).toThrow(/do not satisfy/);
    expect(() => open([release('vault'), release('kid1')])).toThrow(/do not satisfy/);
    expect(() => open([release('vault'), release('me1'), release('wife1')], 'digest-2')).toThrow();
  });
});
