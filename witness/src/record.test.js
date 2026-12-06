// The time witness on its own: real DBA credentials and DPoP proofs from a fake issuer, the witness
// record over memory storage, and the shares dealt by packages/core.
import { describe, expect, it } from 'vitest';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { fakeDba } from '../../test-utils/fake-dba.js';
import { generateKeyPair } from '../../packages/core/src/hpke.js';
import { requestDigest } from '../../packages/core/src/statements.js';
import { digestOf, receiptPayload, versionDocument, witnessVerify } from '../../packages/core/src/witness-protocol.js';
import { wrapShare, unwrapShare } from '../../packages/core/src/keys.js';
import { releaseKey } from '../../packages/core/src/vault-crypto.js';
import { statementDigest, verifierFor } from '../../src/auth.js';
import { statementUrl, versionUrl } from '../../src/evidence.js';
import { MemoryStorage } from '../../src/vault/memory-storage.js';
import { witnessKeys } from './keys.js';
import { WitnessRecord } from './record.js';
import { handleWitness } from './router.js';

const VAULT = 'https://notjustme.us';
const SECRET = 'sec_0123456789abcdef0123';
const env = { WITNESS_SECRET: '1f'.repeat(32), WITNESS_ID: 'clock', DBA_ISSUER: 'https://dba.test', DBA_AUDIENCE: 'notjustme.us', VAULT_ORIGIN: VAULT };
const procedure = {
  format: 'notjustme-procedure/1', id: 'weekday',
  require: { threshold: 1, of: [{ person: 'wife' }, { person: 'brother' }] },
  time: { witness: 'clock', tz: 'America/Chicago', windows: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '09:00', to: '17:00' }] },
  wait: { min_seconds: 3600, veto: 'any_custodian' },
};

const { wait: _wait, ...noWait } = procedure;

async function world(e = env) {
  let clock = Date.parse('2026-12-07T16:00:00Z'); // Monday 10:00 in Chicago
  const seconds = () => Math.floor(clock / 1000);
  const dba = await fakeDba({ now: seconds });
  const verifier = verifierFor(e, { fetch: dba.fetch, now: seconds });
  const keys = witnessKeys(e);
  const storage = new MemoryStorage();
  const record = new WitnessRecord(storage, { now: () => clock, keys, verifier, audience: 'notjustme.us', vaultOrigin: VAULT, origin: 'https://witness.test' }, SECRET);
  const people = { me: await dba.device('acct_me'), wife: await dba.device('acct_wife'), brother: await dba.device('acct_brother') };
  const custodians = { me: 'acct_me', wife: 'acct_wife', brother: 'acct_brother' };
  /** Evidence as the vault stores it: the payload, credential and DPoP proof for the URL it went to. */
  const evidence = async (who, url, payload) => {
    const full = { aud: 'notjustme.us', iat: seconds(), jti: crypto.randomUUID(), device: people[who].id, ...payload };
    const request = await people[who].request('POST', url, { body: full, nonce: statementDigest(full) });
    return { payload: full, credential: request.headers.get('Authorization').slice(4), proof_jws: request.headers.get('DPoP'), url };
  };
  const doc = versionDocument({ secret: SECRET, version: 1, procedure, custodians, fingerprint: 'f1'.repeat(32) });
  const accept = async (d = doc, who = 'me') => record.acceptVersion({ doc: d, evidence: await evidence(who, versionUrl(VAULT, SECRET), { typ: 'notjustme-version/1', person: who, request: digestOf(d) }) });
  const eph = generateKeyPair();
  const partial = { format: 'notjustme-request/1', secret: SECRET, procedure_version: 1, kind: 'reveal', purpose: 'Pay the tax', requester: 'me', requester_device: people.me.id, ephemeral_key: bytesToHex(eph.publicKey), nonce: 'n'.repeat(22) };
  const share = 123456789n;
  const path = 'r.1';
  const wrapped = bytesToHex(wrapShare(hexToBytes(keys.hpke_key), share, { secret: SECRET, version: 1, path, key: 'time:clock' }));
  const answer = (who, digest, a = 'approve') => evidence(who, statementUrl(VAULT, SECRET, digest), { typ: 'notjustme-answer/1', person: who, answer: a, request: digest });
  return { record, storage, keys, dba, people, evidence, accept, doc, partial, eph, share, path, wrapped, answer, tick: (ms) => (clock += ms), set: (iso) => (clock = Date.parse(iso)) };
}

