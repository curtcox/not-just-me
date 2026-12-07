// Hardware attestation (STATUS M1, spec/native.md §2): a leaf key's claim to be in hardware is
// checked against Android key attestation or App Attest, and every way such a check can fail is
// refused with its reason.
import { describe, expect, it, beforeAll } from 'vitest';
import { p256 } from '@noble/curves/nist.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { checkAttestation } from './attestation.js';
import { decodeCbor } from './cbor.js';
import { androidChain, appAttestation, fakeCa, rootsOf } from '../../test-utils/fake-attestation.js';

const NOW = Date.UTC(2026, 11, 7);
const leaf = () => ({ account: 'acct_lee', credential_id: 'njm-leaf-0123456789abcdef01234567', public_key: bytesToHex(p256.getPublicKey(p256.utils.randomSecretKey(), false)), hardware: 'strongbox' });

describe('Android key attestation', () => {
  let google;
  let env;
  beforeAll(async () => {
    google = await fakeCa('Google');
    env = { ATTEST_GOOGLE_ROOTS: rootsOf(google), ATTEST_REVOKED: ['dead'], ANDROID_CERT_SHA256: 'AB:'.repeat(31) + 'AB' };
  });

  it('accepts a StrongBox or TEE key made by this app on a locked, verified phone', async () => {
    const key = leaf();
    expect(await checkAttestation(await androidChain(google, key), key, env, NOW)).toEqual({ attested: 'android-key', hardware: 'strongbox' });
    expect(await checkAttestation(await androidChain(google, key, { level: 1 }), key, env, NOW)).toEqual({ attested: 'android-key', hardware: 'tee' });
  });

  it.each([
    ['another key', (k) => ({ key: { ...k, public_key: leaf().public_key } }), 'another key'],
    ['another account', () => ({ o: { challenge: new Uint8Array(32) } }), 'another account'],
    ['software', () => ({ o: { level: 0 } }), 'not kept in secure hardware'],
    ['signing only', () => ({ o: { purposes: [2] } }), 'key agreement'],
    ['no unlock', () => ({ o: { noAuth: true } }), 'without unlocking'],
    ['imported', () => ({ o: { origin: 2 } }), 'imported'],
    ['unlocked bootloader', () => ({ o: { locked: false } }), 'bootloader'],
    ['unverified software', () => ({ o: { boot: 2 } }), 'bootloader'],
    ['another app', () => ({ o: { pkg: 'com.evil' } }), 'another app'],
    ['another signer', () => ({ o: { digest: new Uint8Array(32) } }), 'signed with our certificate'],
    ['revoked', () => ({ o: { serial: 0xdead } }), 'revoked'],
  ])('refuses %s', async (_, change, reason) => {
    const key = leaf();
    const { key: claimed = key, o = {} } = change(key);
    const result = await checkAttestation(await androidChain(google, key, o), claimed, env, NOW);
    expect(result.attested).toBe(false);
    expect(result.attestation_problem).toContain(reason);
  });

  it('refuses a chain that does not reach Google', async () => {
    const key = leaf();
    const other = await fakeCa('Other');
    expect((await checkAttestation(await androidChain(other, key), key, env, NOW)).attestation_problem).toContain('trusted root');
    const chain = await androidChain(google, key);
    chain.chain.splice(1, 1);
    expect((await checkAttestation(chain, key, env, NOW)).attestation_problem).toContain('not signed by the next');
  });

  it('reads Google’s revocation list', async () => {
    const key = leaf();
    const status = (entries) => ({ ATTEST_FETCH: async () => new Response(JSON.stringify({ entries })) });
    const { resetRevocationCache } = await import('./attestation.js');
    resetRevocationCache();
    const base = { ...env, ATTEST_REVOKED: undefined };
    expect((await checkAttestation(await androidChain(google, key, { serial: 0xbeef }), key, { ...base, ...status({ beef: { status: 'REVOKED' } }) }, NOW)).attestation_problem).toContain('revoked');
    resetRevocationCache();
    expect((await checkAttestation(await androidChain(google, key), key, { ...base, ATTEST_FETCH: async () => new Response('', { status: 503 }) }, NOW)).attestation_problem).toContain('revocation list');
  });
});

describe('App Attest', () => {
  let apple;
  let env;
  beforeAll(async () => {
    apple = await fakeCa('Apple');
    env = { ATTEST_APPLE_ROOTS: rootsOf(apple), APPLE_APP_IDS: 'TEAM123456.us.notjustme.app' };
  });

  it('accepts the genuine app vouching for its Secure Enclave key', async () => {
    const key = { ...leaf(), hardware: 'secure-enclave' };
    expect(await checkAttestation(await appAttestation(apple, key), key, env, NOW)).toEqual({ attested: 'apple-appattest', hardware: 'secure-enclave' });
  });

  it.each([
    ['another leaf key', (k) => ({ key: { ...k, public_key: leaf().public_key } }), 'another key or account'],
    ['another app', () => ({ o: { appId: 'TEAM123456.com.evil' } }), 'another app'],
    ['a development build', () => ({ o: { aaguid: 'appattestdevelop' } }), 'development build'],
    ['a used key', () => ({ o: { counter: 3 } }), 'used before'],
  ])('refuses %s', async (_, change, reason) => {
    const key = { ...leaf(), hardware: 'secure-enclave' };
    const { key: claimed = key, o = {} } = change(key);
    const result = await checkAttestation(await appAttestation(apple, key, o), claimed, env, NOW);
    expect(result.attestation_problem).toContain(reason);
  });

  it('allows development builds only when told to, and needs Apple’s root', async () => {
    const key = { ...leaf(), hardware: 'secure-enclave' };
    const dev = await appAttestation(apple, key, { aaguid: 'appattestdevelop' });
    expect((await checkAttestation(dev, key, { ...env, APP_ATTEST_DEVELOPMENT: 'allow' }, NOW)).attested).toBe('apple-appattest');
    expect((await checkAttestation(dev, key, { ...env, ATTEST_APPLE_ROOTS: [] }, NOW)).attestation_problem).toContain('not configured');
  });

  it('decodes CBOR strictly', () => {
    expect(decodeCbor(Uint8Array.from([0xa1, 0x61, 0x61, 0x82, 0x01, 0x20]))).toEqual({ a: [1, -1] });
    expect(() => decodeCbor(Uint8Array.from([0x01, 0x02]))).toThrow('trailing');
    expect(() => decodeCbor(Uint8Array.from([0x5f]))).toThrow('indefinite');
  });
});

describe('the roots in the code', () => {
  it('parse, and Google’s verify their own signatures (RSA and ECDSA P-384)', async () => {
    const { GOOGLE_ROOTS } = await import('./attestation-roots.js');
    const { parseCertificate, signedBy } = await import('./der.js');
    const certs = GOOGLE_ROOTS.map((r) => parseCertificate(Uint8Array.from(atob(r), (c) => c.charCodeAt(0))));
    expect(certs.map((c) => c.keyAlg).sort()).toEqual(['1.2.840.10045.2.1', '1.2.840.113549.1.1.1']);
    for (const c of certs) expect(await signedBy(c, c)).toBe(true);
  });
});
