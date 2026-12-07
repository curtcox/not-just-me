// Deleting an account (STATUS M2, required by both app stores): it never strands a secret, and a
// balance is given up only when the person confirms it.
import { describe, expect, it } from 'vitest';
import { world } from '../../test-utils/vault-world.js';

const DAY = 86400e3;

describe('account deletion', () => {
  it('waits until the person is in no live secret, then erases what the vault holds about them', async () => {
    const w = await world();
    const refused = await w.p.brother.call('DELETE', '/api/v1/me');
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'still_involved', details: { secrets: [{ id: w.id, label: 'Bank PIN' }] } });

    // The secret is destroyed through its procedure: a 7-day wait, approved by two.
    const opened = await w.openRequest(w.p.me, w.id, { kind: 'destroy', purpose: 'We closed the account' });
    await w.statement(w.p.wife, w.id, opened.body.digest, { typ: 'notjustme-answer/1', person: 'wife', answer: 'approve' });
    await w.later(7 * DAY + 60e3);
    expect((await w.p.me.call('POST', `/api/v1/secrets/${w.id}/requests/${opened.body.digest}/destroy`)).status).toBe(200);

    // A balance left over is lost only on purpose.
    await w.deps.person(w.p.brother.account).credit(w.p.brother.account, { amount: 2_000_000, kind: 'top_up', ref: 'stripe:cs_b' }, Date.now());
    expect((await w.p.brother.call('DELETE', '/api/v1/me')).body).toMatchObject({ code: 'balance_remaining', details: { balance: 2_000_000 } });
    expect((await w.p.brother.call('DELETE', '/api/v1/me', { body: { forfeit_balance: true } })).body).toEqual({ erased: true });

    const after = (await w.p.brother.call('GET', '/api/v1/me')).body;
    expect(after).toMatchObject({ name: null, keys: [], secrets: [], pins_set: false });
    expect((await w.p.brother.call('GET', '/api/v1/me/billing')).body.balance).toBe(0);
    // The destroyed secret's own record still shows who took part, until P8 deletes it.
    expect((await w.p.me.call('GET', `/api/v1/secrets/${w.id}/audit`)).body.entries.at(-1).kind).toBe('secret.destroyed');
  });
});
