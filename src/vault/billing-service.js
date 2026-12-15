/**
 * The balance's API handlers (task PL1): the public price list, a person's balance and recent
 * entries, every entry for export (docs/export.md), a Stripe Checkout session to add to it, and
 * Stripe's webhook, which credits a paid session once. Merged into VAULT_HANDLERS (src/vault/service.js).
 */
import { check } from './errors.js';
import { charged, priceList } from './billing.js';
import { creditFor, stripeClient, verifyWebhook } from './stripe.js';

const stripe = (deps, env) => deps.stripe || stripeClient(env);

export const BILLING_HANDLERS = {
  prices: async ({ env }) => priceList(env),

  'me-billing': async ({ auth, deps, env }) => {
    const b = await deps.person(auth.account).billing(auth.account);
    return { ...priceList(env), charged: charged(env, auth.account), balance: b.balance, entries: b.entries.slice(-50).reverse(), payments: stripe(deps, env).configured() };
  },

  // Every entry, oldest first, a page at a time: `?after=<seq>`; `next_after` is null on the last page.
  'me-billing-ledger': async ({ auth, query, deps }) => {
    const after = Number(query?.get('after') || 0);
    check(Number.isSafeInteger(after) && after >= 0, 400, 'bad_after', 'after is a sequence number');
    const page = await deps.person(auth.account).ledger(auth.account, { after });
    return { account: auth.account, currency: 'usd', unit: 'micro-dollars', exported_at: new Date().toISOString(), ...page };
  },

  'me-billing-checkout': async ({ auth, body, deps, env }) => {
    check(charged(env, auth.account), 409, 'not_charged', 'Your account is not charged, so there is nothing to add to');
    const origin = env.APP_ORIGIN || 'https://notjustme.us';
    const { url } = await stripe(deps, env).checkout({ account: auth.account, amount: body?.amount, origin });
    return { url };
  },

  // Public, but only a body signed with the endpoint's secret is acted on. Unknown events are
  // acknowledged so Stripe stops retrying them.
  'stripe-webhook': async ({ body, headers, deps, env }) => {
    const event = verifyWebhook(env.STRIPE_WEBHOOK_SECRET, headers.get('stripe-signature'), body || '', Math.floor(Date.now() / 1000));
    const credit = creditFor(event);
    if (!credit) return { received: true };
    const result = await deps.person(credit.account).credit(credit.account, { amount: credit.amount, kind: 'top_up', ref: credit.ref }, Date.now());
    return { received: true, credited: !result.duplicate };
  },
};
