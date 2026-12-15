// Bindings (task L3, R6, D8): a lost device is disabled at once; a new device receives shares only
// after an announced delay; a procedure that only device-bound keys can open needs everyone's consent.
import { describe, expect, it } from 'vitest';
import { bytesToHex } from '@noble/hashes/utils.js';
import { generateKeyPair } from '../../packages/core/src/hpke.js';
import { world } from '../../test-utils/vault-world.js';
import { androidChain, fakeCa, rootsOf } from '../../test-utils/fake-attestation.js';

const DAY = 86400e3;
const proc = (require) => ({ format: 'notjustme-procedure/1', id: 'main', require });

/** Registers a new leaf key for someone and returns it with its id. */
async function newKey(who, label, { backup = true } = {}) {
  const leaf = generateKeyPair();
  const added = await who.call('POST', '/api/v1/me/keys', { body: { public_key: bytesToHex(leaf.publicKey), label, backup_eligible: backup, backup_state: backup } });
  expect(added.status, JSON.stringify(added.body)).toBe(200);
  return { leaf, key_id: added.body.key_id };
}

/** Me asks, Wife and Brother approve, Me reveals and re-keys: the next version is dealt afresh. */
async function useAndRekey(w, version) {
  const opened = await w.openRequest(w.p.me, w.id);
  await w.approve(w.p.wife, w.id, opened.body.digest);
  await w.approve(w.p.brother, w.id, opened.body.digest);
  const { bytes } = await w.reveal(w.p.me, w.id, opened);
  const procedure = (await w.p.me.call('GET', `/api/v1/secrets/${w.id}`)).body.procedure;
  return w.rekey(w.p.me, w.id, opened.body.digest, { procedure, value: bytes, version });
}

