// The phase 2 flow end to end through the router: real DBA credentials and DPoP proofs from a fake
// issuer, records over memory storage, and the client-side crypto from packages/core.
import { describe, expect, it } from 'vitest';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { fakeDba } from '../../test-utils/fake-dba.js';
import { vaultClient } from '../../test-utils/vault-client.js';
import { localWitness } from '../../test-utils/witness.js';
import {
  generateKeyPair, deal, rewrapForRequest, contribute, openShare, cellAt, openPlace,
  placeDefinition, sealPlace, weakPlace, acceptPresence, everyonePresent, mustBePresent,
  newCode, newPresenceState, recordShown,
} from '../../packages/core/index.js';
import { verifierFor } from '../auth.js';
import { handle } from '../router.js';
import { MemoryStorage } from './memory-storage.js';
import { PersonRecord } from './person.js';
import { SecretRecord } from './secret.js';
import { vaultKey } from './vault-key.js';

const env = { ENVIRONMENT: 'production', DBA_ISSUER: 'https://dba.test', VAULT_HPKE_SECRET: '42'.repeat(32) };
const procedure = { format: 'notjustme-procedure/1', id: 'everyday', require: { threshold: 2, of: [{ person: 'me' }, { person: 'wife' }, { person: 'brother' }] } };

async function world() {
  let clock = Date.parse('2026-12-07T16:00:00Z');
  const seconds = () => Math.floor(clock / 1000);
  const dba = await fakeDba({ now: seconds });
  const verifier = verifierFor(env, { fetch: dba.fetch, now: seconds });
  const stores = new Map();
  const store = (key) => stores.get(key) || stores.set(key, new MemoryStorage()).get(key);
  const vault = vaultKey(env);
  const witness = localWitness({ verifier, now: () => clock });
  const deps = {
    secret: (id) => new SecretRecord(store(`s:${id}`), { now: () => clock, audience: 'notjustme.us', vault, witness: witness.client }),
    person: (account) => new PersonRecord(store(`p:${account}`)),
    vault,
    witness: witness.client,
  };
  const client = vaultClient({ dba, origin: 'https://notjustme.us', transport: (request) => handle(request, env, { verifier, deps }), audience: 'notjustme.us', now: seconds });
  return { ...client, dba, witness, tick: (ms) => (clock += ms), now: () => clock };
}

async function family(w) {
  const me = await w.person('acct_me', 'Me');
  const wife = await w.person('acct_wife', 'Wife');
  const brother = await w.person('acct_brother', 'Brother');
  const { id, committed } = await w.createSecret(me, { wife, brother }, { procedure, value: '4921' });
  expect(committed.status).toBe(200);
  expect(committed.body.description[0]).toMatch(/any 2 of Me, wife and brother/);
  return { id, me, wife, brother };
}

