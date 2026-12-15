/**
 * Prepaid use (task PL1, R10.7, P7, decision P10). Amounts are integer micro-dollars
 * (1 USD = 1,000,000), as in devicebasedauth.org. Costs are paid in advance from the payer's allowance
 * in tally (src/vault/tally.js), which people see as their balance;
 * a lack of balance only refuses things that cost money (new secrets, documents, paid notices) and
 * never lets a request through, blocks an approval, or destroys a secret (P7).
 *
 * BILLING=on turns charging on. Accounts in FOUNDERS or SPONSORED are never charged: during the family
 * launch the owner pays the infrastructure directly (P7). Secrets created while billing was off carry
 * no paid-until date and stay funded.
 */
import { check, VaultError } from './errors.js';
import { LEASE_LOW } from './tally.js';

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

/**
 * List prices of what each thing uses, in micro-dollars per unit, for the price-floor tests
 * (billing.test.js): Cloudflare Workers Paid. tally adds card costs to a top-up at cost, so they are
 * not here. The DBA figure is an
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
  return { currency: 'usd', unit: 'micro-dollars', billing: billingOn(env) ? 'on' : 'off', prices: PRICES };
}

/** Entries kept together for the statement; every entry is also kept on its own (the ledger). */
const MAX_ENTRIES = 200;
/** The most ledger entries one export page holds. */
export const LEDGER_PAGE = 1000;
const ledgerKey = (seq) => `ledger:${String(seq).padStart(12, '0')}`;
/** Money to give back that tally has not confirmed yet, by reference. */
const OWED = 'owed:';
const OWED_RETRY_MS = 15 * 60_000;
const YEAR_MS = 365 * 24 * 3600 * 1000;

/** One year after `from` (ms), as ISO. */
export const yearAfter = (from) => new Date(from + YEAR_MS).toISOString();

/**
 * Money methods for PersonRecord (one per DBA account, in its CustodianDO). The money itself is the
 * person's allowance in tally (src/vault/tally.js); this keeps the history of what it was spent on.
 */
export const billingMethods = {
  /** The history: `{ seq, entries }`, the number of the last entry and the recent ones. */
  async history() {
    return (await this.storage.get('billing')) || { seq: 0, entries: [] };
  },

  /** What the person may still spend here, as far as this object knows. */
  async allowance(account) {
    return (await this.meter.state(account)).allowance_microdollars;
  },

  /**
   * The allowance left and the recent entries.
   * @param {string} account
   * @param {{refresh?: boolean}} [options] refresh asks tally first, because money added there says
   *   nothing here; `ledger_available` is false when tally did not answer
   */
  async billing(account, { refresh = false } = {}) {
    const answered = refresh ? (await this.meter.refresh(account)).ok : true;
    return { balance: await this.allowance(account), entries: (await this.history()).entries, ledger_available: answered };
  },

  /** Adds an entry to the full ledger, numbered from 1, and to the recent entries. */
  async addEntry(account, entry) {
    const balance = await this.allowance(account);
    const h = await this.history();
    const seq = h.seq + 1;
    const full = { ...entry, balance };
    await this.storage.put(ledgerKey(seq), { seq, ...full });
    await this.storage.put('billing', { seq, entries: [...h.entries, full].slice(-MAX_ENTRIES) });
    return { balance };
  },

  /**
   * Every entry, oldest first, a page at a time (self-serve export, PRINCIPLES §3.1.1).
   * @param {string} account
   * @param {{after?: number, limit?: number}} [page] entries after sequence number `after`
   */
  async ledger(account, { after = 0, limit = LEDGER_PAGE } = {}) {
    const { seq } = await this.history();
    const entries = [...(await this.storage.list({ prefix: 'ledger:', startAfter: ledgerKey(after), limit: Math.min(limit, LEDGER_PAGE) })).values()];
    const last = entries.at(-1)?.seq ?? after;
    return { balance: await this.allowance(account), entries, next_after: last < seq ? last : null };
  },

  /**
   * Takes `amount` from the person's allowance, or refuses and changes nothing: 402 when the
   * allowance does not cover it, 503 when tally has to be asked and does not answer.
   * @param {string} account
   * @param {{amount: number, kind: string, ref: string}} charge
   * @param {number} now ms
   */
  async charge(account, { amount, kind, ref }, now) {
    check(Number.isSafeInteger(amount) && amount > 0, 400, 'bad_amount', 'A charge is a positive whole number of micro-dollars');
    const paid = await this.meter.authorize(account, amount);
    if (!paid.ok) {
      check(paid.code === 'allowance_exhausted', 503, 'ledger_unavailable', 'Payments cannot be checked right now. Nothing was charged; try again shortly.');
      throw new VaultError(402, 'insufficient_balance', 'Your balance does not cover this. Add to it, then try again.', { balance: paid.available_microdollars, needed: amount, required_microdollars: amount });
    }
    await this.wakeAt(paid.flush_at);
    // A large charge can use the whole lease. Renew it now, while tally answers, so that a later
    // outage does not stop notices. The charge stands whether or not this works.
    const left = await this.meter.state(account);
    if (left.remaining_microdollars < LEASE_LOW && left.allowance_microdollars >= LEASE_LOW) await this.meter.ensure(account, LEASE_LOW);
    return this.addEntry(account, { at: new Date(now).toISOString(), kind, ref, amount: -amount });
  },

  /**
   * Gives back a charge whose action did not happen, once per `ref`: first from what tally has not
   * been told of yet, then the rest by a credit from this service's revenue, retried until tally
   * confirms it.
   * @param {string} account
   * @param {{amount: number, kind?: string, ref: string}} refund
   * @param {number} now ms
   */
  async refund(account, { amount, kind = 'refund', ref }, now) {
    check(Number.isSafeInteger(amount) && amount > 0 && typeof ref === 'string' && ref, 400, 'bad_amount', 'A refund is a positive whole number of micro-dollars with a reference');
    if (await this.storage.get(`credit:${ref}`)) return { balance: await this.allowance(account), duplicate: true };
    await this.storage.put(`credit:${ref}`, true);
    const { remainder_microdollars: owed } = await this.meter.refund(account, amount);
    if (owed) {
      await this.storage.put(OWED + ref, { account, amount: owed, kind });
      await this.payOwed(now);
    }
    return this.addEntry(account, { at: new Date(now).toISOString(), kind, ref, amount });
  },

  /** Asks tally to pay back what is owed; returns when to try again, or null when nothing is left. */
  async payOwed(now) {
    let left = false;
    for (const [key, { account, amount, kind }] of await this.storage.list({ prefix: OWED })) {
      if (await this.tally.credit(account, amount, `notjustme:${account}:${key}`, kind)) {
        await this.storage.delete(key);
        await this.meter.refresh(account);
      } else left = true;
    }
    if (left) await this.wakeAt(now + OWED_RETRY_MS);
    return left ? now + OWED_RETRY_MS : null;
  },

  /** Wakes this object by `at` (ms), or sooner if it already planned to. */
  async wakeAt(at) {
    if (!Number.isFinite(at)) return;
    const planned = await this.storage.getAlarm();
    if (planned === null || planned > at) await this.storage.setAlarm(at);
  },

  /** The object's alarm: settles what is due with tally and retries what is owed. */
  async settle(now, { all = false } = {}) {
    const { next_at } = await this.meter.flush(undefined, { all });
    await this.wakeAt(next_at ?? NaN);
    const owed = await this.payOwed(now);
    return { settled: next_at === null && owed === null };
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
