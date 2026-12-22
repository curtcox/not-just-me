// Prepaid balance (task PL1; the prices' margins are checked in scripts/generate-prices.test.js): charges against the person's allowance in tally
// (^tally-balances), and the rule that a lack of balance only refuses what costs money (P7).
import { describe, expect, it } from 'vitest';
import { fakeTally, FAKE_TALLY_KEY } from '../../test-utils/fake-tally.js';
import { fakeDba } from '../../test-utils/fake-dba.js';
import { pushBrowser, pushService } from '../../test-utils/push.js';
import { vaultClient } from '../../test-utils/vault-client.js';
import { verifierFor } from '../auth.js';
import { handle } from '../router.js';
import { MemoryStorage } from './memory-storage.js';
import { PRICES, charged, documentPrice, renewAll } from './billing.js';
import { tallyClient, topupUrl } from './tally.js';
import { PersonRecord } from './person.js';
import { SecretRecord } from './secret.js';
import { vaultKey } from './vault-key.js';
import { witnessClient } from './witness-client.js';

const DAY = 86_400_000;
const procedure = { format: 'notjustme-procedure/1', id: 'p', require: { threshold: 2, of: [{ person: 'me' }, { person: 'wife' }, { person: 'brother' }] } };

describe('prices', () => {
  it('charge documents by the megabyte or part of one', () => {
    expect(documentPrice(1)).toBe(PRICES.document_mb_year);
    expect(documentPrice(1024 * 1024 + 1)).toBe(2 * PRICES.document_mb_year);
  });

  it('charge nobody while billing is off, and never founders or sponsored accounts', () => {
    expect(charged({}, 'acct_x')).toBe(false);
    expect(charged({ BILLING: 'on' }, 'acct_x')).toBe(true);
    expect(charged({ BILLING: 'on', FOUNDERS: 'acct_x' }, 'acct_x')).toBe(false);
    expect(charged({ BILLING: 'on', SPONSORED: 'acct_y, acct_x' }, 'acct_x')).toBe(false);
  });
});

describe('reaching tally', () => {
  it('uses https, or http to this machine in local mode only', () => {
    const client = (env) => tallyClient({ TALLY_KEY: 'k', ...env }).configured;
    expect(client({ TALLY_ORIGIN: 'https://tally.test' })).toBe(true);
    expect(client({ TALLY_ORIGIN: 'http://tally.test' })).toBe(false);
    expect(client({ TALLY_ORIGIN: 'http://localhost:8790' })).toBe(false);
    expect(client({ TALLY_ORIGIN: 'http://localhost:8790', ENVIRONMENT: 'local' })).toBe(true);
    expect(client({})).toBe(false);
    expect(tallyClient({ TALLY_ORIGIN: 'https://tally.test' }).configured).toBe(false);
    expect(topupUrl({ TALLY_ORIGIN: 'javascript:alert(1)' })).toBe('https://tally.devicebasedauth.org/?service=notjustme');
  });

  it('charges nothing when it is not set up: paid work fails closed', async () => {
    const person = new PersonRecord(new MemoryStorage());
    await expect(person.charge('acct_me', { amount: 1, kind: 'notice', ref: 'x' }, 0)).rejects.toMatchObject({ status: 503, code: 'ledger_unavailable' });
    expect((await person.billing('acct_me')).entries).toEqual([]);
  });
});

async function world() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const push = pushService(() => 201);
  const env = { ENVIRONMENT: 'production', DBA_ISSUER: 'https://dba.test', VAULT_HPKE_SECRET: '42'.repeat(32), PUSH_VAPID_KEY: JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey)), PUSH_FETCH: push.fetch, BILLING: 'on', SPONSORED: 'acct_gran' };
  const dba = await fakeDba();
  const verifier = verifierFor(env, { fetch: dba.fetch });
  const stores = new Map();
  const store = (key) => stores.get(key) || stores.set(key, new MemoryStorage()).get(key);
  const vault = vaultKey(env);
  const tally = fakeTally();
  const ledger = tallyClient({ TALLY: tally, TALLY_KEY: FAKE_TALLY_KEY });
  const people = new Map();
  // One record per person, as each lives in one Durable Object.
  const person = (account) => people.get(account) || people.set(account, new PersonRecord(store(`p:${account}`), { tally: ledger, meter: ledger.meter(store(`p:${account}`)) })).get(account);
  const deps = {
    secret: (id) => new SecretRecord(store(`s:${id}`), { now: () => Date.now(), audience: 'notjustme.us', vault, witness: witnessClient({}) }),
    person,
    vault,
    witness: witnessClient({}),
  };
  /** Everything charged to an account so far, less what was given back. */
  const spent = async (account) => -(await person(account).ledger(account)).entries.reduce((n, e) => n + e.amount, 0);
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(p) };
  const transport = (request) => handle(request, env, { verifier, deps, ctx });
  const client = vaultClient({ dba, origin: 'https://notjustme.us', transport, audience: 'notjustme.us' });
  return { ...client, env, deps, push, tally, spent, transport, settle: () => Promise.all(pending.splice(0)), balance: async (who) => (await client.call(who.device, 'GET', '/api/v1/me/billing')).body };
}

