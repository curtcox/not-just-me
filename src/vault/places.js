/**
 * Weak places kept private to custodians (R5.4, spec/procedure.md §3.1). The procedure holds only
 * salted cell names; the place's definition is sealed by a custodian's device to each custodian's
 * keys, and the vault keeps those sealed copies without being able to open them. It stores them per
 * secret, under the digest of the cells they describe, so a version that keeps the place keeps them.
 */
import { placeDigest } from '../../packages/core/src/place.js';
import { check } from './errors.js';

/** At most this many sealed copies of one place. */
export const MAX_SEALS = 256;
const KEY_ID = /^key_[0-9a-f]{16}$/;
const SEALED = /^[0-9a-f]{180,1024}$/;

/** A procedure's weak place, or null. */
export const weakOf = (procedure) => (procedure?.place?.strength === 'weak' ? procedure.place.weak : null);

/**
 * Checks sealed copies of a place: key ids to hex. The vault cannot check what they hold; each
 * custodian's device checks its own copy against the procedure's cells when it opens it.
 * @param {any} seals
 * @returns {Record<string, string>}
 */
export function checkSeals(seals) {
  const ok = seals && typeof seals === 'object' && !Array.isArray(seals) && Object.keys(seals).length >= 1 && Object.keys(seals).length <= MAX_SEALS &&
    Object.entries(seals).every(([k, v]) => KEY_ID.test(k) && typeof v === 'string' && SEALED.test(v));
  check(ok, 400, 'bad_place_seals', `place_seals maps 1–${MAX_SEALS} key ids to the place sealed to each (hex)`);
  return { ...seals };
}

/**
 * Whether a procedure's weak place differs from the one whose sealed copies the secret holds, so
 * whoever proposes or deals it must seal it to the custodians.
 * @param {any} meta
 * @param {any} procedure
 */
export function needsSeals(meta, procedure) {
  const weak = weakOf(procedure);
  return !!weak && meta.place?.digest !== placeDigest(weak);
}

/**
 * Sets the secret's sealed place for its next version. A new weak place replaces every sealed copy;
 * the same place keeps them, and takes any copies for keys that had none; no weak place drops them.
 * @param {any} meta changed in place
 * @param {any} procedure the next version's
 * @param {any} [seals] place_seals that came with the dealing or the proposal
 */
export function placeAfter(meta, procedure, seals) {
  const weak = weakOf(procedure);
  if (!weak) {
    delete meta.place;
    return;
  }
  if (!needsSeals(meta, procedure)) {
    if (seals) addSeals(meta, meta.place.digest, seals);
    return;
  }
  check(seals, 400, 'place_seals_needed', "A new weak place must come sealed to the custodians' keys (place_seals)");
  meta.place = { digest: placeDigest(weak), seals: checkSeals(seals) };
}

/**
 * Adds sealed copies for keys that have none (spec/procedure.md §3.1): a custodian who can open the
 * place seals it to a key that joined later. An existing copy is never replaced, so one custodian
 * cannot swap another's; a key's holder drops a copy that fails to open (`updatePlaceSeals`).
 * @param {any} meta changed in place
 * @param {string} digest the place the copies describe, which must be the current one
 * @param {any} seals
 * @returns {string[]} the key ids added
 */
export function addSeals(meta, digest, seals) {
  check(meta.place && meta.place.digest === digest, 409, 'stale_place', 'These copies are of a place the secret no longer uses');
  const added = Object.entries(checkSeals(seals)).filter(([k]) => !meta.place.seals[k]);
  check(Object.keys(meta.place.seals).length + added.length <= MAX_SEALS, 400, 'bad_place_seals', `At most ${MAX_SEALS} sealed copies`);
  for (const [k, v] of added) meta.place.seals[k] = v;
  return added.map(([k]) => k);
}

/** What custodians see: the place's digest and every sealed copy (each opens only with its key). */
export const placeView = (meta) => (meta.place ? { digest: meta.place.digest, seals: meta.place.seals } : null);

/** @type {ThisType<import('./secret.js').SecretRecord> & Record<string, Function>} */
export const placing = {
  /**
   * `POST /secrets/:id/place-seals` (spec/procedure.md §3.1): a custodian adds sealed copies of the
   * current place for keys that have none, and may drop copies sealed to their own keys that fail
   * to open, so another custodian can seal them again.
   * @param {string} account
   * @param {{digest?: string, seals?: any, drop?: string[]}} body
   * @param {string[]} ownKeys the caller's own key ids
   */
  async updatePlaceSeals(account, { digest, seals, drop } = {}, ownKeys = []) {
    const meta = await this.meta();
    const me = this.personOf(meta, account);
    check(meta.place && meta.place.digest === digest, 409, 'stale_place', 'These copies are of a place the secret no longer uses');
    check(drop === undefined || (Array.isArray(drop) && drop.length <= MAX_SEALS && drop.every((k) => ownKeys.includes(k))), 403, 'not_your_key', 'Only copies sealed to your own keys can be dropped');
    for (const k of drop || []) delete meta.place.seals[k];
    const added = seals ? addSeals(meta, digest, seals) : [];
    if (added.length || drop?.length) await this.log(meta, 'place.sealed', { by: me, added, dropped: drop || [] });
    await this.storage.put('meta', meta);
    return placeView(meta);
  },
};
