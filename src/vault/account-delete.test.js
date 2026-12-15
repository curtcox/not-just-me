// Deleting an account (task M2, required by both app stores): it never strands a secret, and money
// the person has not spent stays theirs in tally.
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

    // What was spent is settled with tally first; what is left stays there, the person's own.
    w.tally.fund(w.p.brother.account, 2_000_000);
    await w.deps.person(w.p.brother.account).charge(w.p.brother.account, { amount: 300, kind: 'notice', ref: 'n' }, Date.now());
    w.tally.down = true;
    expect((await w.p.brother.call('DELETE', '/api/v1/me')).body).toMatchObject({ code: 'ledger_unavailable' });
    expect((await w.p.brother.call('GET', '/api/v1/me')).body.name).toBe('Brother');
    w.tally.down = false;
    await w.later(3600e3);
    expect((await w.p.brother.call('DELETE', '/api/v1/me')).body).toEqual({ erased: true });
    expect(w.tally.revenue).toBe(300);
    expect(w.tally.hold(w.p.brother.account)).toBe(2_000_000 - 300);

    const after = (await w.p.brother.call('GET', '/api/v1/me')).body;
    expect(after).toMatchObject({ name: null, keys: [], secrets: [], pins_set: false });
    expect((await w.p.brother.call('GET', '/api/v1/me/billing')).body.balance).toBe(0);
    // The destroyed secret's own record still shows who took part, until P8 deletes it.
    expect((await w.p.me.call('GET', `/api/v1/secrets/${w.id}/audit`)).body.entries.at(-1).kind).toBe('secret.destroyed');
  });
});
