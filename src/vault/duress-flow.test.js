// Duress answers and role hand-off (STATUS PL3, P6, T8, T15), end to end through the router.
import { describe, expect, it } from 'vitest';
import { world } from '../../test-utils/vault-world.js';
import { replacePerson } from '../../packages/core/src/procedure.js';

const DAY = 86400 * 1000;
const people = (...ids) => ids.map((person) => ({ person }));

describe('duress answers', () => {
  it('look like approvals to everyone, hold the request, and alert only the chosen custodians', async () => {
    const w = await world();
    expect((await w.p.wife.call('PUT', '/api/v1/me/pins', { body: { pin: '1234', duress_pin: '1234' } })).body.code).toBe('bad_pin');
    expect((await w.p.wife.call('PUT', '/api/v1/me/pins', { body: { pin: '1234', duress_pin: '9999' } })).status).toBe(200);
    expect((await w.p.wife.call('GET', '/api/v1/me')).body).toMatchObject({ pins_set: true });
    expect(JSON.stringify((await w.p.wife.call('GET', '/api/v1/me')).body)).not.toContain('salt');
    // Changing them needs the current ordinary PIN.
    expect((await w.p.wife.call('PUT', '/api/v1/me/pins', { body: { current: '9999', pin: '1111', duress_pin: '2222' } })).body.code).toBe('wrong_pin');

    const opened = await w.openRequest(w.p.me, w.id, { purpose: 'The tax' });
    const { digest } = opened.body;
    expect((await w.approve(w.p.wife, w.id, digest)).body.code).toBe('pin_required');
    expect((await w.approve(w.p.wife, w.id, digest, { pin: '0000' })).body.code).toBe('wrong_pin');
    expect((await w.approve(w.p.wife, w.id, digest, { pin: '9999' })).status).toBe(200);
    expect((await w.approve(w.p.brother, w.id, digest)).status).toBe(200);

    // The requester sees two approvals and an ordinary wait; nothing says duress.
    const mine = await w.view(digest, 'me');
    expect(mine.state).toBe('open');
    expect(mine.answers.filter((a) => a.typ === 'notjustme-answer/1').map((a) => [a.person, a.answer])).toEqual([['wife', 'approve'], ['brother', 'approve']]);
    expect(mine.failures).toEqual([expect.objectContaining({ requirement: 'wait', code: 'waiting' })]);
    expect(mine.duress).toBeNull();
    expect((await w.view(digest, 'wife')).duress).toBeNull();
    const audit = JSON.stringify((await w.p.me.call('GET', `/api/v1/secrets/${w.id}/audit`)).body);
    // Not the word, a PIN field, or the PIN as a value (bare digits can occur inside random hex).
    expect(audit).not.toMatch(/duress|"9999"|"pin"|x-njm-pin/i);
    expect((await w.p.me.call('POST', `/api/v1/secrets/${w.id}/requests/${digest}/release`)).body.code).toBe('not_ready');

    // Brother was alerted, sees why, and stops it, although this procedure has no veto.
    expect((await w.view(digest, 'brother')).duress).toMatchObject({ person: 'wife' });
    await w.veto('brother', digest);
    expect((await w.view(digest, 'me')).state).toBe('vetoed');
  });

  it('opens as usual once the hold is over, if nobody stops it, and honours the chosen custodians', async () => {
    const w = await world();
    await w.p.wife.call('PUT', '/api/v1/me/pins', { body: { pin: '1234', duress_pin: '9999' } });
    expect((await w.p.wife.call('PUT', `/api/v1/secrets/${w.id}/duress`, { body: { alert: ['wife'] } })).body.code).toBe('bad_alert');
    expect((await w.p.wife.call('PUT', `/api/v1/secrets/${w.id}/duress`, { body: { alert: ['me'] } })).status).toBe(200);

    // Brother asks; Wife's duress approval would alert Me, never the requester.
    const opened = await w.openRequest(w.p.brother, w.id);
    const { digest } = opened.body;
    await w.approve(w.p.wife, w.id, digest, { pin: '9999' });
    await w.approve(w.p.me, w.id, digest);
    expect((await w.view(digest, 'me')).duress).toMatchObject({ person: 'wife' });
    expect((await w.view(digest, 'brother')).duress).toBeNull();
    expect((await w.view(digest, 'brother')).state).toBe('open');

    await w.later(DAY + 1000);
    expect((await w.view(digest, 'brother')).state).toBe('ready');
    expect((await w.reveal(w.p.brother, w.id, opened)).value).toBe('4921');
  });

  it('locks approvals after five wrong PINs', async () => {
    const w = await world();
    await w.p.wife.call('PUT', '/api/v1/me/pins', { body: { pin: '1234', duress_pin: '9999' } });
    const { digest } = (await w.openRequest(w.p.me, w.id)).body;
    for (let i = 0; i < 5; i++) expect((await w.approve(w.p.wife, w.id, digest, { pin: '0000' })).body.code).toBe('wrong_pin');
    expect((await w.approve(w.p.wife, w.id, digest, { pin: '1234' })).body.code).toBe('pin_locked');
  });
});

