/**
 * Check-in reminders for dead man's switches (task W3, spec/procedure.md §3 `liveness`). The person
 * a switch watches is reminded by push a week and a day before the switch could let others use the
 * secret, so it never fires because they forgot. The apps also schedule the same reminders on the
 * phone (spec/native.md §5); these reach browsers, and phones the apps have not been opened on.
 *
 * One `ReminderDO` keeps an entry per watched secret: who, their account, and when the switch fires.
 * The router refreshes a secret's entry after every change to it (`syncReminder`), and an hourly Cron
 * Trigger sends what is due (`runReminders`). Reminders are paid for and recorded like other notices.
 */
import { broadcast, noticeText } from './push.js';
import { paidFor } from './notices.js';

const DAY = 86400e3;
/** Days before the switch fires that the watched person is reminded, most urgent last. */
export const REMIND_DAYS = [7, 1];

/** The reminder a watched person gets. The label is all it says about the secret. */
export function reminderMessage(label, days, secret) {
  return {
    title: 'Time to check in',
    body: `“${noticeText(label, 48)}” can be used by others if you do not check in within ${days === 1 ? 'a day' : `${days} days`}. Open this to check in.`,
    url: `/app/#/s/${secret}`,
    tag: `checkin:${secret}`,
  };
}

/** The registry of watched secrets, kept in one Durable Object. */
export class ReminderRecord {
  /** @param {any} storage */
  constructor(storage) {
    this.storage = storage;
  }

  /**
   * Adds or updates a secret's entry. A new due time (a check-in, a changed switch) starts the
   * reminders again.
   * @param {{secret: string, person: string, account: string, label: string, due_at: number}} entry
   */
  async watch(entry) {
    const old = await this.storage.get(`w:${entry.secret}`);
    const sent = old && old.due_at === entry.due_at ? old.sent : [];
    await this.storage.put(`w:${entry.secret}`, { ...entry, sent });
  }

  /** Drops a secret that no longer watches anyone. @param {string} secret */
  async unwatch(secret) {
    await this.storage.delete(`w:${secret}`);
  }

  /** @param {string} secret */
  async entry(secret) {
    return (await this.storage.get(`w:${secret}`)) || null;
  }

  /**
   * The reminders due now: for each entry, the most urgent stage reached and not yet sent, before
   * the switch fires. A stage missed while reminders were down is not sent late once a later one is due.
   * @param {number} now ms
   */
  async due(now) {
    const out = [];
    for (const e of (await this.storage.list({ prefix: 'w:' })).values()) {
      if (now >= e.due_at) continue;
      const reached = REMIND_DAYS.filter((d) => now >= e.due_at - d * DAY && !e.sent.includes(d));
      if (reached.length) out.push({ ...e, days: Math.min(...reached) });
    }
    return out;
  }

  /**
   * Marks a stage, and every earlier one, as sent for the due time it was for.
   * @param {string} secret @param {number} days @param {number} dueAt
   */
  async markSent(secret, days, dueAt) {
    const e = await this.storage.get(`w:${secret}`);
    if (!e || e.due_at !== dueAt) return;
    e.sent = [...new Set([...e.sent, ...REMIND_DAYS.filter((d) => d >= days)])];
    await this.storage.put(`w:${secret}`, e);
  }
}

/** @type {ThisType<import('./secret.js').SecretRecord> & Record<string, Function>} */
export const remindering = {
  /** Who this secret's dead man's switch watches, and when it fires; null if none. */
  async livenessWatch() {
    const meta = await this.meta();
    if (meta.status !== 'active' || !meta.version) return null;
    const { liveness } = (await this.version(meta.version)).procedure;
    const watched = liveness && meta.custodians[liveness.person];
    if (!watched?.account) return null;
    const since = Date.parse(meta.checkins?.[liveness.person] || meta.created_at);
    return { secret: meta.id, person: liveness.person, account: watched.account, label: meta.label, due_at: since + liveness.after_days * DAY };
  },

  /**
   * Records a reminder's delivery in the audit chain (R10.2), like any notice.
   * @param {{person: string, days: number, sent: number, failed: number, statuses: number[], reason?: string}} result
   */
  async recordReminder(result) {
    const meta = await this.meta();
    await this.log(meta, result.sent && !result.failed ? 'notice.delivered' : 'notice.failed', { event: 'checkin_reminder', ...result });
    await this.storage.put('meta', meta);
  },
};

/**
 * Brings a secret's registry entry up to date. Never throws.
 * @param {import('./service.js').Deps} deps
 * @param {string} secret
 */
export async function syncReminder(deps, secret) {
  if (!deps.reminders) return;
  try {
    const watch = await deps.secret(secret).livenessWatch().catch((e) => (e.status === 404 ? null : Promise.reject(e)));
    if (watch) await deps.reminders().watch(watch);
    else await deps.reminders().unwatch(secret);
  } catch (error) {
    console.error(JSON.stringify({ level: 'error', where: 'syncReminder', message: error.message }));
  }
}

/**
 * Sends every reminder that is due (the Cron Trigger). Each entry is checked against its secret
 * first, so a check-in that has not reached the registry yet never brings a stale reminder.
 * @param {Record<string, any>} env
 * @param {import('./service.js').Deps} deps
 * @param {number} now ms
 * @returns {Promise<{secret: string, days: number, sent: number}[]>}
 */
export async function runReminders(env, deps, now) {
  const done = [];
  for (const due of await deps.reminders().due(now)) {
    try {
      await syncReminder(deps, due.secret);
      const current = await deps.reminders().entry(due.secret);
      if (!current || current.due_at !== due.due_at) continue;
      const person = deps.person(due.account);
      const subscriptions = (await person.profile(due.account)).subscriptions || [];
      let result;
      if (!subscriptions.length) result = { sent: 0, failed: 0, statuses: [], reason: 'no_browser' };
      else if (!(await paidFor(env, deps, due.secret, subscriptions.length, now))) result = { sent: 0, failed: 0, statuses: [], reason: 'unfunded' };
      else {
        const sent = await broadcast(env, subscriptions, reminderMessage(due.label, due.days, due.secret), now);
        for (const s of sent.filter((x) => x.gone)) await person.removeSubscription(due.account, s.id);
        result = { sent: sent.filter((x) => x.ok).length, failed: sent.filter((x) => !x.ok).length, statuses: sent.map((x) => x.status) };
      }
      await deps.secret(due.secret).recordReminder({ person: due.person, days: due.days, ...result });
      await deps.reminders().markSent(due.secret, due.days, due.due_at);
      done.push({ secret: due.secret, days: due.days, sent: result.sent });
    } catch (error) {
      console.error(JSON.stringify({ level: 'error', where: 'runReminders', message: error.message }));
    }
  }
  return done;
}
