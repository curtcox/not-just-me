/**
 * Duress answers (task PL3, R3.12, P6, T8; spec/requests.md §8). A person may set two approval
 * PINs: their ordinary one and a duress one. Once set, every approval asks for a PIN. The duress PIN
 * gives an approval that looks like any other to everyone, including whoever is forcing them, but:
 *
 * - the request cannot become ready for DURESS_HOLD_MS after it, shown as an ordinary wait;
 * - the custodians the person chose for it (by default everyone but them and the requester) are told
 *   at once, privately, and any of them can stop the request during the hold;
 * - nothing about it enters the audit chain, which every custodian can read.
 *
 * PINs are stored as PBKDF2 hashes in the person's own record, apart from their profile, and five
 * wrong PINs in a row lock approvals for 15 minutes.
 */
import { DAY_MS, MINUTE_MS, SECOND_MS } from '../../packages/core/src/durations.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { FINAL } from '../../packages/core/src/requests.js';
import { check, VaultError } from './errors.js';

export const DURESS_HOLD_MS = DAY_MS;
const PIN = /^[0-9]{4,8}$/;
const ITERATIONS = 100_000;
const MAX_FAILURES = 5;
const LOCK_MS = 15 * MINUTE_MS;

async function hashPin(pin, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS }, key, 256);
  return bytesToHex(new Uint8Array(bits));
}

/** PIN methods for PersonRecord. */
export const pinMethods = {
  async pinsSet() {
    return !!(await this.storage.get('pins'));
  },

  /**
   * Sets (or changes, with the current ordinary PIN) both PINs.
   * @param {string} _account
   * @param {{current?: string, pin: string, duress_pin: string}} input
   * @param {number} now ms
   */
  async setPins(_account, { current, pin, duress_pin }, now) {
    check(PIN.test(pin || '') && PIN.test(duress_pin || ''), 400, 'bad_pin', 'Each PIN is 4 to 8 digits');
    check(pin !== duress_pin, 400, 'bad_pin', 'The two PINs must differ');
    if (await this.storage.get('pins')) check((await this.checkPin(_account, current, now)) === 'normal', 403, 'wrong_pin', 'Enter your current ordinary PIN to change them');
    const salt = crypto.getRandomValues(new Uint8Array(16));
    await this.storage.put('pins', { salt: bytesToHex(salt), normal: await hashPin(pin, salt), duress: await hashPin(duress_pin, salt), failures: 0, locked_until: 0 });
    return { pins_set: true };
  },

  /**
   * Which PIN this is: 'normal', 'duress', or 'none' when the person has not set PINs. Refuses a
   * missing or wrong PIN without saying which of the two was close.
   * @param {string} _account
   * @param {string | null | undefined} pin
   * @param {number} now ms
   */
  async checkPin(_account, pin, now) {
    const pins = await this.storage.get('pins');
    if (!pins) return 'none';
    check(now >= pins.locked_until, 429, 'pin_locked', 'Too many wrong PINs. Try again in a few minutes.');
    check(typeof pin === 'string' && PIN.test(pin), 401, 'pin_required', 'Enter your approval PIN');
    const hash = await hashPin(pin, hexToBytes(pins.salt));
    const which = hash === pins.normal ? 'normal' : hash === pins.duress ? 'duress' : null;
    if (!which) {
      pins.failures += 1;
      if (pins.failures >= MAX_FAILURES) Object.assign(pins, { failures: 0, locked_until: now + LOCK_MS });
      await this.storage.put('pins', pins);
      throw new VaultError(403, 'wrong_pin', 'That PIN is not right');
    }
    if (pins.failures) await this.storage.put('pins', { ...pins, failures: 0 });
    return which;
  },
};

/**
 * Who hears about a duress answer: the person's choice for this secret, else every joined approver
 * but them; never the requester.
 */
export function alertedFor(meta, chosen, by, requester) {
  const joined = Object.entries(meta.custodians).filter(([, c]) => c.account && c.role !== 'observer').map(([p]) => p);
  return (chosen?.length ? chosen : joined).filter((p) => joined.includes(p) && p !== by && p !== requester);
}

/** Duress methods for SecretRecord. */
export const duressMethods = {
  /** A custodian chooses who hears if they answer under duress on this secret. */
  async setDuressAlert(account, people) {
    const meta = await this.meta();
    const me = this.personOf(meta, account);
    check(Array.isArray(people) && people.length <= 32 && people.every((p) => meta.custodians[p]?.account && p !== me), 400, 'bad_alert', 'Choose other custodians who have joined');
    await this.storage.put(`duress:${me}`, [...new Set(people)]);
    return { alert: [...new Set(people)] };
  },

  async duressAlertOf(me) {
    return (await this.storage.get(`duress:${me}`)) || [];
  },

  /** Internal: marks a request as answered under duress (from `statement`). */
  async markDuress(meta, r, me) {
    if (r.duress) return;
    const now = this.context.now();
    r.duress = { by: me, at: new Date(now).toISOString(), hold_until: new Date(now + DURESS_HOLD_MS).toISOString(), alert: alertedFor(meta, await this.duressAlertOf(me), me, r.request.requester) };
  },
};

/**
 * A request's state with a duress answer applied: an alerted custodian's veto stops it, and it
 * cannot be ready during the hold. Everything else is as `requestState` says.
 */
export function withDuress(result, r, now, names = {}) {
  const d = r.duress;
  if (!d || FINAL.includes(result.state)) return result;
  const stops = r.statements.filter((s) => s.payload.typ === 'notjustme-veto/1' && d.alert.includes(s.payload.person) && s.payload.iat * SECOND_MS >= Date.parse(d.at) - SECOND_MS);
  if (stops.length) return { ...result, state: 'vetoed', failures: [...result.failures, { requirement: 'wait', code: 'vetoed', message: `Stopped by ${names[stops[0].payload.person] || stops[0].payload.person}` }] };
  if (result.state === 'ready' && now < Date.parse(d.hold_until)) return { ...result, state: 'open', failures: [...result.failures, { requirement: 'wait', code: 'waiting', message: `Released no sooner than ${d.hold_until}` }] };
  return result;
}

/** What one custodian may see of a duress answer: only an alerted one sees anything. */
export const duressView = (r, me) => (r.duress?.alert.includes(me) ? { person: r.duress.by, at: r.duress.at, hold_until: r.duress.hold_until } : null);
