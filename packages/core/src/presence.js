/**
 * Presence at a place, witnessed by an anchor device (STATUS W2). The anchor (an old phone or tablet
 * kept at the place) shows a short code for each open request, changed every few seconds. The person
 * who must be there types it on their own phone, which signs it as a `notjustme-presence/1`
 * statement. The anchor releases its place share only when every person the procedure names has sent
 * a code it showed recently, for that request, once each.
 *
 * Strength: a code proves that someone saw the anchor's screen within the freshness window, and the
 * statement that the person's own DBA device signed it. Someone at the place could read the code to
 * the person over the phone; that is why the window is short and the app says "seen at" rather than
 * "physically present". Spike S5 (anchor.js) sketched QR codes; typed codes need no camera.
 */

/** Unambiguous characters: no 0/O or 1/I/L. */
export const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const CODE_LENGTH = 8;
export const ROTATE_MS = 15000;
export const MAX_AGE_MS = 60000;

/** A fresh random code. */
export function newCode(random = (n) => crypto.getRandomValues(new Uint8Array(n))) {
  let out = '';
  while (out.length < CODE_LENGTH) for (const b of random(16)) if (b < 248 && out.length < CODE_LENGTH) out += ALPHABET[b % 31];
  return out;
}

/** What a person typed, as a code: upper case, without spaces or dashes. */
export const normalizeCode = (text) => String(text || '').toUpperCase().replace(/[^0-9A-Z]/g, '');

/** @returns {{shown: Map<string, {request: string, shown_at: number}>, used: Set<string>, present: Map<string, Set<string>>}} */
export function newPresenceState() {
  return { shown: new Map(), used: new Set(), present: new Map() };
}

/**
 * Records a code the anchor displayed for a request, and forgets codes too old to accept.
 * @param {ReturnType<typeof newPresenceState>} state
 * @param {{code: string, request: string, shown_at: number}} shown
 */
export function recordShown(state, { code, request, shown_at }) {
  state.shown.set(code, { request, shown_at });
  for (const [c, entry] of state.shown) if (shown_at - entry.shown_at > MAX_AGE_MS) state.shown.delete(c);
}

/**
 * Checks one presence statement the anchor has just seen. On success the code is spent and the person
 * counts as present for the request.
 * @param {ReturnType<typeof newPresenceState>} state
 * @param {{request: string, anchor: string, person: string, code: string}} payload a statement the vault accepted
 * @param {{anchor: string, now: number}} expected now in ms, the anchor's clock
 * @returns {{ok: boolean, reason?: string}}
 */
export function acceptPresence(state, payload, { anchor, now }) {
  const code = normalizeCode(payload.code);
  const shown = state.shown.get(code);
  if (payload.anchor !== anchor) return { ok: false, reason: 'the code is for another place' };
  if (!shown || shown.request !== payload.request) return { ok: false, reason: 'this anchor did not show that code for this request' };
  if (state.used.has(code)) return { ok: false, reason: 'that code was already used' };
  if (now - shown.shown_at > MAX_AGE_MS) return { ok: false, reason: 'that code is too old' };
  state.used.add(code);
  if (!state.present.has(payload.request)) state.present.set(payload.request, new Set());
  state.present.get(payload.request).add(payload.person);
  return { ok: true };
}

/**
 * Who must show they are at the place, by the procedure's `place.who`.
 * @param {{who: string}} place
 * @param {{requester: string, approved: string[]}} request
 */
export function mustBePresent(place, { requester, approved }) {
  if (place.who === 'requester') return [requester];
  if (place.who === 'each_approver') return approved;
  return [...new Set([requester, ...approved])];
}

/**
 * Whether everyone who must be at the place has been seen there for a request.
 * @param {ReturnType<typeof newPresenceState>} state
 * @param {string} request digest
 * @param {string[]} required person ids
 */
export function everyonePresent(state, request, required) {
  const present = state.present.get(request) || new Set();
  return required.length > 0 && required.every((p) => present.has(p));
}
