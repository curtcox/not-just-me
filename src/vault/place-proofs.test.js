/** Proofs of place for approval gates (spec/anchors.md §6): an anchor without a share, and what the service learns. */
import { describe, expect, it } from 'vitest';
import { bytesToHex } from '@noble/hashes/utils.js';
import { MINUTE_MS, generateKeyPair } from '../../packages/core/index.js';
import { decodeJws, verifyJws } from '../../vendor/dba-verify/src/index.js';
import { gateWorld, procedure } from '../../test-utils/gate-world.js';

const PROOF = 'notjustme-place-proof/1';
const at = (place) => ({ ...procedure, place: { strength: 'witnessed', anchor: 'office', who: 'requester', ...place } });

/** Pairs an anchor on another of Me's devices, and gives Me a phone apart from the device that asks. */
const anchored = (name = 'office', senses = false) => async (w, id) => {
  const on = async () => {
    const device = await w.dba.device('acct_me');
    return { account: 'acct_me', device, call: (...args) => w.call(device, ...args) };
  };
  const anchor = await on();
  const key = (await anchor.call('POST', '/api/v1/me/keys', { body: { public_key: bytesToHex(generateKeyPair().publicKey), label: `anchor-${name}` } })).body;
  const paired = await anchor.call('POST', `/api/v1/secrets/${id}/anchors`, { body: { anchor: name, name: 'The office', key_id: key.key_id, ...(senses ? { senses } : {}) } });
  expect(paired.status, JSON.stringify(paired.body)).toBe(200);
  return { anchor, phone: await on() };
};

async function place(selected, senses) {
  const f = await gateWorld(at(selected), anchored('office', senses));
  const { anchor, phone } = f.prepared;
  /** A person's own statement at the anchor; returns its jti. */
  const answer = async (who, person, digest, fields = { typ: 'notjustme-presence/1', code: 'ABCD2345' }) => {
    const out = await f.w.statement(who, f.id, digest, { person, anchor: 'office', ...fields });
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    return (await f.w.deps.secret(f.id).loadRequest(digest)).statements.at(-1).payload.jti;
  };
  const prove = (digest, seen, fields = {}) => f.w.statement(fields.from || anchor, f.id, digest, { typ: PROOF, person: 'me', anchor: 'office', method: 'code', seen, ...fields.claims });
  return { ...f, anchor, phone, seen: answer, prove };
}

