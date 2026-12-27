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
import { PROCEDURE_ONLY } from '../../packages/core/index.js';
import { DAY_MS, MINUTE_MS, YEAR_MS } from '../../packages/core/index.js';
import { PRICE_TABLE } from '../../pricing/generated/prices.js';
import { apiError, check } from './errors.js';
import { LEASE_LOW } from './tally.js';
import { newBlock, useDue } from './use.js';
import { totals } from './usage.js';

export const MICRO = 1_000_000;

/**
 * What things cost, in whole micro-dollars (P10): generated from pricing/costs.yaml by `npm run pricing`.
 * secret_year keeps one secret for a year and document_mb_year one megabyte (or part of one) of a
 * document, both paid a year ahead (P13); secret_use is a further block of use in a secret's year (P15);
 * notice is one notice to one browser or phone.
 */
export const PRICES = Object.freeze(Object.fromEntries(Object.entries(PRICE_TABLE.skus).map(([id, s]) => [id, s.price_microdollars])));

/** Whether charging is on for this deployment. */
const billingOn = (env) => env.BILLING === 'on';

const listed = (value) => String(value || '').split(',').map((a) => a.trim()).filter(Boolean);

/** Whether this account pays at all. */
export function charged(env, account) {
  return billingOn(env) && !listed(env.FOUNDERS).includes(account) && !listed(env.SPONSORED).includes(account);
}

/** How many megabytes, or parts of one, a document of `bytes` is charged for. */
export const documentUnits = (bytes) => Math.max(1, Math.ceil(bytes / (1024 * 1024)));
/** What a document of `bytes` costs for a year. */
export const documentPrice = (bytes) => documentUnits(bytes) * PRICES.document_mb_year;

/** The public price list, with each price's cost and margin, and who runs this on what (§4.2.4, §4.1.6). */
export function priceList(env) {
  return { currency: 'usd', unit: 'micro-dollars', billing: billingOn(env) ? 'on' : 'off', prices: PRICES, ...PRICE_TABLE };
}

