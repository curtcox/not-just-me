// Prepaid balance (task PL1): price floors, Stripe signatures, and the rule that a lack of balance
// only refuses what costs money (P7).
import { describe, expect, it } from 'vitest';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { fakeDba } from '../../test-utils/fake-dba.js';
import { pushBrowser, pushService } from '../../test-utils/push.js';
import { vaultClient } from '../../test-utils/vault-client.js';
import { verifierFor } from '../auth.js';
import { handle } from '../router.js';
import { MemoryStorage } from './memory-storage.js';
import { COSTS, PRICES, TOP_UP, USAGE, charged, documentPrice, modelledCost, stripeFee } from './billing.js';
import { creditFor, stripeClient, verifyWebhook } from './stripe.js';
import { PersonRecord } from './person.js';
import { SecretRecord } from './secret.js';
import { vaultKey } from './vault-key.js';
import { witnessClient } from './witness-client.js';

const WEBHOOK_SECRET = 'whsec_test';
const procedure = { format: 'notjustme-procedure/1', id: 'p', require: { threshold: 2, of: [{ person: 'me' }, { person: 'wife' }, { person: 'brother' }] } };
const sign = (raw, t) => `t=${t},v1=${bytesToHex(hmac(sha256, utf8ToBytes(WEBHOOK_SECRET), utf8ToBytes(`${t}.${raw}`)))}`;
const paidEvent = (account, cents, id = 'cs_1') => ({ type: 'checkout.session.completed', data: { object: { id, payment_status: 'paid', currency: 'usd', amount_total: cents, client_reference_id: account } } });

describe('prices', () => {
  it('are whole micro-dollars and at least twice what they use (price floors)', () => {
    for (const [item, price] of Object.entries(PRICES)) {
      expect(Number.isSafeInteger(price) && price > 0).toBe(true);
      expect(USAGE[item], item).toBeDefined();
      expect(price, `${item} costs about ${modelledCost(item)} micro-dollars`).toBeGreaterThanOrEqual(2 * modelledCost(item));
    }
    for (const what of Object.values(USAGE).flatMap(Object.keys)) expect(COSTS[what], what).toBeDefined();
  });

  it('keep Stripe’s fee to at most a tenth of the smallest top-up', () => {
    expect(stripeFee(TOP_UP.min)).toBeLessThanOrEqual(TOP_UP.min / 10);
    expect(Number.isSafeInteger(stripeFee(TOP_UP.min))).toBe(true);
  });

  it('charge documents by the megabyte or part of one', () => {
    expect(documentPrice(1)).toBe(PRICES.document_mb);
    expect(documentPrice(1024 * 1024 + 1)).toBe(2 * PRICES.document_mb);
  });

  it('charge nobody while billing is off, and never founders or sponsored accounts', () => {
    expect(charged({}, 'acct_x')).toBe(false);
    expect(charged({ BILLING: 'on' }, 'acct_x')).toBe(true);
    expect(charged({ BILLING: 'on', FOUNDERS: 'acct_x' }, 'acct_x')).toBe(false);
    expect(charged({ BILLING: 'on', SPONSORED: 'acct_y, acct_x' }, 'acct_x')).toBe(false);
  });
});

describe('Stripe', () => {
  it('accepts only bodies signed with the endpoint secret, recently', () => {
    const raw = JSON.stringify(paidEvent('acct_me', 500));
    expect(verifyWebhook(WEBHOOK_SECRET, sign(raw, 1000), raw, 1100).type).toBe('checkout.session.completed');
    expect(() => verifyWebhook(WEBHOOK_SECRET, sign(raw, 1000), raw.replace('500', '50000'), 1100)).toThrow(/does not match/);
    expect(() => verifyWebhook(WEBHOOK_SECRET, sign(raw, 1000), raw, 1000 + 301)).toThrow(/too old/);
    expect(() => verifyWebhook(WEBHOOK_SECRET, null, raw, 1000)).toThrow(/No Stripe signature/);
    expect(() => verifyWebhook(undefined, sign(raw, 1000), raw, 1000)).toThrow(/not configured/);
  });

  it("credits Stripe's own total for a paid session, and nothing else", () => {
    expect(creditFor(paidEvent('acct_me', 500))).toEqual({ account: 'acct_me', amount: 5_000_000, ref: 'stripe:cs_1' });
    const unpaid = paidEvent('acct_me', 500);
    unpaid.data.object.payment_status = 'unpaid';
    expect(creditFor(unpaid)).toBeNull();
    expect(creditFor({ ...paidEvent('acct_me', 500), type: 'charge.refunded' })).toBeNull();
    expect(creditFor(paidEvent('bad account!', 500))).toBeNull();
  });

  it('opens a Checkout session for whole dollars within the bounds', async () => {
    const calls = [];
    const client = stripeClient({ STRIPE_SECRET_KEY: 'sk_test' }, async (url, init) => {
      calls.push({ url, init });
      return Response.json({ id: 'cs_9', url: 'https://checkout.stripe.com/c/cs_9' });
    });
    await expect(client.checkout({ account: 'acct_me', amount: 1_500_000, origin: 'https://notjustme.us' })).rejects.toMatchObject({ code: 'bad_amount' });
    expect(await client.checkout({ account: 'acct_me', amount: 20_000_000, origin: 'https://notjustme.us' })).toEqual({ id: 'cs_9', url: 'https://checkout.stripe.com/c/cs_9' });
    const sent = new URLSearchParams(calls[0].init.body);
    expect(sent.get('line_items[0][price_data][unit_amount]')).toBe('2000');
    expect(sent.get('client_reference_id')).toBe('acct_me');
    expect(calls[0].init.headers.authorization).toBe('Bearer sk_test');
    await expect(stripeClient({}).checkout({ account: 'acct_me', amount: 5_000_000, origin: 'x' })).rejects.toMatchObject({ code: 'not_configured' });
  });
});

