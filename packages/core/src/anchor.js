/**
 * Place anchors: proximity by a rotating, request-bound challenge (spike S5,
 * done/spike-s5-anchor-proximity.md).
 *
 * The anchor (an old phone or tablet kept at the place, in anchor mode) shows a QR code that changes
 * every few seconds. Each code names the request and carries a fresh nonce. The person who must be at
 * the place scans it with their own device, which signs the code with its device key and sends it to
 * the vault. The anchor releases its place share only for a signed response to a code it showed
 * recently, for that request, from the expected device, once.
 *
 * Strength: this proves the device saw the screen within the freshness window. A live video relay can
 * defeat it, which is why the window is short and witnessed places say "seen at" rather than
 * "physically present". Bluetooth round-trip timing (phase 3, where browsers allow) is stronger.
 */
import { p256 } from '@noble/curves/nist.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { canonicalJson } from './audit.js';

export const PREFIX = 'njm1:';
export const ROTATE_MS = 5000;
export const MAX_AGE_MS = 20000;

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const unb64url = (text) => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));

/**
 * A challenge for the QR code.
 * @param {{request: string, anchor: string, now: number, nonce?: string}} input
 * @returns {{text: string, challenge: {v: 1, request: string, anchor: string, nonce: string, shown_at: number}}}
 */
export function makeChallenge({ request, anchor, now, nonce = b64url(crypto.getRandomValues(new Uint8Array(16))) }) {
  const challenge = { v: 1, request, anchor, nonce, shown_at: now };
  return { text: `${PREFIX}${b64url(utf8ToBytes(canonicalJson(challenge)))}`, challenge };
}

/**
 * Reads a scanned QR code. Throws for anything that is not a challenge.
 * @param {string} text
 */
export function parseChallenge(text) {
  if (typeof text !== 'string' || !text.startsWith(PREFIX) || text.length > 600) throw new Error('not a Not Just Me anchor code');
  const challenge = JSON.parse(new TextDecoder().decode(unb64url(text.slice(PREFIX.length))));
  const keys = Object.keys(challenge).sort().join(',');
  if (keys !== 'anchor,nonce,request,shown_at,v' || challenge.v !== 1) throw new Error('not a Not Just Me anchor code');
  return challenge;
}

const responseDigest = (challenge, device) => sha256(utf8ToBytes(canonicalJson({ type: 'notjustme-anchor-response/1', challenge, device })));

/**
 * The scanning device's response. In production the signature comes from the DBA device key
 * (docs/dba-requests/g6-device-statements.md); here, a P-256 key.
 * @param {ReturnType<typeof parseChallenge>} challenge
 * @param {{device: string, secretKey: Uint8Array}} signer
 */
export function respond(challenge, { device, secretKey }) {
  return { challenge, device, signature: p256.sign(responseDigest(challenge, device), secretKey, { prehash: false }) };
}

/**
 * The anchor's state: the codes it showed recently and the nonces already used.
 * @returns {{shown: Map<string, {request: string, shown_at: number}>, used: Set<string>}}
 */
export function newAnchorState() {
  return { shown: new Map(), used: new Set() };
}

/**
 * Records a code the anchor displayed, and forgets codes older than the freshness window.
 * @param {ReturnType<typeof newAnchorState>} state
 * @param {ReturnType<typeof makeChallenge>['challenge']} challenge
 */
export function recordShown(state, challenge) {
  state.shown.set(challenge.nonce, { request: challenge.request, shown_at: challenge.shown_at });
  for (const [nonce, entry] of state.shown) if (challenge.shown_at - entry.shown_at > MAX_AGE_MS) state.shown.delete(nonce);
}

/**
 * Decides whether a response proves proximity for a request. On success the nonce is spent.
 * @param {ReturnType<typeof newAnchorState>} state
 * @param {{challenge: any, device: string, signature: Uint8Array}} response
 * @param {{request: string, anchor: string, device: string, publicKey: Uint8Array, now: number}} expected
 * @returns {{ok: boolean, reason?: string}}
 */
export function acceptResponse(state, response, expected) {
  const c = response.challenge;
  const shown = state.shown.get(c?.nonce);
  if (!shown || shown.request !== c.request || shown.shown_at !== c.shown_at) return { ok: false, reason: 'this anchor did not show that code' };
  if (state.used.has(c.nonce)) return { ok: false, reason: 'code already used' };
  if (c.request !== expected.request || c.anchor !== expected.anchor) return { ok: false, reason: 'code is for another request or anchor' };
  if (expected.now - c.shown_at > MAX_AGE_MS || expected.now < c.shown_at) return { ok: false, reason: 'code is too old' };
  if (response.device !== expected.device) return { ok: false, reason: 'not the device that must be at the place' };
  if (!p256.verify(response.signature, responseDigest(c, response.device), expected.publicKey, { prehash: false })) return { ok: false, reason: 'bad signature' };
  state.used.add(c.nonce);
  return { ok: true };
}
