// Rotation and destruction (STATUS L4, R1.6, R1.7): a new value under the same procedure once
// approved as a use; destruction only after an announced 7-day wait anyone can veto, and final.
import { describe, expect, it } from 'vitest';
import { world } from '../../test-utils/vault-world.js';

const DAY = 86400e3;

describe('rotation and destruction', () => {
  it('rotates the value once approved as a use would be, keeping the procedure', async () => {
    const w = await world();
    const opened = await w.openRequest(w.p.me, w.id, { kind: 'rotate', purpose: 'New PIN from the bank' });
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    expect((await w.rotate(w.p.me, w.id, opened, '7777')).body.code).toBe('not_ready');
    for (const who of ['wife', 'brother']) await w.statement(w.p[who], w.id, opened.body.digest, { typ: 'notjustme-answer/1', person: who, answer: 'approve' });
    // It is not a use: nothing is released for it, and no share can be sent to the requester.
    const share = (await w.view(opened.body.digest, 'wife')).my_shares[0];
    expect((await w.statement(w.p.wife, w.id, opened.body.digest, { typ: 'notjustme-release/1', holder: 'person:wife', wrapped: { [share.path]: 'ab' } })).body.code).toBe('no_release');
    expect((await w.reveal(w.p.me, w.id, opened)).released.body.code).toBe('not_a_use');
    const rotated = await w.rotate(w.p.me, w.id, opened, '7777');
    expect(rotated.status, JSON.stringify(rotated.body)).toBe(200);
    expect(rotated.body.version).toBe(2);
    expect((await w.view(opened.body.digest)).state).toBe('released');
    // The new value is the one revealed next.
    const use = await w.openRequest(w.p.wife, w.id);
    await w.approve(w.p.brother, w.id, use.body.digest);
    await w.approve(w.p.me, w.id, use.body.digest);
    expect((await w.reveal(w.p.wife, w.id, use)).value).toBe('7777');
  });

  it('destroys a secret only after an announced 7-day wait that anyone can veto, and for good', async () => {
    const w = await world();
    const first = await w.openRequest(w.p.me, w.id, { kind: 'destroy', purpose: 'We sold the house' });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    await w.statement(w.p.wife, w.id, first.body.digest, { typ: 'notjustme-answer/1', person: 'wife', answer: 'approve' });
    expect((await w.view(first.body.digest)).failures).toContainEqual(expect.objectContaining({ requirement: 'wait' }));
    expect((await w.p.me.call('POST', `/api/v1/secrets/${w.id}/requests/${first.body.digest}/destroy`)).body.code).toBe('not_ready');
    // Brother stops it during the wait.
    await w.later(2 * DAY);
    expect((await w.veto('brother', first.body.digest)).body.state).toBe('vetoed');

    const second = await w.openRequest(w.p.me, w.id, { kind: 'destroy', purpose: 'We really sold it' });
    await w.statement(w.p.wife, w.id, second.body.digest, { typ: 'notjustme-answer/1', person: 'wife', answer: 'approve' });
    await w.later(7 * DAY + 60e3);
    const destroyed = await w.p.me.call('POST', `/api/v1/secrets/${w.id}/requests/${second.body.digest}/destroy`);
    expect(destroyed.status, JSON.stringify(destroyed.body)).toBe(200);
    expect(destroyed.body).toMatchObject({ status: 'destroyed', my_shares: [] });
    // Nothing can use it again, and every custodian can see that it was destroyed.
    expect((await w.openRequest(w.p.wife, w.id)).body.code).toBe('not_active');
    const audit = (await w.p.brother.call('GET', `/api/v1/secrets/${w.id}/audit`)).body.entries;
    expect(audit.at(-1)).toMatchObject({ kind: 'secret.destroyed', body: { by: 'me', versions: [1], delete_after: '2028-12-15T16:01:00.000Z' } });
    // Two years later its records are deleted; only the audit chain's digests remain (P8).
    await w.later(2 * 365 * DAY);
    expect((await w.p.me.call('GET', `/api/v1/secrets/${w.id}`)).status).toBe(404);
    expect((await w.p.me.call('GET', `/api/v1/secrets/${w.id}`)).status).toBe(404);
  });

  it('refuses to rotate or destroy a secret kept by a time witness, for now', async () => {
    const timed = { format: 'notjustme-procedure/1', id: 'main', require: { any: [{ person: 'wife' }, { person: 'brother' }] }, time: { witness: 'clock', tz: 'America/Chicago', windows: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], from: '00:00', to: '23:59' }] } };
    const w = await world(timed);
    expect((await w.openRequest(w.p.me, w.id, { kind: 'destroy' })).body.code).toBe('witness_unsupported');
  });
});
