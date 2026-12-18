/**
 * A secret's activity (R6, spec/requests.md §7): its audit chain, checked in this browser. The head
 * seen last is remembered, so a history rewritten since then is reported instead of shown as normal.
 * The head is what a drill record writes down (docs/ops/family-drill.md).
 */
import { verifyChain } from '/lib/packages/core/audit.js';
import { h } from './dom.js';
import { api } from './session.js';

const SHOWN = 12;
/** Why a notice was not sent (R10.2). */
const REASONS = { no_browser: 'no browser or email set up for notices', unfunded: 'not sent: the owner’s balance is empty', ledger_unavailable: 'not sent: payments could not be checked' };
const remembered = (secret) => `njm-head-${secret}`;

function readHead(secret) {
  try {
    return JSON.parse(localStorage.getItem(remembered(secret)) || 'null');
  } catch {
    return null;
  }
}

/** @param {any} secret the secret's view @param {Record<string, string>} names */
export async function activitySection(secret, names) {
  const { entries } = await api('GET', `/secrets/${secret.id}/audit`);
  const known = readHead(secret.id);
  const checked = verifyChain(entries, known && entries.length ? { known } : {});
  if (checked.ok && checked.head) localStorage.setItem(remembered(secret.id), JSON.stringify({ seq: checked.head.seq, hash: checked.head.hash }));
  const who = (body) => names[body?.by || body?.person || body?.requester] || body?.by || body?.person || body?.requester || '';
  return h('details#activity', null, h('summary', null, 'Activity'),
    checked.ok
      ? h('p', null, `The record of everything done with this secret checks out in this browser: ${entries.length} entries.`)
      : h('p.warn', null, `This secret’s record does not check out (${checked.reason}). Tell everyone involved, and do not approve anything until it is explained.`),
    checked.ok && checked.head ? h('p.small', null, 'Latest entry: ', h('code#audit-head', null, `${checked.head.seq}:${checked.head.hash.slice(0, 16)}`)) : null,
    h('ol.activity', { start: Math.max(0, entries.length - SHOWN) }, entries.slice(-SHOWN).map((e) => h('li', null, `${new Date(e.at).toLocaleString()}: ${e.kind}`, who(e.body) ? ` (${who(e.body)})` : '', REASONS[e.body?.reason] ? `: ${REASONS[e.body.reason]}` : ''))));
}
