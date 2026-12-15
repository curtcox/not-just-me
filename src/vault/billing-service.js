/**
 * The balance's API handlers (task PL1): the public price list, a person's balance and recent
 * entries, and every entry for export (docs/export.md). Money is added in tally, never here
 * (src/vault/tally.js). Merged into VAULT_HANDLERS (src/vault/service.js).
 */
import { check } from './errors.js';
import { charged, priceList } from './billing.js';
import { topupUrl } from './tally.js';

export const BILLING_HANDLERS = {
  prices: async ({ env }) => priceList(env),

  'me-billing': async ({ auth, deps, env }) => {
    const pays = charged(env, auth.account);
    const b = await deps.person(auth.account).billing(auth.account, { refresh: pays });
    return { ...priceList(env), charged: pays, balance: b.balance, entries: b.entries.slice(-50).reverse(), ledger_available: b.ledger_available, topup_url: topupUrl(env) };
  },

  // Every entry, oldest first, a page at a time: `?after=<seq>`; `next_after` is null on the last page.
  'me-billing-ledger': async ({ auth, query, deps }) => {
    const after = Number(query?.get('after') || 0);
    check(Number.isSafeInteger(after) && after >= 0, 400, 'bad_after', 'after is a sequence number');
    const page = await deps.person(auth.account).ledger(auth.account, { after });
    return { account: auth.account, currency: 'usd', unit: 'micro-dollars', exported_at: new Date().toISOString(), ...page };
  },
};
