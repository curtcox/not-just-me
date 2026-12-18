/**
 * What was sold each month, to check the cost model against Cloudflare's invoices
 * (^refunds-disputes, PRINCIPLES §4.1.7; `npm run pricing:reconcile`). It holds only totals by month
 * and price: no account, secret or time of day. Each person's object reports what it charged when it
 * settles with tally (src/vault/billing.js), so the count costs nothing per charge and is complete
 * about a week after a month ends.
 */
import { check, VaultError } from './errors.js';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
/** The price (pricing/costs.yaml) each kind of ledger entry is for. */
const SKUS = { secret_year: 'secret_year', secret_use: 'secret_use', notice: 'notice', email_notice: 'email_notice', document: 'document_mb_year' };

/**
 * Totals of ledger entries by month and price. A refund takes away what it gives back.
 * @param {{at: string, kind: string, refunds?: string, units?: number, amount: number}[]} entries
 * @returns {Record<string, Record<string, {events: number, revenue_micros: number}>>}
 */
export function totals(entries) {
  const months = {};
  for (const e of entries) {
    const sku = SKUS[e.refunds || e.kind];
    if (!sku) continue;
    const month = (months[e.at.slice(0, 7)] ||= {});
    const total = (month[sku] ||= { events: 0, revenue_micros: 0 });
    total.events += e.refunds ? -(e.units || 1) : e.units || 1;
    total.revenue_micros -= e.amount;
  }
  return months;
}

/** One registry for the whole service (UsageDO). */
export class UsageRecord {
  /** @param {{get: Function, put: Function}} storage */
  constructor(storage) {
    this.storage = storage;
  }

  /** Adds one report's totals. */
  async add(months) {
    for (const [month, skus] of Object.entries(months)) {
      const sum = (await this.storage.get(`m:${month}`)) || {};
      for (const [sku, t] of Object.entries(skus)) {
        const s = (sum[sku] ||= { events: 0, revenue_micros: 0 });
        s.events += t.events;
        s.revenue_micros += t.revenue_micros;
      }
      await this.storage.put(`m:${month}`, sum);
    }
    return { ok: true };
  }

  /** One month's totals, as SubEtha's reconciler reads them. */
  async month(month) {
    return { from: month, to: month, skus: (await this.storage.get(`m:${month}`)) || {} };
  }
}

/** Compares two strings in time that does not depend on where they differ. */
function same(a, b) {
  const [x, y] = [a, b].map((s) => new TextEncoder().encode(s));
  let diff = x.length ^ y.length;
  for (let i = 0; i < x.length; i += 1) diff |= x[i] ^ (y[i] ?? 0);
  return diff === 0;
}

export const USAGE_HANDLERS = {
  // For the operator only: OPERATOR_TOKEN is a Worker secret, and without it the route does not exist.
  'operator-usage': async ({ query, headers, deps, env }) => {
    const token = env.OPERATOR_TOKEN;
    if (typeof token !== 'string' || token.length < 32 || !deps.usage || !same(headers.get('x-operator-token') || '', token)) throw new VaultError(404, 'not_found', 'Not found');
    const month = query.get('month') || '';
    check(MONTH.test(month), 400, 'bad_month', 'month is YYYY-MM');
    return deps.usage().month(month);
  },
};
