// The phase 3 exit procedure (STATUS W4), end to end through the vault, the time witness and an
// anchor, with refusals that name the failed requirement (R2.8): any two of three people, weekdays
// 9:00–17:00 in Chicago kept by the witness, and the requester seen at the parents' house.
import { describe, expect, it } from 'vitest';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { fakeDba } from '../../test-utils/fake-dba.js';
import { vaultClient } from '../../test-utils/vault-client.js';
import { localWitness } from '../../test-utils/witness.js';
import { generateKeyPair } from '../../packages/core/src/hpke.js';
import { rewrapForRequest } from '../../packages/core/src/vault-crypto.js';
import { acceptPresence, everyonePresent, mustBePresent, newCode, newPresenceState, recordShown } from '../../packages/core/src/presence.js';
import { verifierFor } from '../auth.js';
import { handle } from '../router.js';
import { MemoryStorage } from './memory-storage.js';
import { PersonRecord } from './person.js';
import { SecretRecord } from './secret.js';
import { vaultKey } from './vault-key.js';

const env = { ENVIRONMENT: 'production', DBA_ISSUER: 'https://dba.test', VAULT_HPKE_SECRET: '42'.repeat(32) };
const procedure = {
  format: 'notjustme-procedure/1', id: 'owner-example', label: "Parents' house, office hours",
  require: { threshold: 2, of: [{ person: 'me' }, { person: 'wife' }, { person: 'brother' }] },
  time: { witness: 'clock', tz: 'America/Chicago', windows: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '09:00', to: '17:00' }] },
  place: { strength: 'witnessed', anchor: 'parents', who: 'requester' },
};

describe("the owner's example procedure (W4)", () => {
  it('refuses with the failed requirement named, then reveals when every condition holds', async () => {
    let clock = Date.parse('2026-12-07T13:00:00Z'); // Monday 07:00 in Chicago
    const seconds = () => Math.floor(clock / 1000);
    const dba = await fakeDba({ now: seconds });
    const verifier = verifierFor(env, { fetch: dba.fetch, now: seconds });
    const witness = localWitness({ verifier, now: () => clock });
    const stores = new Map();
    const store = (key) => stores.get(key) || stores.set(key, new MemoryStorage()).get(key);
    const vault = vaultKey(env);
    const deps = {
      secret: (id) => new SecretRecord(store(`s:${id}`), { now: () => clock, audience: 'notjustme.us', vault, witness: witness.client }),
      person: (account) => new PersonRecord(store(`p:${account}`)),
      vault,
      witness: witness.client,
    };
    const w = vaultClient({ dba, origin: 'https://notjustme.us', transport: (request) => handle(request, env, { verifier, deps }), audience: 'notjustme.us', now: seconds });
    const me = await w.person('acct_me', 'Ann');
    const wife = await w.person('acct_wife', 'Beth');
    const brother = await w.person('acct_brother', 'Carl');

    // Ann creates the secret, invites Beth and Carl, and pairs the tablet at her parents' house.
    const id = (await me.call('POST', '/api/v1/secrets', { body: { label: 'Safe deposit box', person: 'me' } })).body.id;
    for (const [person, who] of [['wife', wife], ['brother', brother]]) {
      const invite = await me.call('POST', `/api/v1/secrets/${id}/invites`, { body: { person, name: person === 'wife' ? 'Beth' : 'Carl' } });
      await who.call('POST', '/api/v1/invites/accept', { body: { secret: id, code: invite.body.code } });
    }
    const tabletDevice = await dba.device('acct_me');
    const tabletKey = generateKeyPair();
    const tablet = { device: tabletDevice, call: (...args) => w.call(tabletDevice, ...args) };
    const key = (await tablet.call('POST', '/api/v1/me/keys', { body: { public_key: bytesToHex(tabletKey.publicKey), label: 'anchor-parents' } })).body;
    await tablet.call('POST', `/api/v1/secrets/${id}/anchors`, { body: { anchor: 'parents', name: "Parents' house", key_id: key.key_id } });
    const committed = await w.commitVersion(me, 'me', `/api/v1/secrets/${id}/versions`, { id, version: 1, procedure, value: utf8ToBytes('Box 1142, key in the blue tin') });
    expect(committed.status, JSON.stringify(committed.body)).toBe(200);
    expect(committed.body.description.join(' ')).toMatch(/any 2 of Ann, Beth and Carl.*Mon–Fri, 09:00–17:00.*Parents|parents/s);

    const failures = async (digest) => (await me.call('GET', `/api/v1/secrets/${id}/requests/${digest}`)).body.failures.map((f) => f.requirement);
    const opened = await w.openRequest(me, id, { purpose: 'Get the will out of the box' });
    const { digest } = opened.body;

    // 07:00: too early, nobody has approved, and Ann is not at the house.
    expect(await failures(digest)).toEqual(expect.arrayContaining(['time', 'people', 'place']));
    const refused = await w.reveal(me, id, opened);
    expect(refused.released.status).toBe(409);
    expect(refused.released.body.details.failures.map((f) => f.requirement)).toEqual(expect.arrayContaining(['time', 'people', 'place']));

    // 09:30: Beth approves inside the window. Ann's own approval would not count (P1), so Carl's is
    // needed too; then only the place is missing.
    clock = Date.parse('2026-12-07T15:30:00Z');
    await w.approve(wife, id, digest);
    expect(await failures(digest)).toEqual(expect.arrayContaining(['people', 'place']));
    await w.approve(brother, id, digest);
    expect(await failures(digest)).toEqual(['place']);
    expect((await w.reveal(me, id, opened)).released.body.details.failures).toEqual([expect.objectContaining({ requirement: 'place', code: 'not_at_place' })]);

    // At the house: the tablet shows a code, Ann types it, and the tablet releases its share.
    const state = newPresenceState();
    const code = newCode();
    recordShown(state, { code, request: digest, shown_at: clock });
    clock += 8000;
    await w.statement(me, id, digest, { typ: 'notjustme-presence/1', person: 'me', anchor: 'parents', code });
    const seen = (await tablet.call('GET', `/api/v1/secrets/${id}/requests/${digest}`)).body;
    for (const a of seen.answers.filter((x) => x.typ === 'notjustme-presence/1')) acceptPresence(state, { ...a, request: digest }, { anchor: 'parents', now: clock });
    expect(everyonePresent(state, digest, mustBePresent(procedure.place, { requester: 'me', approved: seen.approved }))).toBe(true);
    const share = seen.my_shares.find((s) => s.holder === 'place:parents');
    const wrapped = { [share.path]: rewrapForRequest({ secret: id, version: 1, share, secretKey: tabletKey.secretKey, ephemeralKey: seen.request.ephemeral_key, digest }) };
    expect((await w.statement(tablet, id, digest, { typ: 'notjustme-release/1', holder: 'place:parents', wrapped })).body.state).toBe('ready');

    // The vault's, the witness's and the tablet's shares, and Beth's and Carl's.
    const { released, value } = await w.reveal(me, id, opened);
    expect(value).toBe('Box 1142, key in the blue tin');
    expect(released.body.releases.map((r) => r.holder).sort()).toEqual(['person:brother', 'person:wife', 'place:parents', 'time:clock', 'vault']);
    expect((await w.rekey(me, id, digest, { procedure, value: utf8ToBytes('Box 1142, key in the blue tin'), version: 2 })).status).toBe(200);
  });
});
