/**
 * Notices about requests (task V3, R10.2), sent after the event by Web Push to each target's
 * registered browsers. What a notice says stays short, because lock screens show it: who asks and
 * which secret, never the purpose or anything secret. Results go into the secret's audit chain.
 * Email arrives once the owner chooses a provider (task V3).
 */
import { broadcast, noticeText } from './push.js';
import { charged, ensureFunded, PRICES } from './billing.js';

/** Pays for `count` notices from the owner's balance; false when it cannot (PL1). */
export async function paidFor(env, deps, secret, count, now) {
  if (!count) return true;
  if (!(await ensureFunded(env, deps, secret, now))) return false;
  const { payer } = await deps.secret(secret).funding();
  if (!charged(env, payer)) return true;
  try {
    await deps.person(payer).charge(payer, { amount: PRICES.notice * count, units: count, kind: 'notice', ref: secret }, now);
    return true;
  } catch (error) {
    if (error.code === 'insufficient_balance') return false;
    throw error;
  }
}

/** The message for an event. */
export function message(event, { label, requester, kind }, url, { watched = false } = {}) {
  const what = noticeText(label, 48);
  const who = noticeText(requester, 40);
  const texts = {
    opened: kind === 'change' ? `${who} proposes a change to ${what}` : kind === 'destroy' ? `${who} proposes to destroy ${what}. Open this to stop it.` : kind === 'rotate' ? `${who} asks to replace ${what} with a new value` : kind === 'drill' ? `${who} started a drill for ${what}` : watched ? `${who} asks to use ${what}. If you are well, open this to check in and stop it.` : `${who} asks to use ${what}`,
    duress: `${who} approved a request for ${what} under duress. Open this to stop it.`,
    ready: `Approved: you can ${kind === 'drill' ? 'finish the drill for' : 'reveal'} ${what}`,
    closed: `Your request for ${what} has ended`,
    released: `${who} used ${what}`,
  };
  return { title: 'Not Just Me', body: texts[event], url, tag: `${event}:${url}` };
}

/**
 * Sends the notices for one request event and records the results. Never throws.
 * @param {Record<string, any>} env
 * @param {import('./service.js').Deps} deps
 * @param {string} secret
 * @param {string} digest
 * @param {'opened' | 'ready' | 'closed' | 'released' | 'duress'} event
 */
export async function notify(env, deps, secret, digest, event) {
  try {
    const record = deps.secret(secret);
    const info = await record.noticeTargets(digest, event);
    const msg = message(event, info, `/app/#/s/${secret}/r/${digest}`);
    const results = [];
    const now = Date.now();
    const planned = [];
    for (const target of info.targets) {
      const person = deps.person(target.account);
      planned.push({ target, person, subscriptions: (await person.profile(target.account)).subscriptions || [] });
    }
    // Notices are paid for by the secret's owner (PL1). Without balance, or while tally
    // cannot be asked and the lease has run out, they are not sent, and are
    // recorded as undelivered; nothing else about the request changes (P7).
    // A duress alert is always sent, and never recorded where everyone can read it (src/vault/duress.js).
    const count = planned.reduce((n, p) => n + p.subscriptions.length, 0);
    const unpaid = event === 'duress' ? null : await paidFor(env, deps, secret, count, now).then((ok) => (ok ? null : 'unfunded'), (error) => {
      if (error.code === 'ledger_unavailable') return error.code;
      throw error;
    });
    for (const { target, person, subscriptions } of planned) {
      if (!subscriptions.length || unpaid) {
        results.push({ person: target.person, event, sent: 0, failed: 0, statuses: [], reason: subscriptions.length ? unpaid : 'no_browser' });
        continue;
      }
      // The person a dead man's switch watches hears how to stop it: a check-in link.
      const sent = await broadcast(env, subscriptions, target.person === info.watched ? message(event, info, msg.url, { watched: true }) : msg);
      for (const s of sent.filter((x) => x.gone)) await person.removeSubscription(target.account, s.id);
      results.push({ person: target.person, event, sent: sent.filter((x) => x.ok).length, failed: sent.filter((x) => !x.ok).length, statuses: sent.map((x) => x.status) });
    }
    if (results.length && event !== 'duress') await record.recordNotices(digest, results);
    return results;
  } catch (error) {
    console.error(JSON.stringify({ level: 'error', where: 'notify', message: error.message }));
    return [];
  }
}
