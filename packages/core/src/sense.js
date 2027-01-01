/**
 * The phone challenge at an anchor with a camera and a microphone (spec/anchors.md §5,
 * todo/place_senses.md). Someone at the anchor starts a check for one person and one request. The
 * anchor shows a fresh challenge as a link. That person's phone signs it as a `notjustme-sensed/1`
 * statement, then shows a code that commits to the signed statement and plays a short sound made from
 * the challenge and that code. The anchor must see the one and hear the other before the challenge ends.
 *
 * Strength: the anchor itself observed a phone answering this challenge, so passing the anchor's code
 * on is not enough. A live relay that carries light and sound both ways still works, and nothing here
 * recognizes a person.
 */
import { p256 } from '@noble/curves/nist.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { b64url, unb64url } from './base64url.js';
import { MINUTE_MS, SECOND_MS } from './durations.js';

export const SENSED = 'notjustme-sensed/1';
/** How long one challenge lasts, and so the longest the sensors stay on. */
export const SENSE_MS = MINUTE_MS;
export const NONCE = /^[\w-]{22}$/;
const PREFIX = 'njm-sensed:';
const ID = /^[\w-]{1,128}$/;

/**
 * A new check. It holds for one request, one person and one attempt.
 * @param {{request: string, anchor: string, person: string, now: number, nonce?: string}} input
 */
export function startCheck({ request, anchor, person, now, nonce = b64url(crypto.getRandomValues(new Uint8Array(16))) }) {
  return { request, anchor, person, nonce, started_at: now, spent: false };
}

/** The link the anchor shows for a check. Opening it on a phone shows the app's `#/sense/…` screen. */
export function senseLink({ origin, secret, check }) {
  const parts = [secret, check.anchor, check.request, check.nonce];
  if (!parts.every((x) => ID.test(x))) throw new Error('bad sense link');
  return `${origin}/app/#/sense/${parts.join('/')}`;
}

/** Reads a sense link's route parts (after `#/sense/`). */
export function parseSense(parts) {
  const [secret, anchor, request, nonce] = parts;
  if (parts.length !== 4 || ![secret, anchor, request].every((x) => ID.test(x || '')) || !NONCE.test(nonce || '')) return null;
  return { secret, anchor, request, nonce };
}

/** What the phone shows as a code: a commitment to exactly the statement it signed. */
export const responseText = (jws) => PREFIX + b64url(sha256(utf8ToBytes(jws)));
export const isResponse = (text) => typeof text === 'string' && text.startsWith(PREFIX);

// The sound: eight of sixteen tones, high enough for a phone's speaker, one after another.
const TONES = 16;
const SYMBOLS = 8;
const TONE_MS = 120;
const STEP_MS = 160;
const HOP_MS = 20;
const LISTEN_MS = 80;
const frequency = (symbol) => 1800 + 150 * symbol;
/** How long the sound lasts. */
export const SOUND_MS = SYMBOLS * STEP_MS;

/** The tones for a response: from the challenge, which the code alone does not show, and the code. */
export function soundOf(nonce, text) {
  const digest = sha256(utf8ToBytes(`notjustme-sound/1|${nonce}|${text}`));
  return Array.from({ length: SYMBOLS }, (_, i) => (i % 2 ? digest[i >> 1] & 15 : digest[i >> 1] >> 4));
}

/** The sound as samples between -1 and 1, each tone faded in and out so that it does not click. */
export function soundSamples(symbols, rate) {
  const out = new Float32Array(Math.ceil((symbols.length * STEP_MS * rate) / SECOND_MS));
  const length = Math.floor((TONE_MS * rate) / SECOND_MS);
  const fade = Math.floor(length / 12);
  symbols.forEach((symbol, i) => {
    const at = Math.round((i * STEP_MS * rate) / SECOND_MS);
    for (let n = 0; n < length; n++) out[at + n] = 0.8 * Math.min(1, n / fade, (length - n) / fade) * Math.sin((2 * Math.PI * frequency(symbol) * n) / rate);
  });
  return out;
}