async function world() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const push = pushService(() => 201);
  const env = { ENVIRONMENT: 'production', DBA_ISSUER: 'https://dba.test', VAULT_HPKE_SECRET: '42'.repeat(32), PUSH_VAPID_KEY: JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey)), PUSH_FETCH: push.fetch, BILLING: 'on', STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET, SPONSORED: 'acct_gran' };
  const dba = await fakeDba();
  const verifier = verifierFor(env, { fetch: dba.fetch });
  const stores = new Map();
  const store = (key) => stores.get(key) || stores.set(key, new MemoryStorage()).get(key);
  const vault = vaultKey(env);
  const deps = {
    secret: (id) => new SecretRecord(store(`s:${id}`), { now: () => Date.now(), audience: 'notjustme.us', vault, witness: witnessClient({}) }),
    person: (account) => new PersonRecord(store(`p:${account}`)),
    vault,
    witness: witnessClient({}),
    stripe: stripeClient({ STRIPE_SECRET_KEY: 'sk_test' }, async () => Response.json({ id: 'cs_2', url: 'https://checkout.stripe.com/c/cs_2' })),
  };
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(p) };
  const transport = (request) => handle(request, env, { verifier, deps, ctx });
  const client = vaultClient({ dba, origin: 'https://notjustme.us', transport, audience: 'notjustme.us' });
  /** Stripe's webhook call, signed. */
  const webhook = (event, t = Math.floor(Date.now() / 1000)) => {
    const raw = JSON.stringify(event);
    return transport(new Request('https://notjustme.us/api/v1/stripe/webhook', { method: 'POST', headers: { 'stripe-signature': sign(raw, t), 'content-type': 'application/json' }, body: raw }));
  };
  return { ...client, env, deps, push, webhook, transport, settle: () => Promise.all(pending.splice(0)), balance: async (who) => (await client.call(who.device, 'GET', '/api/v1/me/billing')).body };
}

