/**
 * Dead man's switches in the native apps (task M1, spec/native.md §5). For each secret whose
 * procedure watches this person (`liveness`), the app
 *   - schedules reminders on the phone itself, a week and a day before the switch could let the secret
 *     be used, which arrive even when the vault cannot reach the phone, and
 *   - if the person turned it on for this phone, checks in whenever they open the app.
 * Both are redone each time the app opens or returns to the front. The browser keeps email and push
 * links (spec/native.md §3) and the "I'm well" button.
 */
import { DAY_MS, HOUR_MS } from '/lib/packages/core/durations.js';
import { api } from './session.js';
import { localNotifications, nativePlatform } from './native.js';

const AUTO = 'njm-auto-checkin';
/** Reminder ids are kept in this range, so rescheduling never clears another feature's. */
const BASE = 41000;
/** How often an automatic check-in is sent at most, per secret. */
const EVERY = 12 * HOUR_MS;

/** Whether this phone checks in when the app is opened. */
export const autoCheckIn = () => localStorage.getItem(AUTO) === 'on';
/** @param {boolean} on */
export const setAutoCheckIn = (on) => (on ? localStorage.setItem(AUTO, 'on') : localStorage.removeItem(AUTO));

/**
 * The reminders a watched secret needs, given when the person last checked in.
 * @param {{id: string, label: string, checked_in_at: string | null, created_at?: string, procedure: {liveness: {after_days: number}}}} secret
 * @param {number} now
 * @returns {{at: number, title: string, body: string, hash: string}[]}
 */
export function remindersFor(secret, now) {
  const since = Date.parse(secret.checked_in_at || secret.created_at || new Date(now).toISOString());
  const due = since + secret.procedure.liveness.after_days * DAY_MS;
  return [7, 1]
    .map((days) => ({ at: due - days * DAY_MS, days }))
    .filter((r) => r.at > now)
    .map((r) => ({
      at: r.at,
      title: 'Time to check in',
      body: `“${secret.label}” can be used by others if you do not check in within ${r.days === 1 ? 'a day' : 'a week'}.`,
      hash: `#/s/${secret.id}`,
    }));
}

const lastSent = new Map();

/**
 * Runs when the app opens or comes back to the front, in the native apps only.
 * @param {{secrets: string[]}} me
 * @param {number} [now]
 */
export async function keepAlive(me, now = Date.now()) {
  if (!nativePlatform()) return;
  const views = (await Promise.all(me.secrets.map((id) => api('GET', `/secrets/${id}`).catch(() => null))))
    .filter((s) => s && s.status !== 'destroyed' && s.procedure?.liveness?.person === s.me);
  if (autoCheckIn()) {
    for (const s of views) {
      if (now - (lastSent.get(s.id) || 0) < EVERY) continue;
      lastSent.set(s.id, now);
      await api('POST', `/secrets/${s.id}/checkin`).then(() => { s.checked_in_at = new Date(now).toISOString(); }).catch(() => {});
    }
  }
  const notes = localNotifications();
  if (!notes) return;
  const pending = (await notes.getPending().catch(() => ({ notifications: [] }))).notifications || [];
  const ours = pending.filter((n) => n.id >= BASE && n.id < BASE + 1000);
  if (ours.length) await notes.cancel({ notifications: ours.map((n) => ({ id: n.id })) }).catch(() => {});
  const reminders = views.flatMap((s) => remindersFor(s, now)).slice(0, 1000);
  if (!reminders.length) return;
  if ((await notes.checkPermissions().catch(() => ({}))).display !== 'granted' && (await notes.requestPermissions().catch(() => ({}))).display !== 'granted') return;
  await notes.schedule({
    notifications: reminders.map((r, i) => ({ id: BASE + i, title: r.title, body: r.body, schedule: { at: new Date(r.at), allowWhileIdle: true }, extra: { hash: r.hash } })),
  });
}