/** The energy at one frequency (Goertzel). */
function energyAt(samples, from, length, hertz, rate) {
  const k = 2 * Math.cos((2 * Math.PI * hertz) / rate);
  let a = 0;
  let b = 0;
  for (let n = from; n < from + length; n++) [a, b] = [samples[n] + k * a - b, a];
  return a * a + b * b - k * a * b;
}

/** The tone that stands out in each short stretch of sound, or -1 where none does. */
function clearTones(samples, rate) {
  const length = Math.floor((LISTEN_MS * rate) / SECOND_MS);
  const hop = (HOP_MS * rate) / SECOND_MS;
  const out = [];
  for (let f = 0; Math.round(f * hop) + length <= samples.length; f++) {
    const energy = Array.from({ length: TONES }, (_, s) => energyAt(samples, Math.round(f * hop), length, frequency(s), rate));
    const best = energy.indexOf(Math.max(...energy));
    const next = Math.max(...energy.filter((_, s) => s !== best));
    out.push(energy[best] > 1e-6 && energy[best] > 3 * next ? best : -1);
  }
  return out;
}

/**
 * Whether the expected tones are in the sound, in order and in time. One of the eight may be missed.
 * @param {Float32Array} samples
 * @param {number} rate samples a second
 * @param {number[]} symbols
 */
export function hears(samples, rate, symbols) {
  const tones = clearTones(samples, rate);
  const step = STEP_MS / HOP_MS;
  for (let f = 0; f + step * (symbols.length - 1) < tones.length; f++) {
    if (symbols.filter((s, i) => tones[f + step * i] === s).length >= symbols.length - 1) return true;
  }
  return false;
}

/** The payload of a statement whose signature holds under the key it carries, or null. */
function signedPayload(jws) {
  try {
    const [header, payload, signature] = jws.split('.');
    const { jwk, alg, typ } = JSON.parse(new TextDecoder().decode(unb64url(header)));
    if (alg !== 'ES256' || typ !== 'dba-statement+jwt') return null;
    const key = Uint8Array.from([4, ...unb64url(jwk.x), ...unb64url(jwk.y)]);
    const ok = p256.verify(unb64url(signature), sha256(utf8ToBytes(`${header}.${payload}`)), key, { prehash: false, lowS: false });
    return ok ? JSON.parse(new TextDecoder().decode(unb64url(payload))) : null;
  } catch {
    return null;
  }
}

/**
 * Decides a check from what the anchor saw, heard and was sent. The vault says whose device signed
 * the statement; the anchor checks the rest itself. A check is spent once it succeeds or runs out.
 * @param {ReturnType<typeof startCheck>} check changed in place
 * @param {{jws: string, seen: string, samples: Float32Array, rate: number, now: number}} observed
 *   seen: the code read by the camera; samples: the last sound heard
 * @returns {{ok: boolean, reason?: string, waiting?: boolean}} waiting: not yet, but it may still succeed
 */
export function decideCheck(check, { jws, seen, samples, rate, now }) {
  if (check.spent) return { ok: false, reason: 'this check was already used' };
  if (now - check.started_at > SENSE_MS || now < check.started_at) {
    check.spent = true;
    return { ok: false, reason: 'the check ran out of time' };
  }
  if (!seen) return { ok: false, waiting: true, reason: 'the camera has not seen the phone\'s code' };
  if (!jws || seen !== responseText(jws)) return { ok: false, waiting: true, reason: 'the code is not the answer that was sent' };
  const payload = signedPayload(jws);
  if (!payload || payload.typ !== SENSED) return { ok: false, reason: 'the answer is not signed' };
  const wanted = ['request', 'anchor', 'person', 'nonce'];
  if (wanted.some((k) => payload[k] !== check[k])) return { ok: false, reason: 'the answer is for another check' };
  if (!hears(samples, rate, soundOf(check.nonce, seen))) return { ok: false, waiting: true, reason: 'the microphone has not heard the phone' };
  check.spent = true;
  return { ok: true };
}
