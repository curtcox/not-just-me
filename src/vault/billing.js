/**
 * Prepaid balance (task PL1, R10.7, P7, decision P10). Amounts are integer micro-dollars
 * (1 USD = 1,000,000), as in devicebasedauth.org. Costs are paid in advance from the payer's balance;
 * a lack of balance only refuses things that cost money (new secrets, documents, paid notices) and
 * never lets a request through, blocks an approval, or destroys a secret (P7).
 *
 * BILLING=on turns charging on. Accounts in FOUNDERS or SPONSORED are never charged: during the family
 * launch the owner pays the infrastructure directly (P7). Secrets created while billing was off carry
 * no paid-until date and stay funded.
 */
import { check, VaultError } from './errors.js';

export const MICRO = 1_000_000;

/** What things cost, in micro-dollars (P10, proposed). Published at /api/v1/prices and /pricing. */
export const PRICES = Object.freeze({
  /** Keeping one secret for a year, charged when it is created and then yearly, when it is next used. */
  secret_year: 3 * MICRO,
  /** One notice delivered to one browser. */
  notice: 1_000,
  /** One megabyte (or part of one) of document, kept for as long as its key exists. */
  document_mb: 50_000,
});

/** Top-ups through Stripe: whole dollars between these bounds. */
export const TOP_UP = Object.freeze({ min: 5 * MICRO, max: 500 * MICRO, step: MICRO });

/**
 * List prices of what each thing uses, in micro-dollars per unit, for the price-floor tests
 * (billing.test.js). Cloudflare Workers Paid and Stripe's standard card pricing. The DBA figure is an
 * assumption until DBA publishes a per-call price: replace it when it does.
 */
export const COSTS = Object.freeze({
  worker_request: 0.3,
  worker_cpu_ms: 0.02,
  do_request: 0.15,
  do_row_written: 1,
  do_storage_gb_month: 200_000,
  r2_storage_gb_month: 15_000,
  r2_class_a: 4.5,
  r2_class_b: 0.36,
  dba_call: 100,
  stripe_percent: 2.9,
  stripe_fixed: 300_000,
});

/**
 * What one unit of each price uses, generously: the floor tests require each price to be at least
 * twice its modelled cost.
 */
export const USAGE = Object.freeze({
  // A busy secret: 3,000 signed calls a year, each a Worker request, three Durable Object calls, 20 rows
  // written, 10 ms of CPU and one DBA verification; 5 MB stored all year.
  secret_year: { worker_request: 3000, do_request: 9000, do_row_written: 60_000, worker_cpu_ms: 30_000, dba_call: 3000, do_storage_gb_month: 0.005 * 12 },
  // One push: a Worker subrequest, a Durable Object call, two rows and 5 ms of CPU.
  notice: { worker_request: 1, do_request: 1, do_row_written: 2, worker_cpu_ms: 5 },
  // One megabyte kept for 25 years, written once and read 100 times.
  document_mb: { r2_storage_gb_month: 0.001 * 12 * 25, r2_class_a: 1, r2_class_b: 100, worker_request: 101, dba_call: 101 },
});

/** The modelled cost of one unit of `item`, in micro-dollars. */
export function modelledCost(item) {
  return Object.entries(USAGE[item]).reduce((sum, [what, n]) => sum + n * COSTS[what], 0);
}

/** Stripe's fee on a top-up of `amount` micro-dollars. */
export const stripeFee = (amount) => Math.ceil((amount * COSTS.stripe_percent) / 100) + COSTS.stripe_fixed;

/** Whether charging is on for this deployment. */
export const billingOn = (env) => env.BILLING === 'on';

const listed = (value) => String(value || '').split(',').map((a) => a.trim()).filter(Boolean);

/** Whether this account pays at all. */
export function charged(env, account) {
  return billingOn(env) && !listed(env.FOUNDERS).includes(account) && !listed(env.SPONSORED).includes(account);
}

/** What a document of `bytes` costs. */
export const documentPrice = (bytes) => Math.max(1, Math.ceil(bytes / (1024 * 1024))) * PRICES.document_mb;

/** The public price list. */
export function priceList(env) {
  return { currency: 'usd', unit: 'micro-dollars', billing: billingOn(env) ? 'on' : 'off', prices: PRICES, top_up: TOP_UP };
}

/** Entries kept with the balance for the statement; every entry is also kept on its own (the ledger). */
const MAX_ENTRIES = 200;
/** The most ledger entries one export page holds. */
export const LEDGER_PAGE = 1000;
const ledgerKey = (seq) => `ledger:${String(seq).padStart(12, '0')}`;
const YEAR_MS = 365 * 24 * 3600 * 1000;

/** One year after `from` (ms), as ISO. */
export const yearAfter = (from) => new Date(from + YEAR_MS).toISOString();

/**
 * Balance methods for PersonRecord (one balance per DBA account, in its CustodianDO, so charges and
 * credits run one at a time).
 */
