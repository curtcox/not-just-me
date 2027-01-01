import { describe, expect, it } from 'vitest';
import { p256 } from '@noble/curves/nist.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { SENSED, SENSE_MS, decideCheck, hears, isResponse, parseSense, responseText, senseLink, soundOf, soundSamples, startCheck } from './sense.js';

const RATE = 48000;
const b64u = (b) => Buffer.from(b).toString('base64url');
const json = (o) => b64u(utf8ToBytes(JSON.stringify(o)));
const key = p256.utils.randomSecretKey();
const pub = p256.getPublicKey(key, false);
const jwk = { kty: 'EC', crv: 'P-256', x: b64u(pub.slice(1, 33)), y: b64u(pub.slice(33)) };
function sign(payload, header = {}) {
  const input = `${json({ typ: 'dba-statement+jwt', alg: 'ES256', cid: 'cred_1', jwk, ...header })}.${json(payload)}`;
  return `${input}.${b64u(p256.sign(sha256(utf8ToBytes(input)), key, { prehash: false }))}`;
}
/** A repeatable noise source, so that a failure can be looked at again. */
function noise(length, level, seed = 7) {
  let x = seed;
  return Float32Array.from({ length }, () => { x = (x * 48271) % 2147483647; return level * ((2 * x) / 2147483647 - 1); });
}
/** What a microphone in the room would have: noise, and the sound somewhere in it, fainter. */
function room(symbols, { at = 0.7, seconds = 3, level = 0.1, gain = 0.3, rate = RATE } = {}) {
  const out = noise(seconds * rate, level);
  if (symbols) soundSamples(symbols, rate).forEach((s, i) => { if (Math.floor(at * rate) + i < out.length) out[Math.floor(at * rate) + i] += gain * s; });
  return out;
}

const now = Date.parse('2027-01-05T10:00:00Z');
const begin = () => startCheck({ request: 'r'.repeat(43), anchor: 'parents', person: 'me', now });
const answer = (check, fields = {}) => sign({ typ: SENSED, request: check.request, anchor: check.anchor, person: check.person, nonce: check.nonce, device: 'dev_1', ...fields });
const observe = (check, jws, more = {}) => ({ jws, seen: responseText(jws), samples: room(soundOf(check.nonce, responseText(jws))), rate: RATE, now: now + 5000, ...more });

describe('the sound', () => {
  const symbols = [3, 3, 15, 0, 7, 12, 1, 9];
  it('is heard in a noisy room, wherever it starts and at other sample rates', () => {
    for (const at of [0, 0.013, 0.7, 1.69]) expect(hears(room(symbols, { at }), RATE, symbols), `at ${at}`).toBe(true);
    for (const rate of [16000, 44100]) expect(hears(room(symbols, { rate }), rate, symbols), `${rate}`).toBe(true);
  });
  it('is not heard in noise, silence, half a sound, or another sound', () => {
    expect(hears(room(null), RATE, symbols)).toBe(false);
    expect(hears(new Float32Array(3 * RATE), RATE, symbols)).toBe(false);
    expect(hears(room(symbols, { at: 2.4 }), RATE, symbols)).toBe(false);
    expect(hears(room([3, 3, 15, 0, 7, 12, 9, 1]), RATE, symbols)).toBe(false);
    expect(hears(room([...symbols].reverse()), RATE, symbols)).toBe(false);
  });
  it('differs for each challenge and each answer', () => {
    expect(soundOf('a'.repeat(22), 'x')).toHaveLength(8);
    expect(soundOf('a'.repeat(22), 'x')).not.toEqual(soundOf('b'.repeat(22), 'x'));
    expect(soundOf('a'.repeat(22), 'x')).not.toEqual(soundOf('a'.repeat(22), 'y'));
  });
});

describe('a check', () => {
  it('passes once, for the signed answer that was both seen and heard', () => {
    const check = begin();
    const seen = observe(check, answer(check));
    expect(isResponse(seen.seen)).toBe(true);
    expect(decideCheck(check, seen)).toEqual({ ok: true });
    expect(decideCheck(check, seen)).toMatchObject({ ok: false, reason: expect.stringContaining('already used') });
  });
  it('waits while only one of the two was observed', () => {
    const check = begin();
    const jws = answer(check);
    expect(decideCheck(check, observe(check, jws, { seen: '' }))).toMatchObject({ ok: false, waiting: true });
    expect(decideCheck(check, observe(check, jws, { samples: room(null) }))).toMatchObject({ ok: false, waiting: true });
    expect(decideCheck(check, observe(check, jws, { jws: '' }))).toMatchObject({ ok: false, waiting: true });
    expect(decideCheck(check, observe(check, jws))).toEqual({ ok: true });
  });
  it('refuses the sound of an earlier check with the same answer on the screen', () => {
    const [old, check] = [begin(), begin()];
    const jws = answer(check);
    expect(decideCheck(check, observe(check, jws, { samples: room(soundOf(old.nonce, responseText(jws))) }))).toMatchObject({ ok: false, waiting: true });
  });
  it('refuses an answer about another request, anchor, person or challenge', () => {
    for (const fields of [{ request: 's'.repeat(43) }, { anchor: 'cabin' }, { person: 'wife' }, { nonce: 'n'.repeat(22) }]) {
      const check = begin();
      expect(decideCheck(check, observe(check, answer(check, fields)))).toMatchObject({ ok: false, reason: 'the answer is for another check' });
    }
  });
  it('refuses an answer that is unsigned, changed or another kind of statement', () => {
    const check = begin();
    const [header, , signature] = answer(check).split('.');
    const changed = `${header}.${json({ typ: SENSED, request: check.request, anchor: check.anchor, person: 'me', nonce: check.nonce, device: 'dev_2' })}.${signature}`;
    for (const jws of [changed, 'not.a.jws', answer(check, { typ: 'notjustme-presence/1' })]) expect(decideCheck(check, observe(check, jws))).toMatchObject({ ok: false, reason: 'the answer is not signed' });
  });
  it('ends after a minute, for good', () => {
    const check = begin();
    const seen = observe(check, answer(check), { now: now + SENSE_MS + 1 });
    expect(decideCheck(check, seen)).toMatchObject({ ok: false, reason: 'the check ran out of time' });
    expect(decideCheck(check, { ...seen, now: now + 1000 }).ok).toBe(false);
  });
});

describe('the link', () => {
  it('is read back, and nothing else is', () => {
    const check = begin();
    const link = senseLink({ origin: 'https://notjustme.us', secret: 'sec_1', check });
    expect(parseSense(link.split('#/sense/')[1].split('/'))).toEqual({ secret: 'sec_1', anchor: 'parents', request: check.request, nonce: check.nonce });
    expect(parseSense(['sec_1', 'parents', check.request])).toBe(null);
    expect(parseSense(['sec_1', 'parents', check.request, 'short'])).toBe(null);
    expect(() => senseLink({ origin: '', secret: 'a/b', check })).toThrow();
  });
});
