/**
 * Notices about requests (STATUS V3, R10.2), sent after the event by Web Push to each target's
 * registered browsers. What a notice says stays short, because lock screens show it: who asks and
 * which secret, never the purpose or anything secret. Results go into the secret's audit chain.
 * Email arrives once the owner chooses a provider (STATUS V3).
 */
import { broadcast, noticeText } from './push.js';

/** The message for an event. */
export function message(event, { label, requester, kind }, url, { watched = false } = {}) {
  const what = noticeText(label, 48);
  const who = noticeText(requester, 40);
  const texts = {
    opened: kind === 'change' ? `${who} proposes a change to ${what}` : kind === 'destroy' ? `${who} proposes to destroy ${what}. Open this to stop it.` : kind === 'rotate' ? `${who} asks to replace ${what} with a new value` : kind === 'drill' ? `${who} started a drill for ${what}` : watched ? `${who} asks to use ${what}. If you are well, open this to check in and stop it.` : `${who} asks to use ${what}`,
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
 * @param {'opened' | 'ready' | 'closed' | 'released'} event
 */
export async function notify(env, deps, secret, digest, event) {
  try {
    const record = deps.secret(secret);
    const info = await record.noticeTargets(digest, event);
    const msg = message(event, info, `/app/#/s/${secret}/r/${digest}`);
    const results = [];
    for (const target of info.targets) {
      const person = deps.person(target.account);
      const subscriptions = (await person.profile(target.account)).subscriptions || [];
      if (!subscriptions.length) {
        results.push({ person: target.person, event, sent: 0, failed: 0, statuses: [], reason: 'no_browser' });
        continue;
      }
      // The person a dead man's switch watches hears how to stop it: a check-in link.
      const sent = await broadcast(env, subscriptions, target.person === info.watched ? message(event, info, msg.url, { watched: true }) : msg);
      for (const s of sent.filter((x) => x.gone)) await person.removeSubscription(target.account, s.id);
      results.push({ person: target.person, event, sent: sent.filter((x) => x.ok).length, failed: sent.filter((x) => !x.ok).length, statuses: sent.map((x) => x.status) });
    }
    if (results.length) await record.recordNotices(digest, results);
    return results;
  } catch (error) {
    console.error(JSON.stringify({ level: 'error', where: 'notify', message: error.message }));
    return [];
  }
}
