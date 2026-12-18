/**
 * The prepaid balance (task PL1): what is left of the person's allowance in tally, what it was spent
 * on, and a link to tally to add to it, on the web only. Amounts are micro-dollars from the API, shown as dollars.
 */
import { h, show } from './dom.js';
import { api } from './session.js';
import { nativePlatform } from './native.js';

/** Micro-dollars as dollars: whole cents as cents, anything finer with every digit it needs. */
export function dollars(micro) {
  const abs = Math.abs(micro);
  const text = `$${abs % 10_000 === 0 || abs >= 1_000_000 ? (abs / 1e6).toFixed(2) : (abs / 1e6).toFixed(6).replace(/0+$/, '')}`;
  return micro < 0 ? `-${text}` : text;
}

/** The apps never sell balance or point to where it is sold (store payment rules, docs/ops/store-forms.md). */
const inApp = () => nativePlatform() !== null;

const KINDS = { secret_year: 'A year of a secret', secret_use: 'More use of a secret', notice: 'Notices', email_notice: 'Notices by email', document: 'A document', refund: 'Refund' };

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

export async function balanceView() {
  const b = await api('GET', '/me/billing');
  return show(
    h('h1', { tabindex: -1 }, 'Balance'),
    b.charged ? h('p#balance', null, h('strong', null, dollars(b.balance))) : h('p', null, 'Your account is not charged.'),
    h('p', null, `A secret costs ${dollars(b.prices.secret_year)} a year. Each notice to a browser costs ${dollars(b.prices.notice)}, and each by email ${dollars(b.prices.email_notice)}. A document costs ${dollars(b.prices.document_mb_year)} per megabyte a year. Each year is paid ahead, when it starts. A secret used far more than most pays ${dollars(b.prices.secret_use)} for each further block of use.`),
    h('p.small', null, 'If the balance runs out, nothing is lost and no request goes through without its approvals. Notices stop, and you cannot create new secrets, until there is balance again.'),
    b.ledger_available ? null : h('p.warn', null, 'The balance could not be checked just now, so it may be out of date.'),
    b.charged && !inApp() ? h('p', null, h('a.button#top-up', { href: b.topup_url, target: '_blank', rel: 'noopener' }, 'Add money in tally'), h('span.small', null, ' tally keeps your money for every devicebasedauth.org service. Add money there, then give Not Just Me an allowance. It shows here when you open this page again.')) : null,
    h('h2', null, 'Recent'),
    b.entries.length ? h('ul', null, b.entries.map((e) => h('li', null, `${new Date(e.at).toLocaleDateString()}: ${KINDS[e.kind] || e.kind} ${dollars(e.amount)}`))) : h('p', null, 'Nothing yet.'),
    h('p', null, h('a', { href: '#/' }, 'Back')),
  );
}