/** Entries kept together for the statement; every entry is also kept on its own (the ledger). */
const MAX_ENTRIES = 200;
/** The most ledger entries one export page holds. */
export const LEDGER_PAGE = 1000;
const ledgerKey = (seq) => `ledger:${String(seq).padStart(12, '0')}`;
/** Money to give back that tally has not confirmed yet, by reference. */
const OWED = 'owed:';
const OWED_RETRY_MS = 15 * MINUTE_MS;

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
   * @param {{amount: number, units?: number, kind: string, ref: string, once?: string}} charge `once` names something
   *   paid for only once, such as one year of one secret: a second charge for it takes nothing
   * @param {number} now ms
   */
  async charge(account, { once, ...charge }, now) {
    if (!once) return this.take(account, charge, now);
    this.taking ||= new Map();
    // Wait for the same charge already on its way to tally, then see whether it was paid.
    while (this.taking.has(once)) await this.taking.get(once).catch(() => {});
    const taking = (async () => {
      if (await this.storage.get(`once:${once}`)) return { balance: await this.allowance(account), duplicate: true };
      const taken = await this.take(account, charge, now);
      await this.storage.put(`once:${once}`, true);
      return taken;
    })();
    this.taking.set(once, taking);
    try {
      return await taking;
    } finally {
      this.taking.delete(once);
    }
  },

  /** One charge, whether or not it was made before. */
  async take(account, { amount, units = 1, kind, ref }, now) {
    check(Number.isSafeInteger(amount) && amount > 0, 'bad_amount', 'A charge is a positive whole number of micro-dollars');
    const paid = await this.meter.authorize(account, amount);
    if (!paid.ok) {
      check(paid.code === 'allowance_exhausted', 'ledger_unavailable', 'Payments cannot be checked right now. Nothing was charged; try again shortly.');
      throw apiError('insufficient_balance', 'Your balance does not cover this. Add to it, then try again.', { balance: paid.available_microdollars, needed: amount, required_microdollars: amount });
    }
    await this.wakeAt(paid.flush_at);
    // A large charge can use the whole lease. Renew it now, while tally answers, so that a later
    // outage does not stop notices. The charge stands whether or not this works.
    const left = await this.meter.state(account);
    if (left.remaining_microdollars < LEASE_LOW && left.allowance_microdollars >= LEASE_LOW) await this.meter.ensure(account, LEASE_LOW);
    return this.addEntry(account, { at: new Date(now).toISOString(), kind, ref, units, amount: -amount });
  },

  /**
   * Gives back a charge whose action did not happen, once per `ref`: first from what tally has not
   * been told of yet, then the rest by a credit from this service's revenue, retried until tally
   * confirms it.
   * @param {string} account
   * @param {{amount: number, units?: number, refunds: string, ref: string}} refund `refunds` is the charge's kind
   * @param {number} now ms
   */
  async refund(account, { amount, units = 1, refunds, ref }, now) {
    check(Number.isSafeInteger(amount) && amount > 0 && typeof ref === 'string' && ref, 'bad_amount', 'A refund is a positive whole number of micro-dollars with a reference');
    if (await this.storage.get(`credit:${ref}`)) return { balance: await this.allowance(account), duplicate: true };
    await this.storage.put(`credit:${ref}`, true);
    const { remainder_microdollars: owed } = await this.meter.refund(account, amount);
    if (owed) {
      await this.storage.put(OWED + ref, { account, amount: owed });
      await this.payOwed(now);
    }
    return this.addEntry(account, { at: new Date(now).toISOString(), kind: 'refund', refunds, ref, units, amount });
  },

  /** Asks tally to pay back what is owed; returns when to try again, or null when nothing is left. */
  async payOwed(now) {
    let left = false;
    for (const [key, { account, amount }] of await this.storage.list({ prefix: OWED })) {
      if (await this.tally.credit(account, amount, `notjustme:${account}:${key}`, 'refund')) {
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

  /** Adds what was charged since the last report to the monthly totals (src/vault/usage.js). */
  async reportUsage() {
    if (!this.usage) return;
    const { seq } = await this.history();
    const done = (await this.storage.get('reported')) || 0;
    if (seq === done) return;
    const entries = [...(await this.storage.list({ prefix: 'ledger:', startAfter: ledgerKey(done), limit: LEDGER_PAGE })).values()];
    await this.usage.add(totals(entries));
    await this.storage.put('reported', entries.at(-1).seq);
    if (entries.length === LEDGER_PAGE) await this.reportUsage();
  },

  /** The object's alarm: settles what is due with tally, retries what is owed and reports usage. */
  async settle(now, { all = false } = {}) {
    const { next_at } = await this.meter.flush(undefined, { all });
    await this.wakeAt(next_at ?? NaN);
    const owed = await this.payOwed(now);
    await this.reportUsage();
    return { settled: next_at === null && owed === null };
  },
};

/** How often to try again to renew a year that the allowance did not cover. */
const RENEW_RETRY_MS = 7 * DAY_MS;
const ended = (meta) => ['destroyed', 'purged'].includes(meta.status);

/** Internal: called by the router, not by custodians. */
export async function funding(record) {
  const meta = await record.meta();
  return { payer: meta.owner };
}

/**
 * Internal: the years that are over and not renewed. Whoever added a document pays for it while they
 * are in the secret; after that its owner does.
 * @param {import('./secret.js').SecretRecord} record
 * @param {number} now ms
 * @returns {Promise<{kind: string, payer: string, amount: number, ref: string, once: string, document?: string, block?: number, spent?: boolean}[]>} `spent`: the year's use is used up too
 */
export async function rentDue(record, now) {
  const meta = await record.meta();
  if (ended(meta)) return [];
  const over = (x) => x.paid_until && Date.parse(x.paid_until) <= now;
  const spent = useDue(meta, now) === now;
  const due = over(meta) ? [{ spent, kind: 'secret_year', payer: meta.owner, amount: PRICES.secret_year, ref: meta.id, once: `${meta.id}:${meta.paid_until}` }] : [];
  // A new year brings its own use, so a block is due only within a year that is paid for.
  const { block } = meta.use || {};
  if (!due.length && spent) due.push({ kind: 'secret_use', payer: meta.owner, amount: PRICES.secret_use, ref: meta.id, once: `${meta.id}:use:${block}`, block });
  const here = new Set(Object.values(meta.custodians).map((c) => c.account));
  for (const d of await record.store.documents()) {
    if (d.deleted_at || !over(d)) continue;
    due.push({ kind: 'document', payer: here.has(d.payer) ? d.payer : meta.owner, amount: documentPrice(d.size), units: documentUnits(d.size), ref: `doc:${meta.id}:${d.id}`, once: `${meta.id}:${d.id}:${d.paid_until}`, document: d.id });
  }
  return due;
}

/** Internal: records a year paid for the secret, or for one of its documents. */
export async function funded(record, paidUntil, document) {
  const meta = await record.meta();
  if (document) {
    const d = await record.store.readDocument(document);
    if (!d || d.deleted_at) return { paid_until: null };
    await record.store.saveDocument(document, { ...d, paid_until: paidUntil });
  } else {
    meta.paid_until = paidUntil;
    newBlock(meta, record.context.now());
  }
  await record.log(meta, 'secret.funded', { paid_until: paidUntil, ...(document ? { document } : {}) });
  await record.store.saveMeta(meta);
  await record.planRenewal();
  return { paid_until: paidUntil };
}

/** Wakes this object when the next year ends or more use is due, or in a week for what is unpaid. */
export async function planRenewal(record) {
  const meta = await record.meta();
  const now = record.context.now();
  const gates = meta.type === PROCEDURE_ONLY ? [...(await record.store.gateAlarms()).values()].map((at) => Math.max(now, at)) : [];
  if (ended(meta)) {
    if (gates.length) await record.store.setRenewalAlarm(Math.min(...gates));
    return;
  }
  const documents = (await record.store.documents()).filter((d) => !d.deleted_at);
  const due = [meta, ...documents].filter((x) => x.paid_until).map((x) => Date.parse(x.paid_until));
  const use = useDue(meta, now);
  if (use !== null) due.push(use);
  const alarms = [...gates, ...due.map((at) => (at > now ? at : now + RENEW_RETRY_MS))];
  if (alarms.length) await record.store.setRenewalAlarm(Math.min(...alarms));
}

/** Pays for one year that is over, or one more block of use, from its payer's balance; false when the balance is too low. */
async function renew(env, deps, secret, { payer, document, block, spent: _, ...charge }, now) {
  if (!charged(env, payer)) {
    if (block) await deps.secret(secret).moreUse(block, false);
    return true;
  }
  try {
    await deps.person(payer).charge(payer, charge, now);
  } catch (error) {
    if (error.code === 'insufficient_balance') return false;
    throw error;
  }
  if (!block) await deps.secret(secret).funded(yearAfter(now), document);
  // Someone else paid for this block first (payForUse): give this charge back.
  else if (!(await deps.secret(secret).moreUse(block, true))) await giveBack(deps, payer, charge, now);
  return true;
}

/** Gives back a charge for a block of use that someone else had already paid for. */
const giveBack = (deps, payer, { amount, once }, now) => deps.person(payer).refund(payer, { amount, refunds: 'secret_use', ref: `${once}:${payer}` }, now);

/**
 * Lets any custodian pay for the next block of a secret's use from their own balance, when its owner's
 * balance does not (^custodian-pays). Paying gives them nothing else. At most one block a day, as for
 * the owner (P15).
 * @param {string} account who pays: someone who is not a custodian learns nothing (404)
 * @returns {Promise<{block: number, charged: number}>} the block now running, and what it cost them
 */
export async function payForUse(env, deps, secret, account, now) {
  const record = deps.secret(secret);
  const { person, block } = await record.useBlock(account);
  const charge = { kind: 'secret_use', amount: PRICES.secret_use, ref: secret, once: `${secret}:use:${block}` };
  const paying = charged(env, account);
  if (paying) await deps.person(account).charge(account, charge, now);
  if (await record.moreUse(block, paying, person)) return { block: block + 1, charged: paying ? charge.amount : 0 };
  if (paying) await giveBack(deps, account, charge, now);
  return { block: block + 1, charged: 0 };
}

/**
 * Makes sure a secret itself is paid for, renewing it if its year is over and was not renewed then.
 * @returns {Promise<boolean>} whether the secret is funded
 */
export async function ensureFunded(env, deps, secret, now) {
  const due = (await deps.secret(secret).rentDue(now)).find((d) => d.kind === 'secret_year');
  return !due || renew(env, deps, secret, due, now);
}

/**
 * Makes sure a secret's use is paid for before a new request adds to it. If the last block is used up,
 * this buys another, or the new year if that is due (P15).
 * @param {string} account who asks: someone who is not a custodian learns nothing (404)
 * @returns {Promise<boolean>} whether it is
 */
export async function ensureUse(env, deps, secret, account, now) {
  const due = (await deps.secret(secret).rentDue(now)).find((d) => d.kind === 'secret_use' || d.spent);
  if (!due) return true;
  await deps.secret(secret).accounts(account);
  return renew(env, deps, secret, due, now);
}

/**
 * Renews every year that is over, for a secret and its documents, and pays for more use (the secret's alarm). What cannot be
 * paid for is kept all the same (P7) and tried again in a week; the new year then starts when it is
 * paid, so nobody is charged for the time between.
 */
export async function renewAll(env, deps, secret, now) {
  for (const due of await deps.secret(secret).rentDue(now)) {
    await renew(env, deps, secret, due, now).catch((error) => {
      if (error.code !== 'ledger_unavailable') console.error(JSON.stringify({ level: 'error', where: 'renewAll', message: error.message }));
    });
  }
  await deps.secret(secret).planRenewal();
}