describe('time witness', () => {
  it('accepts only versions signed by a custodian and naming it', async () => {
    const w = await world();
    const stranger = await w.dba.device('acct_stranger');
    w.people.stranger = stranger;
    await expect(w.accept(w.doc, 'stranger')).rejects.toMatchObject({ code: 'not_custodian' });
    await expect(w.accept({ ...w.doc, procedure: { ...procedure, time: { ...procedure.time, witness: 'other' } } })).rejects.toMatchObject({ code: 'not_mine' });
    expect(await w.accept()).toMatchObject({ accepted: 1, digest: digestOf(w.doc) });
    await expect(w.accept()).rejects.toMatchObject({ code: 'exists' });
    // A tampered document does not match what the device signed.
    const ev = await w.evidence('me', versionUrl(VAULT, SECRET), { typ: 'notjustme-version/1', person: 'me', request: digestOf(w.doc) });
    await expect(w.record.acceptVersion({ doc: { ...w.doc, version: 2, procedure: noWait }, evidence: ev })).rejects.toMatchObject({ code: 'bad_evidence' });
  });

  it('issues receipts with its own clock, then releases only when its own checks pass', async () => {
    const w = await world();
    await w.accept();
    const receipt = await w.record.receipt({ ...w.partial, opened_at: 1 });
    expect(receipt.opened_at).toBe(Math.floor(Date.parse('2026-12-07T16:00:00Z') / 1000));
    expect(receipt.digest).toBe(requestDigest({ ...w.partial, opened_at: receipt.opened_at }));
    expect(witnessVerify(receiptPayload({ witness: 'clock', digest: receipt.digest, opened_at: receipt.opened_at }), receipt.signature, w.keys.sign_key)).toBe(true);
    const { digest } = receipt;

    const approval = await w.answer('wife', digest);
    // Approved, but the hour's wait is not over: the witness names the failed requirement (R2.8).
    const early = w.record.release(digest, { statements: [approval], wrapped: w.wrapped });
    await expect(early).rejects.toMatchObject({ code: 'not_ready', details: { failures: [expect.objectContaining({ requirement: 'wait' })] } });

    // After the wait, but outside the window (Monday 18:30 in Chicago).
    w.set('2026-12-08T00:30:00Z');
    await expect(w.record.release(digest, { statements: [approval], wrapped: w.wrapped })).rejects.toMatchObject({ details: { failures: [expect.objectContaining({ requirement: 'time', code: 'outside_time' })] } });

    // Inside the window the next morning.
    w.set('2026-12-08T15:30:00Z');
    const out = await w.record.release(digest, { statements: [approval], wrapped: w.wrapped });
    expect(out).toMatchObject({ typ: 'notjustme-witness-release/1', witness: 'clock', request: digest, path: w.path });
    const { signature, ...payload } = out;
    expect(witnessVerify(payload, signature, w.keys.sign_key)).toBe(true);
    expect(unwrapShare(w.eph.secretKey, hexToBytes(out.wrapped), { secret: SECRET, version: 1, path: w.path, key: releaseKey(digest) })).toEqual(w.share);
    // Asking again returns the same release.
    expect(await w.record.release(digest, { statements: [], wrapped: w.wrapped })).toEqual(out);
  });

  it('opens shares wrapped to its previous key while a rotation runs, and signs with the new one', async () => {
    const rotated = { ...env, WITNESS_SECRET: '2e'.repeat(32), WITNESS_SECRET_PREVIOUS: env.WITNESS_SECRET };
    const w = await world(rotated);
    expect(w.keys.hpke_key).not.toBe(witnessKeys(env).hpke_key);
    await w.accept(versionDocument({ secret: SECRET, version: 1, procedure: noWait, custodians: { me: 'acct_me', wife: 'acct_wife', brother: 'acct_brother' }, fingerprint: 'f1'.repeat(32) }));
    const { digest } = await w.record.receipt({ ...w.partial });
    const old = bytesToHex(wrapShare(hexToBytes(witnessKeys(env).hpke_key), w.share, { secret: SECRET, version: 1, path: w.path, key: 'time:clock' }));
    const out = await w.record.release(digest, { statements: [await w.answer('wife', digest)], wrapped: old });
    const { signature, ...payload } = out;
    expect(witnessVerify(payload, signature, w.keys.sign_key)).toBe(true);
    expect(unwrapShare(w.eph.secretKey, hexToBytes(out.wrapped), { secret: SECRET, version: 1, path: w.path, key: releaseKey(digest) })).toEqual(w.share);
    expect(() => witnessKeys({ ...rotated, WITNESS_SECRET_PREVIOUS: 'nope' })).toThrow();
  });

  it("refuses the requester's own approval and statements it cannot check", async () => {
    const w = await world();
    await w.accept();
    const { digest } = await w.record.receipt(w.partial);
    w.tick(2 * 3600e3);
    const own = await w.answer('me', digest);
    const forged = { ...(await w.answer('wife', digest)), payload: { ...(await w.answer('wife', digest)).payload, person: 'brother' } };
    await expect(w.record.release(digest, { statements: [own, forged], wrapped: w.wrapped })).rejects.toMatchObject({ details: { failures: [expect.objectContaining({ requirement: 'people' })] } });
  });

  it('honours a veto sent straight to it, which the vault cannot hide', async () => {
    const w = await world();
    await w.accept();
    const { digest } = await w.record.receipt(w.partial);
    const approval = await w.answer('wife', digest);
    const veto = await w.evidence('brother', statementUrl('https://witness.test', SECRET, digest), { typ: 'notjustme-veto/1', person: 'brother', request: digest });
    expect(await w.record.statement(digest, veto)).toEqual({ ok: true });
    w.tick(2 * 3600e3);
    await expect(w.record.release(digest, { statements: [approval], wrapped: w.wrapped })).rejects.toMatchObject({ message: expect.stringMatching(/vetoed/) });
  });

  it('refuses a revoked device and a share that is not its own', async () => {
    const w = await world();
    await w.accept();
    const { digest } = await w.record.receipt(w.partial);
    const approval = await w.answer('wife', digest);
    w.tick(2 * 3600e3);
    await expect(w.record.release(digest, { statements: [approval], wrapped: '00'.repeat(120) })).rejects.toMatchObject({ code: 'bad_share' });
    w.dba.revoke(w.people.wife);
    w.tick(301e3);
    await expect(w.record.release(digest, { statements: [approval], wrapped: w.wrapped })).rejects.toMatchObject({ code: 'not_ready' });
  });

  it('releases nothing for a drill, and keeps the procedure and the fingerprint on a re-key', async () => {
    const w = await world();
    await w.accept();
    const { digest } = await w.record.receipt({ ...w.partial, kind: 'drill' });
    const approval = await w.answer('wife', digest);
    w.tick(2 * 3600e3);
    expect((await w.record.release(digest, { statements: [approval] })).wrapped).toBe(null);
    const other = versionDocument({ secret: SECRET, version: 2, procedure, custodians: w.doc.custodians, fingerprint: 'f2'.repeat(32) });
    await expect(w.accept(other)).rejects.toMatchObject({ code: 'fingerprint_changed' });
    const two = versionDocument({ secret: SECRET, version: 2, procedure, custodians: w.doc.custodians, fingerprint: w.doc.fingerprint });
    expect(await w.accept(two)).toMatchObject({ accepted: 2 });
    const three = versionDocument({ secret: SECRET, version: 3, procedure: noWait, custodians: w.doc.custodians, fingerprint: w.doc.fingerprint });
    await expect(w.accept(three)).rejects.toMatchObject({ code: 'changed' });
  });
});

describe('witness routes', () => {
  it('publishes its keys and answers errors as JSON', async () => {
    const keys = await (await handleWitness(new Request('https://w.test/.well-known/notjustme-witness.json'), env)).json();
    expect(keys).toEqual({ id: 'clock', sign_key: witnessKeys(env).sign_key, hpke_key: witnessKeys(env).hpke_key });
    expect((await handleWitness(new Request('https://w.test/.well-known/notjustme-witness.json'), {})).status).toBe(503);
    expect((await handleWitness(new Request('https://w.test/nope'), env)).status).toBe(404);
    const bad = await handleWitness(new Request(`https://w.test/v1/secrets/${SECRET}/receipts`, { method: 'POST', body: '{' }), env, { record: () => ({}) });
    expect(await bad.json()).toMatchObject({ code: 'bad_json' });
    const missing = await handleWitness(new Request(`https://w.test/v1/secrets/${SECRET}/receipts`, { method: 'POST', body: '{"request":{}}' }), env, { record: () => ({ receipt: async () => { throw Object.assign(new (await import('../../src/vault/errors.js')).VaultError(404, 'unknown_version', 'no')); } }) });
    expect(missing.status).toBe(404);
  });
});
