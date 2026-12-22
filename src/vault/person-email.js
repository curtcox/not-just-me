/**
 * A person's address for notices by email (task V3): one per person, used only once they have typed
 * back the code sent to it, so nobody can have notices sent to someone else's mailbox. The code is kept
 * only as a hash, lasts an hour and allows a few tries; a person can ask for a few codes a day.
 */
import { DAY_MS, HOUR_MS } from '../../packages/core/src/durations.js';
import { check } from './errors.js';

/** Codes a person may ask for in a day: each is an email to an address they typed. */
export const CODES_A_DAY = 5;
/** Wrong codes allowed before a new one must be asked for. */
const TRIES = 5;

async function hashOf(address, code) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${address}\n${code}`));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** What the person sees of their address: never the code. */
export const emailView = (email) => (email ? { address: email.address, confirmed: !!email.confirmed_at } : null);

/** The address notices go to, once confirmed; null otherwise. */
export const noticeAddress = (profile) => (profile.email?.confirmed_at ? profile.email.address : null);

/** Email methods for PersonRecord. */
export const emailMethods = {
  /**
   * Starts adding an address (already cleaned): returns the code to send to it. Notices keep going to
   * a confirmed address until the new one is confirmed.
   * @param {string} account @param {string} address @param {number} now ms
   * @returns {Promise<{code: string}>}
   */
  async startEmail(account, address, now) {
    const p = await this.profile(account);
    const asked = (p.email_codes || []).filter((at) => at > now - DAY_MS);
    check(asked.length < CODES_A_DAY, 429, 'too_many_codes', `At most ${CODES_A_DAY} codes a day. Try again tomorrow.`);
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, '0');
    p.email_codes = [...asked, now];
    p.email_pending = { address, hash: await hashOf(address, code), expires: now + HOUR_MS, tries: 0 };
    await this.storage.put('profile', p);
    return { code };
  },

  /**
   * Confirms the pending address with the code sent to it.
   * @param {string} account @param {string} code @param {number} now ms
   */
  async confirmEmail(account, code, now) {
    const p = await this.profile(account);
    const pending = p.email_pending;
    check(pending && pending.expires > now && pending.tries < TRIES, 409, 'no_code', 'Ask for a new code: this one has expired or was tried too often.');
    if ((await hashOf(pending.address, String(code ?? '').trim())) !== pending.hash) {
      pending.tries += 1;
      await this.storage.put('profile', p);
      check(false, 400, 'wrong_code', 'That code is not right. Check the latest email and try again.');
    }
    p.email = { address: pending.address, confirmed_at: new Date(now).toISOString() };
    delete p.email_pending;
    await this.storage.put('profile', p);
    return emailView(p.email);
  },

  /** Stops notices by email, and forgets the address. */
  async removeEmail(account) {
    const p = await this.profile(account);
    delete p.email;
    delete p.email_pending;
    await this.storage.put('profile', p);
    return { ok: true };
  },
};
