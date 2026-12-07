/**
 * The prepaid balance (STATUS PL1): what is left, what it was spent on, and adding to it through
 * Stripe's own payment page, on the web only. Amounts are micro-dollars from the API, shown as dollars.
 */
import { h, show } from './dom.js';
import { api } from './session.js';
import { nativePlatform } from './native.js';

/** Micro-dollars as dollars, with cents (or hundredths of a cent for small amounts). */
export function dollars(micro) {
  const abs = Math.abs(micro);
  const text = abs !== 0 && abs < 10_000 ? `$${(abs / 1e6).toFixed(4)}` : `$${(abs / 1e6).toFixed(2)}`;
  return micro < 0 ? `-${text}` : text;
}

/** The apps never sell balance or point to where it is sold (store payment rules, docs/ops/store-forms.md). */
const inApp = () => nativePlatform() !== null;

const KINDS = { top_up: 'Added', secret_year: 'A year of a secret', notice: 'Notices', document: 'A document', refund: 'Refund' };

/** One line for the home screen, or null when the account is not charged. */
export async function balanceLine() {
  const b = await api('GET', '/me/billing').catch(() => null);
  if (!b?.charged) return null;
  return h('p', null, `Balance: ${dollars(b.balance)} `, h('a', { href: '#/balance' }, inApp() ? 'See what it paid for' : 'Add or see what it paid for'));
}

/** What creating a secret costs, for the new-secret form. */
export async function createQuote() {
  const b = await api('GET', '/me/billing').catch(() => null);
  if (!b?.charged) return null;
  const price = b.prices.secret_year;
  return h('p.small#quote', null, `Costs ${dollars(price)} for the first year, from your balance of ${dollars(b.balance)}.`, b.balance < price ? [' ', inApp() ? 'It is too low.' : h('a', { href: '#/balance' }, 'Add to it first')] : '');
}

/** @param {(label: string, fn: () => Promise<any>) => Promise<any>} act */
export async function balanceView(act) {
  const b = await api('GET', '/me/billing');
  const paid = location.hash.includes('paid=1');
  const amounts = [5, 20, 50].map((d) => d * 1e6).filter((a) => a >= b.top_up.min && a <= b.top_up.max);
  return show(
    h('h1', { tabindex: -1 }, 'Balance'),
    paid ? h('p', null, 'Thank you. Your payment shows here once Stripe confirms it, usually within a minute.') : null,
    b.charged ? h('p#balance', null, h('strong', null, dollars(b.balance))) : h('p', null, 'Your account is not charged.'),
    h('p', null, `A secret costs ${dollars(b.prices.secret_year)} a year. Each notice to a browser costs ${dollars(b.prices.notice)}. A document costs ${dollars(b.prices.document_mb)} per megabyte, once, when it is added.`),
    h('p.small', null, 'If the balance runs out, nothing is lost and no request goes through without its approvals. Notices stop, and you cannot create new secrets, until there is balance again.'),
    b.charged && b.payments && !inApp() ? h('p', null, amounts.map((a) => h('button', { onclick: async () => {
      const { url } = await act('Opening Stripe', () => api('POST', '/me/billing/checkout', { body: { amount: a } }));
      location.assign(url);
    } }, `Add ${dollars(a)}`))) : null,
    b.charged && !b.payments && !inApp() ? h('p.warn', null, 'Payments are not set up on this site yet.') : null,
    h('h2', null, 'Recent'),
    b.entries.length ? h('ul', null, b.entries.map((e) => h('li', null, `${new Date(e.at).toLocaleDateString()}: ${KINDS[e.kind] || e.kind} ${dollars(e.amount)}`))) : h('p', null, 'Nothing yet.'),
    h('p', null, h('a', { href: '#/' }, 'Back')),
  );
}