describe('bindings', () => {
  it('records a native app key in hardware as device-bound, and refuses one claimed as backed up (M1)', async () => {
    const w = await world();
    const body = { public_key: bytesToHex(generateKeyPair().publicKey), label: 'iphone', credential_id: 'njm-leaf-0123456789abcdef', hardware: 'secure-enclave' };
    expect((await w.p.brother.call('POST', '/api/v1/me/keys', { body: { ...body, backup_eligible: true } })).body.code).toBe('bad_hardware');
    expect((await w.p.brother.call('POST', '/api/v1/me/keys', { body: { ...body, hardware: 'cloud' } })).body.code).toBe('bad_hardware');
    const added = await w.p.brother.call('POST', '/api/v1/me/keys', { body });
    expect(added.body).toMatchObject({ hardware: 'secure-enclave', backup_eligible: false });
    await w.later(7 * DAY);
    const keys = (await w.p.me.call('GET', `/api/v1/secrets/${w.id}/keys`)).body.people.brother;
    expect(keys.find((k) => k.key_id === added.body.key_id)).toMatchObject({ hardware: 'secure-enclave', backup_eligible: false });
  });

  it('checks a hardware key’s attestation, and keeps an unchecked claim marked as one (M1)', async () => {
    const w = await world();
    const google = await fakeCa('Google');
    Object.assign(w.env, { ATTEST_GOOGLE_ROOTS: rootsOf(google), ATTEST_REVOKED: [] });
    const key = { account: 'acct_brother', credential_id: 'njm-leaf-0123456789abcdef01234567', public_key: bytesToHex(generateKeyPair().publicKey) };
    // The app claimed a TEE; the attestation says StrongBox, and that is what is recorded.
    const body = { public_key: key.public_key, label: 'pixel', credential_id: key.credential_id, hardware: 'tee', attestation: await androidChain(google, key), checked: { attested: 'forged', hardware: 'strongbox' } };
    const added = await w.p.brother.call('POST', '/api/v1/me/keys', { body });
    expect(added.body).toMatchObject({ hardware: 'strongbox', attested: 'android-key' });
    // Someone else's attestation is no proof: the key is kept, as the app's claim, with the reason.
    const other = { ...key, public_key: bytesToHex(generateKeyPair().publicKey), credential_id: 'njm-leaf-ffffffffffffffffffffffff' };
    const stolen = await w.p.wife.call('POST', '/api/v1/me/keys', { body: { public_key: other.public_key, label: 'pixel', credential_id: other.credential_id, hardware: 'strongbox', attestation: await androidChain(google, other) } });
    expect(stolen.body).toMatchObject({ hardware: 'strongbox', attested: false, attestation_problem: 'The attestation is for another account or key' });
    await w.later(7 * DAY);
    const people = (await w.p.me.call('GET', `/api/v1/secrets/${w.id}/keys`)).body.people;
    expect(people.brother.find((k) => k.label === 'pixel')).toMatchObject({ hardware: 'strongbox', attested: 'android-key' });
    expect(people.wife.find((k) => k.label === 'pixel')).toMatchObject({ attested: false });
    expect(people.wife.find((k) => k.label === 'pixel').attestation_problem).toBeUndefined();
  });

  it('moves a transferable binding to a new device after an announced delay, and disables the old one at once', async () => {
    const w = await world();
    const keysOf = async () => (await w.p.me.call('GET', `/api/v1/secrets/${w.id}/keys`)).body.people.brother.map((k) => k.key_id);
    const laptop = await newKey(w.p.brother, 'laptop');
    const audit = async () => (await w.p.wife.call('GET', `/api/v1/secrets/${w.id}/audit`)).body.entries;
    expect((await audit()).find((e) => e.kind === 'custodian.key_added')?.body).toMatchObject({ person: 'brother', label: 'laptop', receives_from: '2026-12-14T16:00:00.000Z' });
    // Within the delay, new versions do not deal to the new key.
    expect(await keysOf()).not.toContain(laptop.key_id);
    await w.later(7 * DAY);
    expect(await keysOf()).toContain(laptop.key_id);
    expect((await useAndRekey(w, 2)).status).toBe(200);

    // Brother's old phone is stolen: he disables it, and its shares are no longer served.
    const phone = (await w.p.brother.call('GET', '/api/v1/me')).body.keys.find((k) => k.label === 'phone');
    expect((await w.p.brother.call('POST', `/api/v1/me/keys/${phone.key_id}/disable`)).status).toBe(200);
    const opened = await w.openRequest(w.p.me, w.id);
    const seen = await w.view(opened.body.digest, 'brother');
    expect(seen.my_shares.map((s) => s.key_id)).toEqual([laptop.key_id]);
    expect((await audit()).some((e) => e.kind === 'custodian.key_disabled' && e.body.key_id === phone.key_id)).toBe(true);
    expect(await keysOf()).toEqual([laptop.key_id]);
    // He approves from the laptop.
    w.p.brother = { ...w.p.brother, leaf: laptop.leaf };
    await w.approve(w.p.brother, w.id, opened.body.digest);
    await w.approve(w.p.wife, w.id, opened.body.digest);
    expect((await w.reveal(w.p.me, w.id, opened)).value).toBe('4921');
  });

  it('asks everyone for consent before only device-bound keys can open a secret (D8)', async () => {
    const w = await world();
    await newKey(w.p.brother, 'hwkey', { backup: false });
    await w.later(7 * DAY);
    const bound = proc({ all: [{ person: 'me' }, { person: 'brother', factors: { authenticator: 'hwkey' } }] });
    // Removing Wife waits 30 days; then the change still needs consent to final loss.
    const change = await w.proposeChange(w.p.me, w.id, bound);
    expect(change.status, JSON.stringify(change.body)).toBe(200);
    await w.approve(w.p.brother, w.id, change.body.digest);
    await w.later(30 * DAY + 60e3);
    expect((await w.reshare(w.p.me, w.id, change)).body).toMatchObject({ code: 'final_loss_consent', error: expect.stringMatching(/waiting for me, brother/) });
    expect((await w.p.me.call('POST', `/api/v1/secrets/${w.id}/consent`, { body: { procedure: bound } })).status).toBe(200);
    // Brother sees what Me agreed to and that only his agreement is missing.
    const asked = (await w.p.brother.call('GET', `/api/v1/secrets/${w.id}`)).body.final_loss;
    expect(asked).toEqual([expect.objectContaining({ procedure: bound, consented: ['me'], missing: ['brother'] })]);
    expect((await w.p.brother.call('POST', `/api/v1/secrets/${w.id}/consent`, { body: { procedure: bound } })).status).toBe(200);
    const applied = await w.reshare(w.p.me, w.id, change);
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    expect(applied.body.procedure).toEqual(bound);
    expect((await w.p.me.call('GET', `/api/v1/secrets/${w.id}`)).body.final_loss).toEqual([]);
  });
});