describe('prepaid balance', () => {
  it('refuses a new secret without balance, credits a paid top-up once, and charges the first year', async () => {
    const w = await world();
    const me = await w.person('acct_me', 'Me');
    expect((await w.call(me.device, 'GET', '/api/v1/prices')).body).toMatchObject({ unit: 'micro-dollars', billing: 'on', prices: PRICES });

    const refused = await w.call(me.device, 'POST', '/api/v1/secrets', { body: { label: 'Bank PIN', person: 'me' } });
    expect(refused.status).toBe(402);
    expect(refused.body).toMatchObject({ code: 'insufficient_balance', details: { balance: 0, needed: PRICES.secret_year } });

    expect((await w.call(me.device, 'POST', '/api/v1/me/billing/checkout', { body: { amount: 5_000_000 } })).body.url).toBe('https://checkout.stripe.com/c/cs_2');
    expect((await (await w.webhook(paidEvent('acct_me', 500))).json())).toEqual({ received: true, credited: true });
    // Stripe retries; the same session is credited once.
    expect((await (await w.webhook(paidEvent('acct_me', 500))).json())).toEqual({ received: true, credited: false });
    // A forged call is refused and credits nothing.
    const forged = await w.transport(new Request('https://notjustme.us/api/v1/stripe/webhook', { method: 'POST', headers: { 'stripe-signature': 't=1,v1=00' }, body: JSON.stringify(paidEvent('acct_me', 99_900, 'cs_x')) }));
    expect(forged.status).toBe(400);
    expect((await w.balance(me)).balance).toBe(5_000_000);

    const created = await w.call(me.device, 'POST', '/api/v1/secrets', { body: { label: 'Bank PIN', person: 'me' } });
    expect(created.status).toBe(200);
    const after = await w.balance(me);
    expect(after.balance).toBe(5_000_000 - PRICES.secret_year);
    expect(after.entries.map((e) => [e.kind, e.amount])).toEqual([['secret_year', -PRICES.secret_year], ['top_up', 5_000_000]]);
    expect((await w.deps.secret(created.body.id).funding()).paid_until).toMatch(/^\d{4}-/);

    // A refused creation is refunded.
    await w.webhook(paidEvent('acct_me', 500, 'cs_more'));
    const bad = await w.call(me.device, 'POST', '/api/v1/secrets', { body: { label: '', person: 'me' } });
    expect(bad.status).toBe(400);
    expect((await w.balance(me)).balance).toBe(10_000_000 - PRICES.secret_year);
  });

  it('stops paid notices when the balance runs out, and nothing else (P7)', async () => {
    const w = await world();
    const me = await w.person('acct_me', 'Me');
    const wife = await w.person('acct_wife', 'Wife');
    const brother = await w.person('acct_brother', 'Brother');
    await w.webhook(paidEvent('acct_me', 300 + 1, 'cs_a')); // a year and ten notices
    const browser = await pushBrowser();
    await w.call(wife.device, 'POST', '/api/v1/me/push', { body: { subscription: browser.subscription } });

    const { id } = await w.createSecret(me, { wife, brother }, { procedure, value: '4921' });
    const first = await w.openRequest(me, id, { purpose: 'One' });
    await w.settle();
    expect(w.push.sent).toHaveLength(1);
    expect((await w.balance(me)).balance).toBe(10_000 - PRICES.notice);

    // Spend the rest, so the next notice cannot be paid for.
    await w.deps.person('acct_me').charge('acct_me', { amount: 9_000, kind: 'test', ref: 'x' }, Date.now());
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

  it('never charges a sponsored account', async () => {
    const w = await world();
    const gran = await w.person('acct_gran', 'Gran');
    expect((await w.call(gran.device, 'POST', '/api/v1/secrets', { body: { label: 'Recipe', person: 'gran' } })).status).toBe(200);
    expect(await w.balance(gran)).toMatchObject({ charged: false, balance: 0 });
    expect((await w.call(gran.device, 'POST', '/api/v1/me/billing/checkout', { body: { amount: 5_000_000 } })).body.code).toBe('not_charged');
  });

  it('keeps every entry, and exports them all a page at a time (^ledger-export, PRINCIPLES §3.1.1)', async () => {
    const w = await world();
    const me = await w.person('acct_me', 'Me');
    const person = w.deps.person('acct_me');
    // A balance from before the ledger: only its recent entries were kept.
    await person.storage.put('billing', { balance: 30, entries: [{ at: '2026-01-01T00:00:00.000Z', kind: 'top_up', ref: 'old', amount: 30, balance: 30 }] });
    expect((await w.call(me.device, 'GET', '/api/v1/me/billing/ledger')).body).toMatchObject({ unit: 'micro-dollars', entries: [{ seq: 1, ref: 'old' }], next_after: null });
    for (let i = 0; i < 1100; i += 1) await person.credit('acct_me', { amount: 1, kind: 'top_up', ref: `r${i}` }, Date.now());
    await person.charge('acct_me', { amount: 5, kind: 'notice', ref: 'n' }, Date.now());
    // The statement shows recent entries; the ledger keeps all 1102, the old one first.
    expect((await w.balance(me)).entries).toHaveLength(50);
    const first = (await w.call(me.device, 'GET', '/api/v1/me/billing/ledger')).body;
    expect(first.entries).toHaveLength(1000);
    expect(first.entries[0]).toMatchObject({ seq: 1, ref: 'old', balance: 30 });
    expect(first.next_after).toBe(1000);
    const second = (await w.call(me.device, 'GET', `/api/v1/me/billing/ledger?after=${first.next_after}`)).body;
    expect(second.entries.map((e) => e.seq)).toEqual(Array.from({ length: 102 }, (_, i) => 1001 + i));
    expect(second.entries.at(-1)).toMatchObject({ kind: 'notice', amount: -5, balance: 30 + 1100 - 5 });
    expect(second.next_after).toBeNull();
    expect((await w.call(me.device, 'GET', '/api/v1/me/billing/ledger?after=-1')).body.code).toBe('bad_after');
  });
});
