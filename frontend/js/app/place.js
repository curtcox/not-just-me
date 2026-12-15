/**
 * Private weak places in the app (R5.4, spec/procedure.md §3.1). The builder turns "where I am now"
 * into salted cells and seals the definition to every custodian's keys; a custodian opens their own
 * copy (once: it is then kept on this device) to name the cell their phone is in, and seals it to
 * any custodian key that has none yet.
 */
import { cellAt, openPlace, placeDigest, sealPlaceTo, weakPlace } from '/lib/packages/core/place.js';
import { api } from './session.js';
import { forget, unlockLeafKey } from './leaf.js';
import { loadPlace, savePlace } from './store.js';

/**
 * Sealed copies of a place for every custodian key of a secret, as `place_seals`; keeps the
 * definition on this device too.
 * @param {string} secret
 * @param {any} definition
 */
export async function sealsFor(secret, definition) {
  const keys = await api('GET', `/secrets/${secret}/keys`);
  const seals = sealPlaceTo(keys.people, definition, { secret });
  await savePlace(secret, placeDigest(weakPlace(definition)), definition);
  return seals;
}

/**
 * The definition of a secret's current weak place: kept on this device, or opened from this
 * person's sealed copy with their key (which may ask for it). Null if they have no copy yet.
 * @param {any} info the secret's view (GET /secrets/:id)
 * @param {any} me the person (GET /me), with their keys
 */
export async function placeOf(info, me) {
  const weak = info.procedure?.place?.weak;
  if (!weak || !info.place) return null;
  const digest = placeDigest(weak);
  const kept = await loadPlace(info.id, digest);
  if (kept) return kept;
  for (const key of me.keys.filter((k) => info.place.seals[k.key_id] && !k.disabled_at)) {
    const sealed = info.place.seals[key.key_id];
    const unlocked = await unlockLeafKey(key, { wrapped: sealed });
    try {
      const definition = openPlace(unlocked, sealed, { secret: info.id, weak });
      await savePlace(info.id, digest, definition);
      return definition;
    } catch {
      // A copy that does not open, or does not give the procedure's cells, is dropped so another
      // custodian can seal it again.
      await api('POST', `/secrets/${info.id}/place-seals`, { body: { digest: info.place.digest, drop: [key.key_id] } }).catch(() => {});
    } finally {
      forget(unlocked);
    }
  }
  return null;
}

/**
 * Seals the place to custodian keys that have no copy yet, such as a key added after it was set.
 * Uses only a definition already kept on this device, so it never asks for a key.
 * @param {any} info the secret's view
 */
export async function healPlace(info) {
  const weak = info.procedure?.place?.weak;
  if (!weak || !info.place) return;
  const definition = await loadPlace(info.id, placeDigest(weak));
  if (!definition) return;
  const keys = await api('GET', `/secrets/${info.id}/keys`);
  const missing = Object.fromEntries(Object.entries(keys.people).map(([p, list]) => [p, list.filter((k) => !info.place.seals[k.key_id])]));
  const seals = sealPlaceTo(missing, definition, { secret: info.id });
  if (Object.keys(seals).length) await api('POST', `/secrets/${info.id}/place-seals`, { body: { digest: info.place.digest, seals } });
}

/** The name of the cell a phone position is in, for a `notjustme-place/1` statement. */
export const cellOf = (definition, coords) => cellAt(definition, { lat: coords.latitude, lon: coords.longitude });