describe('a proof of place for an approval gate', () => {
  it('counts the anchor\'s word without a share, and gives the service signed evidence of the requester\'s phone', async () => {
    const f = await place();
    const digest = await f.open();
    expect((await f.answer(digest)).body).toMatchObject({ state: 'open', my_shares: [], failures: [expect.objectContaining({ requirement: 'place' })] });
    const jti = await f.seen(f.phone, 'me', digest);
    // The person's own word is not enough.
    expect((await f.view(digest)).state).toBe('open');
    expect((await f.prove(digest, jti)).body).toMatchObject({ state: 'ready', place_proofs: { me: f.w.now() + 600 } });
    expect((await f.release(digest)).body.decision).toBe('allow');
    await f.deliver();
    const [answer] = f.deliveries;
    expect(answer).toMatchObject({ decision: 'allow', request: f.event.request });
    expect(answer.evidence).toHaveLength(1);
    expect(await verifyJws(answer.evidence[0], f.keys.public_jwk)).toBeTruthy();
    const { header, payload } = decodeJws(answer.evidence[0]);
    expect(header).toMatchObject({ typ: 'dba-gate-evidence+jwt', alg: 'ES256' });
    // Exactly the claims DBA allows: no name, code, coordinates or other device.
    expect(payload).toEqual({ kind: 'place.office', sub: f.phone.device.id, method: 'code', strength: 'low', iat: f.w.now(), exp: f.w.now() + 1200, req: f.event.request });
  });

  it('takes only the paired anchor\'s word, about that person\'s own answer there, once', async () => {
    const f = await place();
    const digest = await f.open();
    const jti = await f.seen(f.phone, 'me', digest);
    const refused = async (...args) => (await f.prove(digest, ...args)).body.code;
    expect(await refused(jti, { from: f.phone })).toBe('forbidden');
    expect(await refused(jti, { from: f.w.p.wife })).toBe('forbidden');
    expect(await refused(jti, { claims: { person: 'wife' } })).toBe('bad_statement');
    expect(await refused(jti, { claims: { anchor: 'shed' } })).toBe('bad_statement');
    expect(await refused(jti, { claims: { method: 'camera-sound' } })).toBe('bad_statement');
    expect(await refused('made-up')).toBe('bad_statement');
    expect((await f.prove(digest, jti)).status).toBe(200);
    expect(await refused(jti)).toBe('bad_statement');
  });

  it('stops counting after ten minutes, until the person is seen again', async () => {
    const f = await place();
    const digest = await f.open();
    await f.prove(digest, await f.seen(f.phone, 'me', digest));
    expect((await f.answer(digest)).body.state).toBe('ready');
    await f.w.later(10 * MINUTE_MS);
    expect(await f.view(digest)).toMatchObject({ state: 'open', place_proofs: {} });
    expect((await f.release(digest)).body.code).toBe('not_ready');
    const [anchor, phone] = [f.anchor, f.phone];
    expect((await f.prove(digest, await f.seen(phone, 'me', digest), { from: anchor })).body.state).toBe('ready');
  });

  it('sends the answer without evidence once the evidence has run out', async () => {
    const f = await place();
    const digest = await f.open();
    await f.answer(digest);
    await f.prove(digest, await f.seen(f.phone, 'me', digest));
    await f.release(digest);
    await f.deliver(503);
    await f.w.later(20 * MINUTE_MS);
    await f.deliver();
    expect(f.deliveries.map((d) => !!d.evidence)).toEqual([true, false]);
    expect(f.deliveries[1].decision).toBe('allow');
  });

  it('says medium for a phone that was seen and heard, and refuses a typed code there', async () => {
    const f = await place({ strength: 'sensed' }, true);
    const digest = await f.open();
    await f.answer(digest);
    const code = await f.seen(f.phone, 'me', digest);
    expect((await f.prove(digest, code)).body.code).toBe('bad_statement');
    const jti = await f.seen(f.phone, 'me', digest, { typ: 'notjustme-sensed/1', nonce: 'A'.repeat(22) });
    expect((await f.prove(digest, jti, { claims: { method: 'camera-sound' } })).body.state).toBe('ready');
    await f.release(digest);
    await f.deliver();
    expect(decodeJws(f.deliveries[0].evidence[0]).payload).toMatchObject({ kind: 'place.office', method: 'camera-sound', strength: 'medium' });
  });

  it('asks for everyone who must be there, and tells the service nothing of the others\' devices', async () => {
    const f = await place({ who: 'each_approver' });
    const digest = await f.open();
    await f.prove(digest, await f.seen(f.phone, 'me', digest));
    expect((await f.answer(digest)).body.state).toBe('open');
    const jti = await f.seen(f.w.p.wife, 'wife', digest);
    expect((await f.prove(digest, jti, { claims: { person: 'wife' } })).body.state).toBe('ready');
    const together = await place({ who: 'everyone' });
    const both = await together.open();
    await together.answer(both);
    await together.prove(both, await together.seen(together.w.p.wife, 'wife', both), { claims: { person: 'wife' } });
    expect((await together.view(both)).state).toBe('open');
    await together.prove(both, await together.seen(together.phone, 'me', both));
    await together.release(both);
    await together.deliver();
    expect(together.deliveries[0].evidence.map((e) => decodeJws(e).payload.sub)).toEqual([together.phone.device.id]);
  });

  it('names the place with the longest id an anchor can have, within what DBA takes', async () => {
    const longest = 'o'.repeat(57);
    const f = await gateWorld(at({ anchor: longest }), anchored(longest));
    expect((await f.w.p.me.call('GET', f.path)).body.procedure.place.anchor).toBe(longest);
    expect(`place.${longest}`.length).toBeLessThanOrEqual(64);
    await expect(gateWorld(at({ anchor: `${longest}o` }), anchored(`${longest}o`))).rejects.toThrow('bad_key');
  });

  it('takes no such proof for a secret whose anchor holds a share', async () => {
    const f = await place();
    const { id } = f.w;
    const opened = await f.w.openRequest(f.w.p.me, id);
    expect((await f.w.statement(f.anchor, id, opened.body.digest, { typ: PROOF, person: 'me', anchor: 'office', method: 'code', seen: 'x' })).body.code).toBe('bad_statement');
  });
});
