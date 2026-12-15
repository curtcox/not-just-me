// Monthly usage totals for checking costs against invoices (^refunds-disputes, PRINCIPLES §4.1.7).
import { describe, expect, it } from 'vitest';
import { fakeTally, FAKE_TALLY_KEY } from '../../test-utils/fake-tally.js';
import { MemoryStorage } from './memory-storage.js';
import { PersonRecord } from './person.js';
import { tallyClient } from './tally.js';
import { USAGE_HANDLERS, UsageRecord } from './usage.js';

const at = Date.parse('2027-01-20T12:00:00Z');
const TOKEN = 'operator-token-for-tests-0123456789';
const ask = (usage, { token, month = '2027-01', set = TOKEN } = {}) => USAGE_HANDLERS['operator-usage']({ query: new URLSearchParams({ month }), headers: new Headers(token ? { 'x-operator-token': token } : {}), deps: { usage: () => usage }, env: { OPERATOR_TOKEN: set } });

describe('monthly usage', () => {
  it('adds up each charge once, less refunds, and names nobody', async () => {
    const tally = fakeTally();
    tally.fund('acct_me', 1_000_000);
    const ledger = tallyClient({ TALLY: tally, TALLY_KEY: FAKE_TALLY_KEY });
    const storage = new MemoryStorage();
    const usage = new UsageRecord(new MemoryStorage());
    const person = new PersonRecord(storage, { tally: ledger, meter: ledger.meter(storage), usage });
    await person.charge('acct_me', { amount: 60, units: 3, kind: 'notice', ref: 'sec_a' }, at);
    await person.charge('acct_me', { amount: 20, kind: 'notice', ref: 'sec_a' }, at);
    await person.charge('acct_me', { amount: 900, units: 2, kind: 'document', ref: 'doc:a' }, at);
    await person.refund('acct_me', { amount: 900, units: 2, refunds: 'document', ref: 'refund:doc:a' }, at);
    await person.settle(at);
    await person.settle(at);
    await person.charge('acct_me', { amount: 20, kind: 'notice', ref: 'sec_a' }, Date.parse('2027-02-01T00:00:00Z'));
    await person.settle(at);
    expect(await ask(usage, { token: TOKEN })).toEqual({ from: '2027-01', to: '2027-01', skus: { notice: { events: 4, revenue_micros: 80 }, document_mb_year: { events: 0, revenue_micros: 0 } } });
    expect((await ask(usage, { token: TOKEN, month: '2027-02' })).skus).toEqual({ notice: { events: 1, revenue_micros: 20 } });
    expect(JSON.stringify([...usage.storage.data])).not.toMatch(/acct_|sec_|doc:/);
  });

  it('answers only the operator, and nobody when no token is set', async () => {
    const usage = new UsageRecord(new MemoryStorage());
    for (const how of [{}, { token: 'wrong' }, { token: `${TOKEN}x` }, { token: '', set: '' }, { token: 'short', set: 'short' }, { token: TOKEN, set: null }]) {
      await expect(ask(usage, how), JSON.stringify(how)).rejects.toMatchObject({ status: 404 });
    }
    await expect(ask(usage, { token: TOKEN, month: '2027-13' })).rejects.toMatchObject({ code: 'bad_month' });
  });
});
