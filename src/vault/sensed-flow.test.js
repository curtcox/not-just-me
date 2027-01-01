// A place whose anchor must see and hear the phone (spec/anchors.md §5), through the router: what the
// vault keeps and shows, and that the anchor's release still needs its own check.
import { describe, expect, it } from 'vitest';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { fakeDba } from '../../test-utils/fake-dba.js';
import { vaultClient } from '../../test-utils/vault-client.js';
import { localWitness } from '../../test-utils/witness.js';
import { decideCheck, generateKeyPair, responseText, rewrapForRequest, soundOf, soundSamples, startCheck } from '../../packages/core/index.js';
import { verifierFor } from '../auth.js';
import { handle } from '../router.js';
import { MemoryStorage } from './memory-storage.js';
import { PersonRecord } from './person.js';
import { SecretRecord } from './secret.js';
import { vaultKey } from './vault-key.js';

const now = Date.parse('2027-01-05T16:00:00Z');
const RATE = 16000;

async function world({ place_sensors }) {
  const env = { ENVIRONMENT: 'production', DBA_ISSUER: 'https://dba.test', VAULT_HPKE_SECRET: '42'.repeat(32), ...(place_sensors ? { PLACE_SENSORS: 'on' } : {}) };
  const seconds = () => Math.floor(now / 1000);
  const dba = await fakeDba({ now: seconds });
  const verifier = verifierFor(env, { fetch: dba.fetch, now: seconds });
  const stores = new Map();
  const store = (key) => stores.get(key) || stores.set(key, new MemoryStorage()).get(key);
  const vault = vaultKey(env);
  const witness = localWitness({ verifier, now: () => now });
  const deps = {
    secret: (id) => new SecretRecord(store(`s:${id}`), { now: () => now, audience: 'notjustme.us', vault, witness: witness.client, place_sensors }),
    person: (account) => new PersonRecord(store(`p:${account}`)), vault, witness: witness.client,
  };
  return { dba, ...vaultClient({ dba, origin: 'https://notjustme.us', transport: (request) => handle(request, env, { verifier, deps }), audience: 'notjustme.us', now: seconds }) };
}

/** A secret of Me's, approved by Wife, with an anchor on another of Me's devices. */
async function withAnchor(w) {
  const me = await w.person('acct_me', 'Me');
  const wife = await w.person('acct_wife', 'Wife');
  const { body: { id } } = await me.call('POST', '/api/v1/secrets', { body: { label: 'Deed', person: 'me' } });
  const invite = await me.call('POST', `/api/v1/secrets/${id}/invites`, { body: { person: 'wife', name: 'Wife' } });
  await wife.call('POST', '/api/v1/invites/accept', { body: { secret: id, code: invite.body.code } });
  const device = await w.dba.device('acct_me');
  const leaf = generateKeyPair();
  const anchor = { account: 'acct_me', device, leaf, call: (...args) => w.call(device, ...args) };
  const key = (await anchor.call('POST', '/api/v1/me/keys', { body: { public_key: bytesToHex(leaf.publicKey), label: 'anchor-parents' } })).body;
  const pair = (senses) => anchor.call('POST', `/api/v1/secrets/${id}/anchors`, { body: { anchor: 'parents', name: "Parents' house", key_id: key.key_id, ...(senses === undefined ? {} : { senses }) } });
  return { id, me, wife, anchor, leaf, pair };
}
const procedure = { format: 'notjustme-procedure/1', id: 'deed', require: { person: 'wife' }, place: { strength: 'sensed', anchor: 'parents', who: 'requester' } };
const commit = (w, { id, me }) => w.commitVersion(me, 'me', `/api/v1/secrets/${id}/versions`, { id, version: 1, procedure, value: utf8ToBytes('deed 7') });

describe('a place seen and heard by its anchor', () => {
  it('is refused where the checks are off, and for an anchor paired without them', async () => {
    const off = await world({ place_sensors: false });
    const there = await withAnchor(off);
    expect((await there.pair(true)).body.code).toBe('bad_anchor');
    const w = await world({ place_sensors: true });
    const plain = await withAnchor(w);
    expect((await plain.pair('yes')).body.code).toBe('bad_anchor');
    expect((await plain.pair()).body.anchors).toEqual([{ id: 'parents', name: "Parents' house", mine: true }]);
    expect((await commit(w, plain)).body.code).toBe('bad_procedure');
  });

  it('releases after the anchor saw and heard the answer, which only its own account can read whole', async () => {
    const w = await world({ place_sensors: true });
    const at = await withAnchor(w);
    const { id, me, wife, anchor, leaf } = at;
    expect((await at.pair(true)).body.anchors).toEqual([{ id: 'parents', name: "Parents' house", mine: true, senses: true }]);
    expect((await commit(w, at)).status).toBe(200);
    const opened = await w.openRequest(me, id);
    const { digest } = opened.body;
    await w.approve(wife, id, digest);

    const check = startCheck({ request: digest, anchor: 'parents', person: 'me', now });
    const answer = { typ: 'notjustme-sensed/1', person: 'me', anchor: 'parents', nonce: check.nonce };
    expect((await w.statement(me, id, digest, { ...answer, nonce: 'short' })).body.code).toBe('bad_statement');
    expect((await w.statement(wife, id, digest, answer)).body.code).toBe('not_you');
    expect((await w.statement(me, id, digest, answer)).status).toBe(200);
    const read = async (who) => (await who.call('GET', `/api/v1/secrets/${id}/requests/${digest}`)).body;
    const view = await read(anchor);
    const { jws } = view.answers.find((a) => a.typ === 'notjustme-sensed/1' && a.nonce === check.nonce);
    expect((await read(wife)).answers.find((a) => a.typ === 'notjustme-sensed/1')).not.toHaveProperty('jws');
    // The statement alone is no proof of the place.
    expect(view.failures).toContainEqual(expect.objectContaining({ requirement: 'place' }));

    const seen = responseText(jws);
    expect(decideCheck(check, { jws, seen, samples: new Float32Array(2 * RATE), rate: RATE, now }).ok).toBe(false);
    expect(decideCheck(check, { jws, seen, samples: soundSamples(soundOf(check.nonce, seen), RATE), rate: RATE, now })).toEqual({ ok: true });
    const share = view.my_shares.find((s) => s.holder === 'place:parents');
    const wrapped = { [share.path]: rewrapForRequest({ secret: id, version: 1, share, secretKey: leaf.secretKey, ephemeralKey: view.request.ephemeral_key, digest }) };
    expect((await w.statement(anchor, id, digest, { typ: 'notjustme-release/1', holder: 'place:parents', wrapped })).body.state).toBe('ready');
    expect((await w.reveal(me, id, opened)).value).toBe('deed 7');
  });
});
