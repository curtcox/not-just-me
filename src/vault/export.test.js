// A person's export (^ledger-export, PRINCIPLES §3.1.1): everything held for them, and nothing
// they could not already see.
import { describe, expect, it } from 'vitest';
import { world } from '../../test-utils/vault-world.js';

describe('account export', () => {
  it('holds the account, its ledger and each secret as the person sees it', async () => {
    const w = await world();
    const opened = await w.openRequest(w.p.me, w.id, { purpose: 'At the bank' });
    w.tally.fund(w.p.wife.account, 2_000_000);
    await w.deps.person(w.p.wife.account).charge(w.p.wife.account, { amount: 500_000, kind: 'document', ref: 'doc:x' }, Date.now());

    const index = (await w.p.wife.call('GET', '/api/v1/me/export')).body;
    expect(index).toMatchObject({ format: 'notjustme-export/1', account: { account: 'acct_wife', name: 'Wife', pins_set: false }, secrets: [w.id], billing: { unit: 'micro-dollars', balance: 1_500_000, entries: [{ seq: 1, ref: 'doc:x', amount: -500_000 }], next_after: null } });
    expect(index.account.keys).toHaveLength(1);

    const one = (await w.p.wife.call('GET', `/api/v1/me/export/secrets/${w.id}`)).body;
    expect(one).toEqual({
      id: w.id,
      secret: (await w.p.wife.call('GET', `/api/v1/secrets/${w.id}`)).body,
      requests: [(await w.p.wife.call('GET', `/api/v1/secrets/${w.id}/requests/${opened.body.digest}`)).body],
      documents: [],
      audit: (await w.p.wife.call('GET', `/api/v1/secrets/${w.id}/audit`)).body.entries,
    });
    // Only the person's own pieces.
    expect(one.secret.my_shares.every((s) => s.holder === 'person:wife')).toBe(true);
  });

  it('shows nothing of a secret the person is not in', async () => {
    const w = await world();
    const stranger = await w.person('acct_stranger', 'Stranger');
    expect((await stranger.call('GET', '/api/v1/me/export')).body.secrets).toEqual([]);
    expect((await stranger.call('GET', `/api/v1/me/export/secrets/${w.id}`)).body).toEqual({ id: w.id, left: true });
  });
});
