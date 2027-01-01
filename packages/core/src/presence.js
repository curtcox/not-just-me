/**
 * Presence at a place, witnessed by an anchor device (task W2). The anchor (an old phone or tablet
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

import { MINUTE_MS } from './durations.js';

/** Unambiguous characters: no 0/O or 1/I/L. */
export const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const CODE_LENGTH = 8;
export const ROTATE_MS = 15000;
export const MAX_AGE_MS = MINUTE_MS;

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
  markPresent(state, payload);
  return { ok: true };
}

/** Counts a person as present for a request: their code was good, or the anchor saw and heard their phone. */
export function markPresent(state, { request, person }) {
  if (!state.present.has(request)) state.present.set(request, new Set());
  state.present.get(request).add(person);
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

/**
 * How a person got the code: typed from the screen, scanned from the QR code on it, or read from
 * the anchor by NFC or Bluetooth (spec/anchors.md §2). Recorded in the statement for custodians to see; the anchor checks the code
 * the same way whichever it was.
 */
export const VIA = ['typed', 'nfc', 'ble', 'qr'];
/** The anchor's Bluetooth LE service and the characteristic that holds its nearby link (UTF-8). */
export const NEARBY_SERVICE = 'b3f1c0de-6e6a-4d6d-9a5b-6e6a6d750001';
export const NEARBY_LINK = 'b3f1c0de-6e6a-4d6d-9a5b-6e6a6d750002';
/** At most this many requests in one nearby link. */
export const MAX_NEARBY = 4;

const ID = /^[\w-]{1,128}$/;

/**
 * The link an anchor serves by NFC, Bluetooth or a QR code: its current code for each open request.
 * Opening it on a phone, as a tapped tag or a scanned code does, shows the app's confirm screen
 * (`#/here/…`).
 * @param {{origin: string, via: 'nfc' | 'ble' | 'qr', secret: string, anchor: string, codes: {request: string, code: string}[]}} o
 * @returns {string}
 */
export function nearbyLink({ origin, via, secret, anchor, codes }) {
  if (!VIA.includes(via) || ![secret, anchor].every((x) => ID.test(x))) throw new Error('bad nearby link');
  const parts = codes.slice(0, MAX_NEARBY).flatMap(({ request, code }) => {
    if (!ID.test(request) || !ID.test(code)) throw new Error('bad nearby link');
    return [request, code];
  });
  return `${origin}/app/#/here/${via}/${secret}/${anchor}/${parts.join('/')}`;
}

/**
 * Reads a nearby link's route parts (after `#/here/`).
 * @param {string[]} parts
 * @returns {{via: string, secret: string, anchor: string, codes: {request: string, code: string}[]} | null}
 */
export function parseNearby(parts) {
  const [via, secret, anchor, ...rest] = parts;
  if (!VIA.includes(via) || via === 'typed' || !ID.test(secret || '') || !ID.test(anchor || '') || !rest.length || rest.length % 2 || rest.length > 2 * MAX_NEARBY) return null;
  const codes = [];
  for (let i = 0; i < rest.length; i += 2) {
    if (!ID.test(rest[i]) || !ID.test(rest[i + 1])) return null;
    codes.push({ request: rest[i], code: normalizeCode(rest[i + 1]) });
  }
  return { via, secret, anchor, codes };
}
