/** Real signed webhook and device statements, through the vault and optional independent witness. */
import { describe, expect, it } from 'vitest';
import { bytesToHex } from '@noble/hashes/utils.js';
import { DAY_MS, MINUTE_MS, digestOf, generateKeyPair, requestDigest } from '../../packages/core/index.js';
import { BODY, CALLBACK, GATE, ISSUER, gateWorld as fixture, procedure, signedVersion } from '../../test-utils/gate-world.js';

describe('procedure-only DBA gate (K4)', () => {
  it('opens a no-value request bound to the exact signed action and never reuses its approvals', async () => {
    const f = await fixture();
    expect(f.keys.public_jwk).not.toHaveProperty('d');
    const stored = await f.w.deps.secret(f.id).version(1);
    expect(stored.shares).toEqual([]);
    expect(stored).not.toHaveProperty('ciphertext');
    const digest = await f.open();
    const first = await f.view(digest);
    expect(first).toMatchObject({ state: 'open', my_shares: [], gate: { body_sha256: BODY, method: 'POST', origin: 'https://deploy.example' } });
    expect(first.request).not.toHaveProperty('ephemeral_key');
    expect(JSON.stringify(first)).not.toContain(CALLBACK);
    const { aud, account, gate, request, entry, exp, device, action, audience, resource, http } = f.event;
    expect(first.request.target).toBe(digestOf({ iss: ISSUER, aud, account, gate, request, entry, exp, device: device.id, action, audience, resource, ...http }));
    expect(requestDigest(first.request)).toBe(digest);
    expect((await f.send()).status).toBe(202);
    expect(await f.requests()).toHaveLength(1);
    const changed = { ...http, body_sha256: 'B'.repeat(43) };
    expect((await f.send({ http: changed })).body).toEqual({ decision: 'deny' });
    expect((await f.send({ http: changed, request: 'gtr_BCDEFGHIJKLMNOPQ' })).status).toBe(202);
    const second = (await f.requests()).find((row) => row.digest !== digest).digest;
    expect((await f.view(second)).request.target).not.toBe(first.request.target);
    expect((await f.answer(digest)).status).toBe(200);
    expect((await f.view(second)).state).toBe('open');
    expect((await f.release(second)).body.code).toBe('not_ready');
    expect((await f.release(digest)).body).toEqual({ decision: 'allow', digest, kind: 'gate' });
    await f.deliver(503);
    await f.deliver();
    expect(f.deliveries).toHaveLength(1);
    await f.w.later(MINUTE_MS);
    await f.deliver();
    expect(f.deliveries).toHaveLength(2);
    expect(f.deliveries.at(-1)).toMatchObject({ gate, request, entry, decision: 'allow' });
    await f.deliver();
    expect(f.deliveries).toHaveLength(2);
  });

  it('requires the issuer signature, exact webhook and callback, bound action and fail-closed timeout', async () => {
    const f = await fixture();
    expect((await f.sendJws('broken')).status).toBe(400);
    expect((await f.send({ iss: 'https://other.example' })).status).toBe(403);
    expect((await f.send({ aud: `${f.event.aud}/other` })).status).toBe(403);
    expect((await f.send({ callback: 'https://other.example/api/v1/gate-links/copy/callback' })).status).toBe(400);
    expect((await f.send({ http: undefined })).status).toBe(400);
    expect((await f.send({ account: 'acct_wrong' })).body).toEqual({ decision: 'deny' });
    expect((await f.send({ on_timeout: 'allow' })).body).toEqual({ decision: 'deny' });
    expect(await f.requests()).toHaveLength(0);
    expect((await f.send({ type: 'gate.test' })).body).toEqual({ decision: 'allow' });
    for (const kind of ['gate', 'reveal', 'drill']) {
      const response = await f.w.p.me.call('POST', `${f.path}/requests`, { body: { kind, purpose: 'Normal API request', ephemeral_key: bytesToHex(generateKeyPair().publicKey) } });
      expect(response.body.code).toBe('bad_kind');
    }
  });

  it.each(['denied', 'vetoed', 'cancelled', 'expired'])('sends deny for a %s gate', async (state) => {
    const f = await fixture({ ...procedure, wait: { min_seconds: 60, veto: 'any_custodian' } });
    const digest = await f.open();
    if (state === 'denied') expect((await f.answer(digest, 'deny')).status).toBe(200);
    if (state === 'vetoed') expect((await f.w.statement(f.w.p.wife, f.id, digest, { typ: 'notjustme-veto/1', person: 'wife' })).status).toBe(200);
    if (state === 'cancelled') expect((await f.w.p.me.call('POST', `${f.path}/requests/${digest}/cancel`)).status).toBe(200);
    if (state === 'expired') await f.w.later(3 * DAY_MS + MINUTE_MS);
    expect((await f.view(digest)).state).toBe(state);
    await f.deliver();
    expect(f.deliveries).toEqual([expect.objectContaining({ request: f.event.request, decision: 'deny' })]);
  });

  it('takes a redirect for no delivery, and tries again', async () => {
    const f = await fixture();
    const digest = await f.open();
    await f.answer(digest);
    await f.release(digest);
    await f.deliver(302);
    await f.w.later(MINUTE_MS);
    await f.deliver();
    await f.deliver();
    expect(f.deliveries).toHaveLength(2);
  });

  it('stops at the issuer deadline and never sends a late allow', async () => {
    const f = await fixture();
    expect((await f.send({ exp: f.w.now() + 1 })).status).toBe(202);
    const [{ digest }] = await f.requests();
    expect((await f.answer(digest)).status).toBe(200);
    await f.w.later(MINUTE_MS);
    expect((await f.view(digest)).state).toBe('expired');
    expect((await f.release(digest)).body.code).toBe('not_ready');
    await f.deliver();
    expect(f.deliveries).toEqual([]);
  });

  it('gets an independent witness decision without a witness share', async () => {
    const f = await fixture({ ...procedure, time: { witness: 'clock', tz: 'America/Chicago', not_before: '2026-12-01T00:00:00Z' } });
    const digest = await f.open();
    expect((await f.view(digest)).witness.id).toBe('clock');
    expect((await f.answer(digest)).status).toBe(200);
    f.w.witness.setDown(true);
    expect((await f.release(digest)).body.code).toBe('witness_unavailable');
    expect((await f.view(digest)).state).toBe('ready');
    f.w.witness.setDown(false);
    expect((await f.release(digest)).body.decision).toBe('allow');
    expect((await f.w.deps.secret(f.id).loadRequest(digest)).witness_release.wrapped).toBeNull();
    await f.deliver();
    expect(f.deliveries[0].decision).toBe('allow');
  });

  it('uses the normal change classifier and keeps the gate ID fixed', async () => {
    const initial = { ...procedure, require: { all: [{ person: 'wife' }, { person: 'brother' }] } };
    const f = await fixture(initial);
    const { me, wife, brother } = f.w.p;
    const opened = await me.call('POST', `${f.path}/requests`, { body: { kind: 'change', purpose: 'Remove a required approver', proposal: procedure, ephemeral_key: bytesToHex(generateKeyPair().publicKey) } });
    expect(opened.body).toMatchObject({ reshare: false, proposal: { class: 'weakening' } });
    const { digest } = opened.body;
    for (const [who, person] of [[wife, 'wife'], [brother, 'brother']]) expect((await f.w.statement(who, f.id, digest, { typ: 'notjustme-answer/1', person, answer: 'approve' })).status).toBe(200);
    const apply = async (gate) => {
      const statement = await signedVersion(f.w, f.path, f.id, procedure, 2, gate);
      return f.w.p.me.call('POST', `${f.path}/requests/${digest}/reshare`, { body: { statement }, statement });
    };
    expect((await apply(GATE)).body.code).toBe('not_ready');
    await f.w.later(opened.body.proposal.wait_seconds * 1000);
    expect((await apply('gate_BCDEFGHIJKLMNOPQ')).body.code).toBe('bad_statement');
    expect((await apply(GATE)).body).toMatchObject({ version: 2, procedure, my_shares: [] });
    expect((await f.w.deps.secret(f.id).version(2)).gate).toBe(GATE);
  });
});