describe('role hand-off', () => {
  const oneOfTwo = { format: 'notjustme-procedure/1', id: 'main', require: { threshold: 1, of: people('me', 'wife') } };

  it('hands a role to an unnamed custodian for a while, as an announced change, and back again', async () => {
    const w = await world(oneOfTwo);
    const now = Math.floor(Date.parse('2026-12-07T16:00:00Z') / 1000);
    const toBrother = replacePerson(oneOfTwo, 'wife', 'brother');
    const until = now + 14 * 86400;

    expect((await w.proposeChange(w.p.wife, w.id, replacePerson(oneOfTwo, 'wife', 'me'), { handoff: { from: 'wife', to: 'me', until } })).body.code).toBe('two_roles');
    expect((await w.proposeChange(w.p.me, w.id, toBrother, { handoff: { from: 'wife', to: 'brother', until } })).body.code).toBe('not_your_role');
    expect((await w.proposeChange(w.p.wife, w.id, { ...toBrother, require: { threshold: 2, of: people('me', 'brother') } }, { handoff: { from: 'wife', to: 'brother', until } })).body.code).toBe('bad_handoff');
    expect((await w.proposeChange(w.p.wife, w.id, toBrother, { handoff: { from: 'wife', to: 'brother', until: now + 400 * 86400 } })).body.code).toBe('bad_handoff');

    const opened = await w.proposeChange(w.p.wife, w.id, toBrother, { purpose: 'Holiday', handoff: { from: 'wife', to: 'brother', until } });
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    expect(opened.body.request.handoff).toEqual({ from: 'wife', to: 'brother', until });
    // Weakening, so announced and vetoable, but 7 days rather than a removal's 30.
    expect(opened.body.proposal).toMatchObject({ class: 'weakening', wait_seconds: 7 * 86400 });

    await w.approve(w.p.me, w.id, opened.body.digest);
    expect((await w.view(opened.body.digest)).state).toBe('open');
    await w.later(7 * DAY + 1000);
    expect((await w.reshare(w.p.wife, w.id, opened)).status).toBe(200);
    const after = (await w.p.me.call('GET', `/api/v1/secrets/${w.id}`)).body;
    expect(JSON.stringify(after.procedure.require)).toContain('brother');
    expect(JSON.stringify(after.procedure.require)).not.toContain('wife');
    expect(after.handoff).toMatchObject({ from: 'wife', to: 'brother', until });

    // Brother hands it back, which ends the hand-off.
    const back = await w.proposeChange(w.p.brother, w.id, oneOfTwo, { purpose: 'Back from holiday', handoff: { from: 'brother', to: 'wife', until: 0 } });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    await w.approve(w.p.me, w.id, back.body.digest);
    await w.later(7 * DAY + 1000);
    expect((await w.reshare(w.p.brother, w.id, back)).status).toBe(200);
    const restored = (await w.p.me.call('GET', `/api/v1/secrets/${w.id}`)).body;
    expect(restored.procedure.require).toEqual(oneOfTwo.require);
    expect(restored.handoff).toBeNull();
  });
});