export const billingMethods = {
  async billing() {
    return (await this.storage.get('billing')) || { balance: 0, entries: [] };
  },

  /**
   * Adds an entry to the full ledger, numbered from 1, and to the recent entries kept with the
   * balance. A balance from before the ledger had only its recent entries: they become its start.
   * @param {any} b the balance record, put back by the caller
   * @param {{at: string, kind: string, ref: string, amount: number, balance: number}} entry
   */
  async addEntry(b, entry) {
    if (b.seq === undefined) {
      b.seq = 0;
      for (const old of b.entries) await this.storage.put(ledgerKey((b.seq += 1)), { seq: b.seq, ...old });
    }
    b.seq += 1;
    await this.storage.put(ledgerKey(b.seq), { seq: b.seq, ...entry });
    b.entries = [...b.entries, entry].slice(-MAX_ENTRIES);
  },

  /**
   * Every entry of the balance, oldest first, a page at a time (self-serve export, PRINCIPLES §3.1.1).
   * @param {string} _account
   * @param {{after?: number, limit?: number}} [page] entries after sequence number `after`
   */
  async ledger(_account, { after = 0, limit = LEDGER_PAGE } = {}) {
    const b = await this.billing();
    const n = Math.min(Math.max(1, Math.floor(limit) || LEDGER_PAGE), LEDGER_PAGE);
    const start = Math.max(0, Math.floor(after) || 0);
    // Before its first entry since the ledger began, a balance's recent entries are all there is.
    if (b.seq === undefined) {
      const entries = b.entries.map((e, i) => ({ seq: i + 1, ...e })).filter((e) => e.seq > start).slice(0, n);
      return { balance: b.balance, entries, next_after: start + entries.length < b.entries.length ? entries.at(-1).seq : null };
    }
    const entries = [...(await this.storage.list({ prefix: 'ledger:', startAfter: ledgerKey(start), limit: n })).values()];
    const last = entries.at(-1)?.seq ?? start;
    return { balance: b.balance, entries, next_after: last < b.seq ? last : null };
  },

  /**
   * Takes `amount` from the balance, or refuses with 402 and changes nothing.
   * @param {string} _account
   * @param {{amount: number, kind: string, ref: string}} charge
   * @param {number} now ms
   */
  async charge(_account, { amount, kind, ref }, now) {
    check(Number.isSafeInteger(amount) && amount > 0, 400, 'bad_amount', 'A charge is a positive whole number of micro-dollars');
    const b = await this.billing();
    if (b.balance < amount) throw new VaultError(402, 'insufficient_balance', 'Your balance does not cover this. Add to it, then try again.', { balance: b.balance, needed: amount });
    b.balance -= amount;
    await this.addEntry(b, { at: new Date(now).toISOString(), kind, ref, amount: -amount, balance: b.balance });
    await this.storage.put('billing', b);
    return { balance: b.balance };
  },

  /**
   * Adds `amount` to the balance, once per `ref` (a Stripe Checkout session, or a refund).
   * @param {string} _account
   * @param {{amount: number, kind: string, ref: string}} credit
   * @param {number} now ms
   */
  async credit(_account, { amount, kind, ref }, now) {
    check(Number.isSafeInteger(amount) && amount > 0 && typeof ref === 'string' && ref, 400, 'bad_amount', 'A credit is a positive whole number of micro-dollars with a reference');
    const b = await this.billing();
    if (await this.storage.get(`credit:${ref}`)) return { balance: b.balance, duplicate: true };
    b.balance += amount;
    await this.addEntry(b, { at: new Date(now).toISOString(), kind, ref, amount, balance: b.balance });
    await this.storage.put('billing', b);
    await this.storage.put(`credit:${ref}`, true);
    return { balance: b.balance };
  },
};

/**
 * Funding methods for SecretRecord: who pays for the secret and until when it is paid.
 */
export const fundingMethods = {
  /** Internal: called by the router, not by custodians. */
  async funding() {
    const meta = await this.meta();
    return { payer: meta.owner, paid_until: meta.paid_until || null };
  },

  /** Internal: records a year paid by the owner (from billing in the router). */
  async funded(paidUntil) {
    const meta = await this.meta();
    meta.paid_until = paidUntil;
    await this.log(meta, 'secret.funded', { paid_until: paidUntil });
    await this.storage.put('meta', meta);
    return { paid_until: paidUntil };
  },
};

/**
 * Makes sure a secret is paid for, renewing it from the payer's balance when its year is over.
 * @returns {Promise<boolean>} whether the secret is funded
 */
export async function ensureFunded(env, deps, secret, now) {
  const { payer, paid_until } = await deps.secret(secret).funding();
  if (!charged(env, payer) || !paid_until || Date.parse(paid_until) > now) return true;
  try {
    await deps.person(payer).charge(payer, { amount: PRICES.secret_year, kind: 'secret_year', ref: secret }, now);
  } catch (error) {
    if (error.code === 'insufficient_balance') return false;
    throw error;
  }
  await deps.secret(secret).funded(yearAfter(now));
  return true;
}