describe('phase 2 vault flow', () => {
  it('waits for owner confirmation, pins the agent device, and releases only with a person and the witness', async () => {
    const w = await world();
    const owner = await w.person('acct_owner', 'Owner');
    const human = await w.person('acct_human', 'Reviewer');
    const agent = await w.person('acct_agent', 'Calendar check', { backup: false });
    const other = await w.dba.device(agent.account);
    const { body: { id } } = await owner.call('POST', '/api/v1/secrets', { body: { label: 'Mixed approval', person: 'owner' } });
    const path = `/api/v1/secrets/${id}`;
    const humanInvite = await owner.call('POST', `${path}/invites`, { body: { person: 'reviewer', name: 'Reviewer' } });
    await human.call('POST', '/api/v1/invites/accept', { body: { secret: id, code: humanInvite.body.code } });
    const invite = await owner.call('POST', `${path}/invites`, { body: { person: 'calendar', name: 'Calendar check', role: 'agent' } });
    const acceptance = { secret: id, code: invite.body.code, agent_key_id: agent.keyId };
    expect((await w.call(other, 'POST', '/api/v1/invites/accept', { body: acceptance })).body.code).toBe('bad_key');
    expect((await agent.call('POST', '/api/v1/invites/accept', { body: acceptance })).body).toEqual({ id, pending: true });
    expect((await agent.call('GET', path)).status).toBe(404);
    expect((await owner.call('GET', `${path}/keys`)).body.people).not.toHaveProperty('calendar');
    const candidate = (await owner.call('GET', path)).body.custodians.find((c) => c.id === 'calendar').candidate;
    expect(candidate).toEqual({ account: agent.account, device: agent.device.id, key_id: agent.keyId, deviceKey: expect.stringMatching(/^[\w-]{43}$/) });
    expect((await human.call('POST', `${path}/custodians/calendar/confirm-agent`, { body: candidate })).body.code).toBe('owner_only');
    expect((await owner.call('POST', `${path}/custodians/calendar/confirm-agent`, { body: { ...candidate, device: other.id } })).body.code).toBe('bad_key');
    expect((await owner.call('POST', `${path}/custodians/calendar/confirm-agent`, { body: { ...candidate, deviceKey: 'wrong' } })).body.code).toBe('bad_key');
    expect((await owner.call('POST', `${path}/custodians/calendar/confirm-agent`, { body: candidate })).status).toBe(200);
    const mixed = { id: 'main', format: 'notjustme-procedure/2', require: { all: [{ person: 'reviewer' }, { agent: 'calendar' }] }, time: { witness: 'clock', tz: 'America/Chicago', not_before: '2026-12-01T00:00:00Z' } };
    for (const approver of [human, agent]) expect((await approver.call('POST', `${path}/consent`, { body: { procedure: mixed } })).status).toBe(200);
    const committed = await w.commitVersion(owner, 'owner', `${path}/versions`, { id, version: 1, procedure: mixed, value: utf8ToBytes('mixed quorum') });
    expect(committed.status, JSON.stringify(committed.body)).toBe(200);
    expect((await w.openRequest(agent, id)).body.code).toBe('forbidden');
    const opened = await w.openRequest(owner, id);
    const { digest } = opened.body;
    const wrong = { device: other, call: (...args) => w.call(other, ...args) };
    expect((await wrong.call('GET', `${path}/requests/${digest}`)).body.my_shares).toEqual([]);
    expect((await w.statement(wrong, id, digest, { typ: 'notjustme-answer/1', person: 'calendar', answer: 'approve' })).body.code).toBe('forbidden');
    const payload = { typ: 'notjustme-answer/1', person: 'calendar', answer: 'approve', device: other.id, request: digest, aud: 'notjustme.us', iat: Math.floor(w.now() / 1000), jti: 'wrong-device' };
    const evidence = { payload, credential: other.credential, statement: await other.sign(payload) };
    await expect(w.witness.record(id).statement(digest, evidence)).rejects.toMatchObject({ code: 'bad_evidence' });
    expect((await w.approve(agent, id, digest)).body.state).toBe('open');
    expect((await w.reveal(owner, id, opened)).released.body.code).toBe('not_ready');
    expect((await w.approve(human, id, digest)).body.state).toBe('ready');
    const revealed = await w.reveal(owner, id, opened);
    expect(revealed.value).toBe('mixed quorum');
    expect(revealed.released.body.releases.map((r) => r.holder)).toContain('agent:calendar');
    expect((await w.rekey(owner, id, digest, { procedure: mixed, value: revealed.bytes, version: 2 })).body.version).toBe(2);

    const proposed = { ...mixed, rate: { max: 1, per_days: 1 } };
    for (const approver of [human, agent]) expect((await approver.call('POST', `${path}/consent`, { body: { procedure: proposed } })).status).toBe(200);
    const change = await w.proposeChange(owner, id, proposed);
    expect(change.status, JSON.stringify(change.body)).toBe(200);
    expect((await w.approve(agent, id, change.body.digest)).body.state).toBe('open');
    expect((await w.approve(human, id, change.body.digest)).body.state).toBe('ready');
    const reshared = await w.reshare(owner, id, change);
    expect(reshared.status, JSON.stringify(reshared.body)).toBe(200);
    expect(reshared.body.version).toBe(3);

    const next = await w.openRequest(owner, id);
    w.dba.revoke(agent.device);
    w.tick(301000);
    expect((await w.approve(agent, id, next.body.digest)).body.code).toBe('revoked');
  });

  it('creates, invites, deals, requests, approves, reveals and re-keys', async () => {
    const w = await world();
    const { id, me, wife, brother } = await family(w);
    const opened = await w.openRequest(me, id, { purpose: 'Pay the property tax' });
    expect(opened.body).toMatchObject({ state: 'open', matching_number: expect.stringMatching(/^\d\d$/) });
    const { digest } = opened.body;
    w.tick(60000);

    expect((await w.approve(wife, id, digest)).body.state).toBe('open');
    // The requester's own approval does not count (P1), so the release is not ready yet.
    expect((await w.reveal(me, id, opened)).released.body.code).toBe('not_ready');
    expect((await w.approve(brother, id, digest)).body.state).toBe('ready');

    const { released, value, bytes } = await w.reveal(me, id, opened);
    expect(released.body.releases.map((r) => r.holder).sort()).toEqual(['person:brother', 'person:wife', 'vault']);
    expect(value).toBe('4921');

    // A re-key must keep the value: a different one cannot keep the fingerprint (spec/keys.md §6).
    expect((await w.rekey(me, id, digest, { procedure, value: utf8ToBytes('0000'), version: 2, fingerprintKey: new Uint8Array(32) })).body.code).toBe('fingerprint_changed');
    // Re-key at once: a new data key, version 2, same procedure. The request is closed.
    expect((await w.rekey(me, id, digest, { procedure, value: bytes, version: 2 })).body.version).toBe(2);
    expect((await w.reveal(me, id, opened)).released.body.code).toBe('not_ready');
    expect((await wife.call('GET', `/api/v1/secrets/${id}/requests`)).body.requests).toMatchObject([{ digest, state: 'released', requester: 'me', my_answer: 'approve' }]);

    const audit = (await wife.call('GET', `/api/v1/secrets/${id}/audit`)).body.entries.map((e) => e.kind).filter((k) => !k.startsWith('notice.'));
    expect(audit).toEqual(['secret.created', 'custodian.invited', 'custodian.joined', 'custodian.invited', 'custodian.joined', 'version.committed', 'request.opened', 'statement.accepted', 'statement.accepted', 'statement.accepted', 'statement.accepted', 'request.released', 'version.committed']);
  });

  it('refuses forged, replayed and borrowed statements', async () => {
    const w = await world();
    const { id, me, wife, brother } = await family(w);
    const { digest } = (await w.openRequest(me, id)).body;
    w.tick(60000);
    // Brother's device answering in Wife's name (R3.2).
    expect((await w.statement(brother, id, digest, { typ: 'notjustme-answer/1', person: 'wife', answer: 'approve' })).body.code).toBe('not_you');
    // A statement whose digest is not in the proof is not signed.
    const path = `/api/v1/secrets/${id}/requests/${digest}/statements`;
    const own = { typ: 'notjustme-answer/1', aud: 'notjustme.us', request: digest, iat: Math.floor(Date.parse('2026-12-07T16:01:00Z') / 1000), jti: 'j-1', device: brother.device.id, person: 'brother', answer: 'approve' };
    expect((await brother.call('POST', path, { body: own, nonce: 'something-else' })).body.code).toBe('statement_not_signed');
    expect((await brother.call('POST', path, { body: own, statement: own })).status).toBe(200);
    expect((await brother.call('POST', path, { body: own, statement: own })).body.error).toBe('statement replayed');
    // A stranger learns nothing about the secret.
    const stranger = await w.person('acct_stranger', 'Stranger');
    expect((await stranger.call('GET', `/api/v1/secrets/${id}`)).status).toBe(404);
    expect((await stranger.call('GET', `/api/v1/secrets/${id}/requests/${digest}`)).status).toBe(404);
    // A revoked device is refused before anything else, once the cached status list expires.
    w.dba.revoke(wife.device);
    w.tick(301000);
    expect((await wife.call('GET', `/api/v1/secrets/${id}`)).body.code).toBe('revoked');
  });

  it('ends a request when the others can no longer approve, and rehearses a drill without releasing', async () => {
    const w = await world();
    const { id, me, wife, brother } = await family(w);
    const denied = (await w.openRequest(me, id)).body;
    w.tick(60000);
    expect((await w.approve(wife, id, denied.digest, { answer: 'deny' })).body.state).toBe('denied');

    // One person cannot flood the others with requests (R3.10).
    const extra = [(await w.openRequest(me, id)).body, (await w.openRequest(me, id)).body];
    expect((await w.openRequest(me, id)).body.code).toBe('too_many_requests');
    for (const r of extra) await me.call('POST', `/api/v1/secrets/${id}/requests/${r.digest}/cancel`);

    const drill = await w.openRequest(me, id, { kind: 'drill' });
    w.tick(60000);
    await w.approve(wife, id, drill.body.digest);
    await w.approve(brother, id, drill.body.digest);
    const { released } = await w.reveal(me, id, drill);
    expect(released.body).toMatchObject({ kind: 'drill', ciphertext: null, releases: [] });
    expect((await me.call('GET', `/api/v1/secrets/${id}/requests/${drill.body.digest}`)).body.state).toBe('rehearsed');
  });

  it("checks a dealing's shape and the vault's share before activating", async () => {
    const w = await world();
    const me = await w.person('acct_me', 'Me');
    const id = (await me.call('POST', '/api/v1/secrets', { body: { label: 'X', person: 'me' } })).body.id;
    const solo = { format: 'notjustme-procedure/1', id: 'solo', require: { person: 'me' } };
    const keys = (await me.call('GET', `/api/v1/secrets/${id}/keys`)).body;
    const commit = (body) => me.call('POST', `/api/v1/secrets/${id}/versions`, { body });
    expect((await commit({ procedure: solo, ...deal({ secret: id, version: 7, procedure: solo, value: utf8ToBytes('x'), keys }) })).body.code).toBe('bad_vault_share');
    const good = deal({ secret: id, version: 1, procedure: solo, value: utf8ToBytes('x'), keys });
    expect((await commit({ procedure: solo, ...good, shares: good.shares.slice(1) })).body.code).toBe('bad_shares');
    // Commitments must describe the dealing, and the vault's share must match them.
    const other = deal({ secret: id, version: 1, procedure: solo, value: utf8ToBytes('x'), keys });
    expect((await commit({ procedure: solo, ...good, commitments: { r: ['zz'] } })).body.code).toBe('bad_commitments');
    expect((await commit({ procedure: solo, ...good, commitments: other.commitments })).body.code).toBe('bad_vault_share');
    expect((await commit({ procedure: solo, ...good, fingerprint: 'x' })).body.code).toBe('bad_fingerprint');
    expect((await commit({ procedure, ...good })).body.code).toBe('not_custodian');
    expect((await commit({ procedure: { ...solo, place: { strength: 'witnessed', who: 'requester', anchor: 'parents' } }, ...good })).body.code).toBe('unknown_anchor');
    // A time condition needs the witness's share, and a signed version statement.
    const timed = { ...solo, time: { witness: 'clock', tz: 'America/Chicago', windows: [{ days: ['mon'], from: '09:00', to: '17:00' }] } };
    expect((await commit({ procedure: timed, ...good })).body.code).toBe('bad_shares');
    expect((await commit({ procedure: timed, ...deal({ secret: id, version: 1, procedure: timed, value: utf8ToBytes('x'), keys }) })).body.code).toBe('version_not_signed');
    expect((await commit({ procedure: solo, ...good })).status).toBe(200);
    expect((await me.call('POST', `/api/v1/secrets/${id}/requests`, { body: { kind: 'sign', purpose: 'x', ephemeral_key: bytesToHex(generateKeyPair().publicKey) } })).body.code).toBe('bad_kind');
  });

  it('judges weak place evidence by salted cells, and names the place when it fails (R5.2, R5.4, R2.8)', async () => {
    const w = await world();
    const me = await w.person('acct_me', 'Me');
    const wife = await w.person('acct_wife', 'Wife');
    const def = placeDefinition({ lat_e6: 41878100, lon_e6: -87629800, radius_m: 200 });
    const near = { format: 'notjustme-procedure/1', id: 'home', require: { person: 'wife' }, place: { strength: 'weak', who: 'requester', weak: weakPlace(def) } };
    // The vault keeps no coordinates, so a weak place must come sealed to the custodians.
    const bare = await w.createSecret(me, { wife }, { procedure: near, value: 'x', label: 'Bare' });
    expect(bare.committed.body.code).toBe('place_seals_needed');
    const { id, committed } = await w.createSecret(me, { wife }, { procedure: near, value: 'shed key', place: def });
    expect(committed.body.description.join(' ')).toMatch(/weak evidence/);
    expect(JSON.stringify(committed.body)).not.toMatch(/(?<![A-Za-z0-9_+/])(41\.?878|87\.?629)/);
    // Each custodian opens their own copy, checked against the procedure's cells.
    const view = (await wife.call('GET', `/api/v1/secrets/${id}`)).body;
    const opened0 = openPlace(wife.leaf.secretKey, view.place.seals[wife.keyId], { secret: id, weak: view.procedure.place.weak });
    expect(opened0).toEqual(def);
    const opened = await w.openRequest(me, id);
    const { digest } = opened.body;
    await w.approve(wife, id, digest);
    const where = (lat, lon, accuracy_m) => w.statement(me, id, digest, { typ: 'notjustme-place/1', person: 'me', cell: cellAt(def, { lat, lon }), accuracy_m });
    expect((await me.call('GET', `/api/v1/secrets/${id}/requests/${digest}`)).body.failures).toContainEqual(expect.objectContaining({ requirement: 'place', code: 'not_at_place' }));
    // Two kilometres away, then close but too blurry to count, then close.
    expect((await where(41.896, -87.6298, 20)).body.state).toBe('open');
    expect((await where(41.8785, -87.6298, 900)).body.state).toBe('open');
    expect((await where(41.8785, -87.6298, 25)).body.state).toBe('ready');
    expect((await w.statement(me, id, digest, { typ: 'notjustme-place/1', person: 'me', lat_e6: 41878100, lon_e6: -87629800, accuracy_m: 5 })).body.code).toBe('bad_statement');
    expect((await w.reveal(me, id, opened)).value).toBe('shed key');
  });

  it('lets custodians seal the place to keys that joined later, never replacing a copy (R5.4)', async () => {
    const w = await world();
    const me = await w.person('acct_me', 'Me');
    const wife = await w.person('acct_wife', 'Wife');
    const def = placeDefinition({ lat_e6: 41878100, lon_e6: -87629800, radius_m: 250 });
    const procedure = { format: 'notjustme-procedure/1', id: 'home', require: { person: 'wife' }, place: { strength: 'weak', who: 'requester', weak: weakPlace(def) } };
    const { id } = await w.createSecret(me, { wife }, { procedure, value: 'v', place: def });
    const { digest, seals } = (await me.call('GET', `/api/v1/secrets/${id}`)).body.place;
    // Wife adds a second key; it has no copy until a custodian who can open the place seals one.
    const added = generateKeyPair();
    const key = (await wife.call('POST', '/api/v1/me/keys', { body: { public_key: bytesToHex(added.publicKey), label: 'tablet', backup_eligible: true, backup_state: true } })).body;
    expect(seals[key.key_id]).toBeUndefined();
    const sealed = sealPlace(added.publicKey, def, { secret: id });
    const path = `/api/v1/secrets/${id}/place-seals`;
    expect((await me.call('POST', path, { body: { digest: 'f'.repeat(64), seals: { [key.key_id]: sealed } } })).body.code).toBe('stale_place');
    expect((await me.call('POST', path, { body: { digest, seals: { [key.key_id]: sealed } } })).body.seals[key.key_id]).toBe(sealed);
    expect(openPlace(added.secretKey, sealed, { secret: id, weak: procedure.place.weak })).toEqual(def);
    // A copy is never replaced by someone else; its key's holder may drop it to have it sealed again.
    const wrong = sealPlace(added.publicKey, placeDefinition({ lat_e6: 0, lon_e6: 0, radius_m: 250 }), { secret: id, weak: procedure.place.weak });
    expect((await me.call('POST', path, { body: { digest, seals: { [key.key_id]: wrong } } })).body.seals[key.key_id]).toBe(sealed);
    expect((await me.call('POST', path, { body: { digest, drop: [key.key_id] } })).body.code).toBe('not_your_key');
    expect((await wife.call('POST', path, { body: { digest, drop: [key.key_id] } })).body.seals[key.key_id]).toBeUndefined();
    const audit = (await me.call('GET', `/api/v1/secrets/${id}/audit`)).body.entries;
    expect(audit.filter((e) => e.kind === 'place.sealed').length).toBe(2);
  });

  it('releases the place share only through its anchor, after a fresh code from the right person', async () => {
    const w = await world();
    const me = await w.person('acct_me', 'Me');
    const wife = await w.person('acct_wife', 'Wife');
    const id = (await me.call('POST', '/api/v1/secrets', { body: { label: 'Deed box', person: 'me' } })).body.id;
    const invite = await me.call('POST', `/api/v1/secrets/${id}/invites`, { body: { person: 'wife', name: 'Wife' } });
    await wife.call('POST', '/api/v1/invites/accept', { body: { secret: id, code: invite.body.code } });

    // The anchor: another device on the owner's account, with its own key.
    const device = await w.dba.device('acct_me');
    const leaf = generateKeyPair();
    const anchor = { account: 'acct_me', device, leaf, call: (...args) => w.call(device, ...args) };
    const key = (await anchor.call('POST', '/api/v1/me/keys', { body: { public_key: bytesToHex(leaf.publicKey), label: 'anchor-parents' } })).body;
    expect((await me.call('POST', `/api/v1/secrets/${id}/anchors`, { body: { anchor: 'parents', name: "Parents' house", key_id: key.key_id } })).body.code).toBe('bad_key');
    const paired = await anchor.call('POST', `/api/v1/secrets/${id}/anchors`, { body: { anchor: 'parents', name: "Parents' house", key_id: key.key_id } });
    expect(paired.body.anchors).toEqual([{ id: 'parents', name: "Parents' house", mine: true }]);

    const procedure = { format: 'notjustme-procedure/1', id: 'deed', require: { person: 'wife' }, place: { strength: 'witnessed', anchor: 'parents', who: 'requester' } };
    const committed = await w.commitVersion(me, 'me', `/api/v1/secrets/${id}/versions`, { id, version: 1, procedure, value: utf8ToBytes('deed 7') });
    expect(committed.status, JSON.stringify(committed.body)).toBe(200);
    // The owner's person share does not go to the anchor's key, and the place share goes only there.
    const shares = (await me.call('GET', `/api/v1/secrets/${id}`)).body.my_shares;
    expect(shares.every((s) => s.key_id !== key.key_id)).toBe(true);

    const opened = await w.openRequest(me, id);
    const { digest } = opened.body;
    await w.approve(wife, id, digest);
    expect((await me.call('GET', `/api/v1/secrets/${id}/requests/${digest}`)).body.failures).toContainEqual(expect.objectContaining({ requirement: 'place' }));

    // The anchor shows a code; the owner types it on their phone.
    const state = newPresenceState();
    const code = newCode();
    recordShown(state, { code, request: digest, shown_at: w.now() });
    w.tick(10000);
    expect((await w.statement(me, id, digest, { typ: 'notjustme-presence/1', person: 'me', anchor: 'parents', code: code.toLowerCase() })).status).toBe(200);
    // A wrong code from the wife, and a guess, do not count.
    await w.statement(wife, id, digest, { typ: 'notjustme-presence/1', person: 'wife', anchor: 'parents', code: 'ZZZZ2222' });

    // The anchor reads the request, checks the codes itself, and releases its share.
    const view = (await anchor.call('GET', `/api/v1/secrets/${id}/requests/${digest}`)).body;
    for (const a of view.answers.filter((x) => x.typ === 'notjustme-presence/1')) acceptPresence(state, { ...a, request: digest }, { anchor: 'parents', now: w.now() });
    expect(everyonePresent(state, digest, mustBePresent(procedure.place, { requester: view.request.requester, approved: view.approved }))).toBe(true);
    const share = view.my_shares.find((s) => s.holder === 'place:parents');
    const wrapped = { [share.path]: rewrapForRequest({ secret: id, version: 1, share, secretKey: leaf.secretKey, ephemeralKey: view.request.ephemeral_key, digest }) };
    // Only the anchor device may release it.
    expect((await w.statement(me, id, digest, { typ: 'notjustme-release/1', holder: 'place:parents', wrapped })).body.code).toBe('not_your_share');
    expect((await w.statement(anchor, id, digest, { typ: 'notjustme-release/1', holder: 'place:parents', wrapped })).body.state).toBe('ready');
    expect((await w.reveal(me, id, opened)).value).toBe('deed 7');

    // A change is re-shared: the anchor contributes its share as it would release it (L2).
    const stricter = { ...procedure, wait: { min_seconds: 3600, veto: 'any_custodian' } };
    const change = await w.proposeChange(me, id, stricter);
    expect(change.status, JSON.stringify(change.body)).toBe(200);
    await w.approve(wife, id, change.body.digest);
    const again = newCode();
    recordShown(state, { code: again, request: change.body.digest, shown_at: w.now() });
    await w.statement(me, id, change.body.digest, { typ: 'notjustme-presence/1', person: 'me', anchor: 'parents', code: again });
    // Until the anchor contributes, there is no proof of the place.
    expect((await w.reshare(me, id, change)).body.details.failures).toContainEqual(expect.objectContaining({ requirement: 'place' }));
    const seen = (await anchor.call('GET', `/api/v1/secrets/${id}/requests/${change.body.digest}`)).body;
    expect(seen.reshare).toBe(true);
    const keys = (await anchor.call('GET', `/api/v1/secrets/${id}/keys`)).body;
    const placeShare = seen.my_shares.find((s) => s.holder === 'place:parents');
    const contributions = [contribute({ secret: id, version: 2, from: placeShare.path, share: openShare(leaf.secretKey, placeShare, { secret: id, version: 1 }), procedure: stricter, keys })];
    expect((await w.statement(me, id, change.body.digest, { typ: 'notjustme-contribution/1', holder: 'place:parents', contributions })).body.code).toBe('not_your_share');
    expect((await w.statement(anchor, id, change.body.digest, { typ: 'notjustme-contribution/1', holder: 'place:parents', contributions })).status).toBe(200);
    const applied = await w.reshare(me, id, change);
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    expect(applied.body.procedure).toEqual(stricter);
  });

  it("releases under a dead man's switch only after the owner's silence, and a check-in stops it (W3)", async () => {
    const w = await world();
    const me = await w.person('acct_me', 'Me');
    const wife = await w.person('acct_wife', 'Wife');
    const brother = await w.person('acct_brother', 'Brother');
    const dead = { format: 'notjustme-procedure/1', id: 'if-gone', require: { person: 'brother' }, liveness: { person: 'me', after_days: 30 } };
    const { id, committed } = await w.createSecret(me, { wife, brother }, { procedure: dead, value: 'will is in the desk' });
    expect(committed.body.description.join(' ')).toMatch(/Only if Me has not checked in for 30 days/);

    // Devices' DBA credentials last a day, so after a month everyone signs in again.
    const fresh = async (p) => {
      const device = await w.dba.device(p.account);
      return { ...p, device, call: (...args) => w.call(device, ...args) };
    };
    let people = { me, wife, brother };
    const later = async (days) => {
      w.tick(days * 86400e3);
      people = Object.fromEntries(await Promise.all(Object.entries(people).map(async ([k, p]) => [k, await fresh(p)])));
    };
    const ask = async () => {
      const { wife, brother } = people;
      const opened = await w.openRequest(wife, id, { purpose: 'Me has been missing' });
      await w.approve(brother, id, opened.body.digest);
      return opened;
    };
    // The owner was here when the secret was made.
    const early = await ask();
    expect((await w.reveal(wife, id, early)).released.body.details.failures).toContainEqual(expect.objectContaining({ requirement: 'liveness', code: 'checked_in' }));
    await wife.call('POST', `/api/v1/secrets/${id}/requests/${early.body.digest}/cancel`);

    // 31 days of silence; then the owner checks in during the request, which stops it.
    await later(31);
    const second = await ask();
    const before = (await people.wife.call('GET', `/api/v1/secrets/${id}/requests/${second.body.digest}`)).body;
    expect(before.state, JSON.stringify(before.failures)).toBe('ready');
    expect((await people.me.call('POST', `/api/v1/secrets/${id}/checkin`)).body.checked_in_at).toBeTruthy();
    expect((await w.reveal(people.wife, id, second)).released.body.code).toBe('not_ready');
    await people.wife.call('POST', `/api/v1/secrets/${id}/requests/${second.body.digest}/cancel`);

    // Another 31 days of silence: the switch fires.
    await later(31);
    const third = await ask();
    expect((await w.reveal(people.wife, id, third)).value).toBe('will is in the desk');
  });
});
