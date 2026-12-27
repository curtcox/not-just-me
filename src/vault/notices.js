/**
 * Notices about requests (task V3, R10.2), sent after the event by Web Push to each target's
 * registered browsers. What a notice says stays short, because lock screens show it: who asks and
 * which secret, never the purpose or anything secret. Results go into the secret's audit chain.
 * People who confirmed an address also get each notice by email (src/vault/email.js), priced apart.
 */
import { broadcast, noticeText } from './push.js';
import { charged, ensureFunded, PRICES } from './billing.js';
import { emailConfigured, sendNoticeEmail } from './email.js';
import { noticeAddress } from './person-email.js';

/**
 * Pays for `count` notices from the owner's balance; false when it cannot (PL1).
 * @param {'notice' | 'email_notice'} [kind] by push, or by email
 */
async function paidFor(env, deps, secret, count, now, kind = 'notice') {
  if (!count) return true;
  if (!(await ensureFunded(env, deps, secret, now))) return false;
  const { payer } = await deps.secret(secret).funding();
  if (!charged(env, payer)) return true;
  try {
    await deps.person(payer).charge(payer, { amount: PRICES[kind] * count, units: count, kind, ref: secret }, now);
    return true;
  } catch (error) {
    if (error.code === 'insufficient_balance') return false;
    throw error;
  }
}

/** Where one person's notices go: their browsers and phones, and their confirmed address if email works here. */
export function channelsOf(env, profile) {
  return { subscriptions: profile.subscriptions || [], address: emailConfigured(env) ? noticeAddress(profile) : null };
}

/**
 * Pays for the notices to everyone in `planned`, by push and by email apart (PL1). Returns, for each
 * channel, null when paid or why not ('unfunded', 'ledger_unavailable').
 * @param {{subscriptions: any[], address: string | null}[]} planned
 * @param {boolean} [free] a duress alert is always sent, and never charged
 */
export async function payChannels(env, deps, secret, planned, now, free = false) {
  const why = (count, kind) => (free || !count ? null : paidFor(env, deps, secret, count, now, kind).then((ok) => (ok ? null : 'unfunded'), (error) => {
    if (error.code === 'ledger_unavailable') return error.code;
    throw error;
  }));
  return {
    push: await why(planned.reduce((n, p) => n + p.subscriptions.length, 0), 'notice'),
    email: await why(planned.filter((p) => p.address).length, 'email_notice'),
  };
}

/**
 * Sends one message to one person by every channel that is paid for. Never throws.
 * @returns {Promise<{result: {sent: number, failed: number, statuses: number[], email?: boolean, reason?: string}, gone: string[]}>}
 *   `email`: whether the email went, when there was one; `gone`: subscriptions to drop
 */
export async function deliver(env, { subscriptions, address }, message, unpaid, now = Date.now()) {
  if (!subscriptions.length && !address) return { result: { sent: 0, failed: 0, statuses: [], reason: 'no_browser' }, gone: [] };
  const sends = [];
  if (subscriptions.length && !unpaid.push) sends.push(broadcast(env, subscriptions, message, now));
  if (address && !unpaid.email) sends.push(sendNoticeEmail(env, address, message, now).then((r) => [r]));
  const sent = (await Promise.all(sends)).flat();
  const email = sent.find((x) => x.email);
  const result = { sent: sent.filter((x) => x.ok).length, failed: sent.filter((x) => !x.ok).length, statuses: sent.map((x) => x.status), ...(email ? { email: email.ok } : {}) };
  if (!sent.length) result.reason = unpaid.push || unpaid.email;
  else if (address && unpaid.email) result.email_reason = unpaid.email;
  return { result, gone: sent.filter((x) => x.gone).map((x) => x.id) };
}

/** The message for an event. */
export function message(event, { label, requester, kind }, url, { watched = false } = {}) {
  const what = noticeText(label, 48);
  const who = noticeText(requester, 40);
  const texts = {
    opened: kind === 'gate' ? `${who} asks to allow an action through ${what}` : kind === 'change' ? `${who} proposes a change to ${what}` : kind === 'destroy' ? `${who} proposes to destroy ${what}. Open this to stop it.` : kind === 'rotate' ? `${who} asks to replace ${what} with a new value` : kind === 'drill' ? `${who} started a drill for ${what}` : watched ? `${who} asks to use ${what}. If you are well, open this to check in and stop it.` : `${who} asks to use ${what}`,
    duress: `${who} approved a request for ${what} under duress. Open this to stop it.`,
    ready: `Approved: you can ${kind === 'drill' ? 'finish the drill for' : 'reveal'} ${what}`,
    closed: `Your request for ${what} has ended`,
    released: kind === 'gate' ? `${who} released an approval through ${what}` : `${who} used ${what}`,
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
      planned.push({ target, person, ...channelsOf(env, await person.profile(target.account)) });
    }
    // Notices are paid for by the secret's owner (PL1). Without balance, or while tally
    // cannot be asked and the lease has run out, they are not sent, and are
    // recorded as undelivered; nothing else about the request changes (P7).
    // A duress alert is always sent, and never recorded where everyone can read it (src/vault/duress.js).
    const unpaid = await payChannels(env, deps, secret, planned, now, event === 'duress');
    for (const { target, person, ...channels } of planned) {
      // The person a dead man's switch watches hears how to stop it: a check-in link.
      const { result, gone } = await deliver(env, channels, target.person === info.watched ? message(event, info, msg.url, { watched: true }) : msg, unpaid, now);
      for (const id of gone) await person.removeSubscription(target.account, id);
      results.push({ person: target.person, event, ...result });
    }
    if (results.length && event !== 'duress') await record.recordNotices(digest, results);
    return results;
  } catch (error) {
    console.error(JSON.stringify({ level: 'error', where: 'notify', message: error.message }));
    return [];
  }
}
