import { describe, expect, it } from 'vitest';
import { Aes256Gcm, CipherSuite, DhkemP256HkdfSha256, HkdfSha256 } from '@hpke/core';
import { p256 } from '@noble/curves/nist.js';
import { generateKeyPair, open, seal, uncompressed } from './hpke.js';
import { PRF_SALT, deriveLeafKey, unwrapShare, wrapShare } from './keys.js';
import { ORDER } from './sharing.js';

const bytes = (s) => new TextEncoder().encode(s);
const suite = new CipherSuite({ kem: new DhkemP256HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes256Gcm() });

describe('HPKE', () => {
  it('round-trips and binds info and aad', () => {
    const { secretKey, publicKey } = generateKeyPair();
    const sealed = seal(publicKey, bytes('hello'), { info: bytes('i'), aad: bytes('a') });
    expect(new TextDecoder().decode(open(secretKey, sealed, { info: bytes('i'), aad: bytes('a') }))).toBe('hello');
    expect(() => open(secretKey, sealed, { info: bytes('i'), aad: bytes('b') })).toThrow();
    expect(() => open(secretKey, sealed, { info: bytes('j'), aad: bytes('a') })).toThrow();
    expect(() => open(generateKeyPair().secretKey, sealed, { info: bytes('i'), aad: bytes('a') })).toThrow();
    expect(() => open(secretKey, sealed.slice(0, 70))).toThrow();
  });

  it('accepts compressed recipient keys and rejects points off the curve', () => {
    const { secretKey, publicKey } = generateKeyPair();
    const compressed = p256.Point.fromBytes(publicKey).toBytes(true);
    expect(uncompressed(compressed)).toEqual(publicKey);
    expect(open(secretKey, seal(compressed, bytes('x')))).toEqual(bytes('x'));
    const bad = publicKey.slice();
    bad[64] ^= 1;
    expect(() => seal(bad, bytes('x'))).toThrow();
  });

  it('is deterministic given the ephemeral key (for vectors)', () => {
    const { publicKey } = generateKeyPair();
    const ephemeralSecretKey = generateKeyPair().secretKey;
    expect(seal(publicKey, bytes('x'), { ephemeralSecretKey })).toEqual(seal(publicKey, bytes('x'), { ephemeralSecretKey }));
  });

  it('interoperates with an independent implementation (hpke-js) in both directions', async () => {
    const { secretKey, publicKey } = generateKeyPair();
    const info = bytes('notjustme-share/1');
    const aad = bytes('binding');
    // Ours → theirs.
    const sealed = seal(publicKey, bytes('to hpke-js'), { info, aad });
    const privateKey = await suite.kem.importKey('jwk', {
      kty: 'EC', crv: 'P-256', d: Buffer.from(secretKey).toString('base64url'),
      x: Buffer.from(publicKey.slice(1, 33)).toString('base64url'), y: Buffer.from(publicKey.slice(33)).toString('base64url'),
    }, false);
    const recipientKey = { privateKey, publicKey: await suite.kem.deserializePublicKey(publicKey) };
    const theirs = await suite.open({ recipientKey, enc: sealed.slice(0, 65), info }, sealed.slice(65), aad);
    expect(new TextDecoder().decode(theirs)).toBe('to hpke-js');
    // Theirs → ours.
    const response = await suite.seal({ recipientPublicKey: await suite.kem.deserializePublicKey(publicKey), info }, bytes('from hpke-js'), aad);
    const combined = new Uint8Array([...new Uint8Array(response.enc), ...new Uint8Array(response.ct)]);
    expect(new TextDecoder().decode(open(secretKey, combined, { info, aad }))).toBe('from hpke-js');
  });
});

describe('leaf keys and share wrapping', () => {
  const where = { secret: 'sec_1', version: 3, path: 'r.3.1', key: 'person:wife' };

  it('derives the same key from the same PRF output, and different keys otherwise', () => {
    const prf = new Uint8Array(32).fill(7);
    const a = deriveLeafKey(prf);
    expect(deriveLeafKey(prf)).toEqual(a);
    expect(deriveLeafKey(prf, 'other').publicKey).not.toEqual(a.publicKey);
    expect(deriveLeafKey(new Uint8Array(32).fill(8)).publicKey).not.toEqual(a.publicKey);
    expect(a.publicKey).toHaveLength(65);
    expect(() => deriveLeafKey(new Uint8Array(16))).toThrow(RangeError);
    expect(PRF_SALT).toHaveLength(32);
  });

  it('wraps a share so that only the leaf key, at the same place, unwraps it', () => {
    const leaf = deriveLeafKey(new Uint8Array(32).fill(1));
    const share = ORDER - 5n;
    const wrapped = wrapShare(leaf.publicKey, share, where);
    expect(unwrapShare(leaf.secretKey, wrapped, where)).toBe(share);
    for (const moved of [{ ...where, version: 4 }, { ...where, path: 'r.3.0' }, { ...where, secret: 'sec_2' }, { ...where, key: 'person:me' }]) {
      expect(() => unwrapShare(leaf.secretKey, wrapped, moved)).toThrow();
    }
    expect(() => unwrapShare(deriveLeafKey(new Uint8Array(32).fill(2)).secretKey, wrapped, where)).toThrow();
  });
});