describe('prepaid balance', () => {
  it('refuses a new secret without an allowance, then charges the first year to it', async () => {
    const w = await world();
    const me = await w.person('acct_me', 'Me');
    expect((await w.call(me.device, 'GET', '/api/v1/prices')).body).toMatchObject({ unit: 'micro-dollars', billing: 'on', prices: PRICES, operator: 'notjustme.us', platform: 'Cloudflare Workers (Workers Paid)', skus: { notice: { margin: expect.any(Number), cost_nanodollars: expect.any(Number) } } });
    const create = (label) => w.call(me.device, 'POST', '/api/v1/secrets', { body: { label, person: 'me' } });

    const refused = await create('Bank PIN');
    expect(refused.status).toBe(402);
    expect(refused.body).toMatchObject({ code: 'insufficient_balance', details: { balance: 0, needed: PRICES.secret_year, required_microdollars: PRICES.secret_year } });

    w.tally.fund('acct_me', 5_000_000);
    expect(await w.balance(me)).toMatchObject({ balance: 5_000_000, ledger_available: true, topup_url: 'https://tally.devicebasedauth.org/?service=notjustme' });
    const created = await create('Bank PIN');
    expect(created.status).toBe(200);
    const after = await w.balance(me);
    expect(after.balance).toBe(5_000_000 - PRICES.secret_year);
    expect(after.entries).toMatchObject([{ kind: 'secret_year', amount: -PRICES.secret_year, balance: 5_000_000 - PRICES.secret_year }]);
    expect(Date.parse((await w.deps.secret(created.body.id).meta()).paid_until)).toBeGreaterThan(Date.now() + 364 * DAY);
    expect(await w.deps.secret(created.body.id).store.renewalAlarm()).toBeGreaterThan(Date.now() + 364 * DAY);

    // A refused creation is refunded.
    w.tally.fund('acct_me', 5_000_000);
    expect((await create('')).status).toBe(400);
    expect((await w.balance(me)).balance).toBe(10_000_000 - PRICES.secret_year);
  });

  it('settles with tally from the alarm, once', async () => {
    const w = await world();
    w.tally.fund('acct_me', 5_000_000);
    const person = w.deps.person('acct_me');
    await person.charge('acct_me', { amount: 400, kind: 'notice', ref: 'a' }, Date.now());
    expect(w.tally.revenue).toBe(0);
    expect(await person.storage.getAlarm()).toBeGreaterThan(Date.now());
    w.tally.down = true;
    expect(await person.settle(Date.now(), { all: true })).toEqual({ settled: false });
    expect((await person.billing('acct_me')).balance).toBe(5_000_000 - 400);
    w.tally.down = false;
    expect(await person.settle(Date.now(), { all: true })).toEqual({ settled: false }); // backing off
    await new Promise((r) => setTimeout(r, 900));
    expect(await person.settle(Date.now(), { all: true })).toEqual({ settled: true });
    expect(await person.settle(Date.now(), { all: true })).toEqual({ settled: true });
    expect(w.tally.revenue).toBe(400);
    expect(w.tally.hold('acct_me')).toBe(5_000_000 - 400);
  });

  it('gives back a settled charge from revenue once, even when tally is down at first', async () => {
    const w = await world();
    w.tally.fund('acct_me', 1_000_000);
    const person = w.deps.person('acct_me');
    await person.charge('acct_me', { amount: 600, kind: 'document', ref: 'd' }, Date.now());
    await person.settle(Date.now(), { all: true });
    w.tally.down = true;
    await person.refund('acct_me', { amount: 600, ref: 'refund:d' }, Date.now());
    expect((await person.refund('acct_me', { amount: 600, ref: 'refund:d' }, Date.now())).duplicate).toBe(true);
    expect(w.tally.credits).toEqual([]);
    expect(await person.storage.getAlarm()).toBeLessThanOrEqual(Date.now() + 15 * 60_000);
    w.tally.down = false;
    await person.settle(Date.now());
    await person.settle(Date.now());
    expect(w.tally.credits).toMatchObject([{ account: 'acct_me', amount: 600 }]);
    expect((await person.billing('acct_me')).balance).toBe(1_000_000);
  });

  it('keeps sending notices on the lease while tally is down, and says why when it cannot', async () => {
    const w = await world();
    const me = await w.person('acct_me', 'Me');
    const wife = await w.person('acct_wife', 'Wife');
    w.tally.fund('acct_me', PRICES.secret_year + 1_000_000);
    const browser = await pushBrowser();
    await w.call(wife.device, 'POST', '/api/v1/me/push', { body: { subscription: browser.subscription } });
    const two = { ...procedure, require: { threshold: 2, of: [{ person: 'me' }, { person: 'wife' }] } };
    const { id } = await w.createSecret(me, { wife }, { procedure: two, value: '4921' });
    w.tally.down = true;
    await w.openRequest(me, id, { purpose: 'One' });
    await w.settle();
    expect(w.push.sent).toHaveLength(1);
    expect(await w.balance(me)).toMatchObject({ ledger_available: false });
    // Once the lease is spent, notices stop and the audit chain says why.
    const { remaining_microdollars: rest } = await w.deps.person('acct_me').meter.state('acct_me');
    await w.deps.person('acct_me').charge('acct_me', { amount: rest, kind: 'test', ref: 'x' }, Date.now());
    const unsent = await w.openRequest(me, id, { purpose: 'Two' });
    await w.settle();
    expect(w.push.sent).toHaveLength(1);
    const audit = (await w.call(me.device, 'GET', `/api/v1/secrets/${id}/audit`)).body.entries.filter((e) => e.kind === 'notice.failed' && e.body.digest === unsent.body.digest);
    expect(audit.map((e) => e.body.reason)).toEqual(['ledger_unavailable']);
  });

  it('stops paid notices when the balance runs out, and nothing else (P7)', async () => {
    const w = await world();
    const me = await w.person('acct_me', 'Me');
    const wife = await w.person('acct_wife', 'Wife');
    const brother = await w.person('acct_brother', 'Brother');
    w.tally.fund('acct_me', PRICES.secret_year + 10 * PRICES.notice);
    const browser = await pushBrowser();
    await w.call(wife.device, 'POST', '/api/v1/me/push', { body: { subscription: browser.subscription } });

    const { id } = await w.createSecret(me, { wife, brother }, { procedure, value: '4921' });
    const first = await w.openRequest(me, id, { purpose: 'One' });
    await w.settle();
    expect(w.push.sent).toHaveLength(1);
    expect((await w.balance(me)).balance).toBe(9 * PRICES.notice);

    // Spend the rest, so the next notice cannot be paid for.
    await w.deps.person('acct_me').charge('acct_me', { amount: 9 * PRICES.notice, kind: 'test', ref: 'x' }, Date.now());
    const second = await w.openRequest(me, id, { purpose: 'Two' });
    await w.settle();
    expect(w.push.sent).toHaveLength(1);
    const audit = (await w.call(me.device, 'GET', `/api/v1/secrets/${id}/audit`)).body.entries.filter((e) => e.kind === 'notice.failed' && e.body.digest === second.body.digest);
    expect(audit.map((e) => [e.body.person, e.body.reason]).sort()).toEqual([['brother', 'no_browser'], ['wife', 'unfunded']]);

    // Approvals still count, and the request still opens the secret: nothing was let through or lost.
    for (const who of [wife, brother]) await w.approve(who, id, second.body.digest);
    expect((await w.call(me.device, 'GET', `/api/v1/secrets/${id}/requests/${second.body.digest}`)).body.state).toBe('ready');
    expect(first.status).toBe(200);
  });

  it('renews a secret and its documents when their year ends, once each (P13)', async () => {
    const w = await world();
    const me = await w.person('acct_me', 'Me');
    const wife = await w.person('acct_wife', 'Wife');
    w.tally.fund('acct_me', 10 * PRICES.secret_year);
    w.tally.fund('acct_wife', 10 * PRICES.document_mb_year);
    const { id } = await w.createSecret(me, { wife }, { procedure: { ...procedure, require: { threshold: 2, of: [{ person: 'me' }, { person: 'wife' }] } }, value: '4921' });
    const record = w.deps.secret(id);
    const paid = (await record.meta()).paid_until;
    // Wife added a document (its route is tested in in-place-flow.test.js).
    await record.store.saveDocument('doc_0123456789abcdef', { id: 'doc_0123456789abcdef', size: 1024 * 1024 + 1, payer: 'acct_wife', paid_until: paid });
    const before = { me: await w.spent('acct_me'), wife: await w.spent('acct_wife') };

    await renewAll(w.env, w.deps, id, Date.parse(paid) - 1);
    expect(await w.spent('acct_me')).toBe(before.me);
    const end = Date.parse(paid) + 1000;
    expect(await record.rentDue(end)).toHaveLength(2);
    await Promise.all([renewAll(w.env, w.deps, id, end), renewAll(w.env, w.deps, id, end)]);
    expect((await w.spent('acct_me')) - before.me).toBe(PRICES.secret_year);
    expect((await w.spent('acct_wife')) - before.wife).toBe(2 * PRICES.document_mb_year);
    expect(await record.rentDue(end)).toEqual([]);
    expect(Date.parse((await record.meta()).paid_until)).toBe(end + 365 * DAY);

    // Once the person who added it has left, the secret's owner pays for the document.
    await record.store.saveDocument('doc_0123456789abcdef', { id: 'doc_0123456789abcdef', size: 1, payer: 'acct_gone', paid_until: paid });
    expect(await record.rentDue(end)).toMatchObject([{ kind: 'document', payer: 'acct_me', amount: PRICES.document_mb_year }]);
  });

  it('keeps what it cannot renew, tries again in a week, and charges nothing for the gap (P7, P13)', async () => {
    const w = await world();
    const me = await w.person('acct_me', 'Me');
    w.tally.fund('acct_me', PRICES.secret_year);
    const { body } = await w.call(me.device, 'POST', '/api/v1/secrets', { body: { label: 'Bank PIN', person: 'me' } });
    const record = w.deps.secret(body.id);
    await record.funded(new Date(Date.now() - DAY).toISOString());
    await renewAll(w.env, w.deps, body.id, Date.now());
    expect((await w.call(me.device, 'GET', `/api/v1/secrets/${body.id}`)).body.label).toBe('Bank PIN');
    expect(await record.store.renewalAlarm()).toBeGreaterThan(Date.now() + 6 * DAY);
    w.tally.fund('acct_me', 3 * PRICES.secret_year);
    const later = Date.now() + 200 * DAY;
    await renewAll(w.env, w.deps, body.id, later);
    expect((await w.balance(me)).balance).toBe(2 * PRICES.secret_year);
    expect(Date.parse((await record.meta()).paid_until)).toBe(later + 365 * DAY);
  });

  it('never charges a sponsored account', async () => {
    const w = await world();
    const gran = await w.person('acct_gran', 'Gran');
    expect((await w.call(gran.device, 'POST', '/api/v1/secrets', { body: { label: 'Recipe', person: 'gran' } })).status).toBe(200);
    expect(await w.balance(gran)).toMatchObject({ charged: false, balance: 0 });
  });

  it('keeps every entry, and exports them all a page at a time (^ledger-export, PRINCIPLES §3.1.1)', async () => {
    const w = await world();
    const me = await w.person('acct_me', 'Me');
    const person = w.deps.person('acct_me');
    w.tally.fund('acct_me', 5000);
    for (let i = 0; i < 1101; i += 1) await person.charge('acct_me', { amount: 1, kind: 'notice', ref: `r${i}` }, Date.now());
    // The statement shows recent entries; the ledger keeps all 1101.
    expect((await w.balance(me)).entries).toHaveLength(50);
    const first = (await w.call(me.device, 'GET', '/api/v1/me/billing/ledger')).body;
    expect(first.entries).toHaveLength(1000);
    expect(first.entries[0]).toMatchObject({ seq: 1, ref: 'r0', amount: -1, balance: 4999 });
    expect(first.next_after).toBe(1000);
    const second = (await w.call(me.device, 'GET', `/api/v1/me/billing/ledger?after=${first.next_after}`)).body;
    expect(second.entries.map((e) => e.seq)).toEqual(Array.from({ length: 101 }, (_, i) => 1001 + i));
    expect(second.entries.at(-1)).toMatchObject({ ref: 'r1100', balance: 5000 - 1101 });
    expect(second.next_after).toBeNull();
    expect((await w.call(me.device, 'GET', '/api/v1/me/billing/ledger?after=-1')).body.code).toBe('bad_after');
  });
});
