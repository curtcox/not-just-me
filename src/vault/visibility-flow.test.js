// Visibility separate from approval (STATUS L5, R10.3): an observer sees the secret and its requests
// but cannot ask, approve or be named; the owner stops them seeing it at once.
import { describe, expect, it } from 'vitest';
import { world } from '../../test-utils/vault-world.js';

describe('visibility', () => {
  it('lets an observer see activity but not act, and stops their view at once', async () => {
    const w = await world();
    const aunt = await w.person('acct_aunt', 'Aunt');
    const invite = await w.p.me.call('POST', `/api/v1/secrets/${w.id}/invites`, { body: { person: 'aunt', name: 'Aunt', role: 'observer' } });
    expect(invite.status, JSON.stringify(invite.body)).toBe(200);
    expect((await aunt.call('POST', '/api/v1/invites/accept', { body: { secret: w.id, code: invite.body.code } })).status).toBe(200);
    // Approvers cannot be added after the first version; that is a procedure change.
    expect((await w.p.me.call('POST', `/api/v1/secrets/${w.id}/invites`, { body: { person: 'sister', name: 'Sister' } })).body.code).toBe('not_draft');

    const opened = await w.openRequest(w.p.me, w.id, { purpose: 'Pay the tax' });
    const seen = await aunt.call('GET', `/api/v1/secrets/${w.id}/requests/${opened.body.digest}`);
    expect(seen.body.request.purpose).toBe('Pay the tax');
    expect((await aunt.call('GET', `/api/v1/secrets/${w.id}`)).body.custodians).toContainEqual({ id: 'aunt', name: 'Aunt', joined: true, role: 'observer' });
    expect((await w.openRequest(aunt, w.id)).body.code).toBe('observer');
    expect((await w.statement(aunt, w.id, opened.body.digest, { typ: 'notjustme-veto/1', person: 'aunt' })).body.code).toBe('observer');
    expect((await w.proposeChange(w.p.me, w.id, { format: 'notjustme-procedure/1', id: 'main', require: { all: [{ person: 'wife' }, { person: 'aunt' }] } })).body.code).toBe('not_custodian');

    // Only the owner removes, and not someone the procedure names.
    expect((await w.p.wife.call('POST', `/api/v1/secrets/${w.id}/custodians/aunt/remove`)).body.code).toBe('owner_only');
    expect((await w.p.me.call('POST', `/api/v1/secrets/${w.id}/custodians/brother/remove`)).body.code).toBe('named_in_procedure');
    expect((await w.p.me.call('POST', `/api/v1/secrets/${w.id}/custodians/aunt/remove`)).status).toBe(200);
    expect((await aunt.call('GET', `/api/v1/secrets/${w.id}`)).status).toBe(404);
    expect((await aunt.call('GET', `/api/v1/secrets/${w.id}/requests/${opened.body.digest}`)).status).toBe(404);
    const audit = (await w.p.wife.call('GET', `/api/v1/secrets/${w.id}/audit`)).body.entries;
    expect(audit.at(-1)).toMatchObject({ kind: 'custodian.removed', body: { person: 'aunt', role: 'observer' } });
  });
});
