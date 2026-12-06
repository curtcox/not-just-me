import { describe, expect, it } from 'vitest';
import { p256 } from '@noble/curves/nist.js';
import { MAX_AGE_MS, acceptResponse, makeChallenge, newAnchorState, parseChallenge, recordShown, respond } from './anchor.js';

const phone = p256.keygen();
const other = p256.keygen();
const t0 = Date.parse('2026-12-07T16:00:00Z');
const expected = (now = t0 + 3000) => ({ request: 'req_1', anchor: 'parents-house', device: 'dev_me', publicKey: phone.publicKey, now });

function show(state, now = t0, request = 'req_1') {
  const { text, challenge } = makeChallenge({ request, anchor: 'parents-house', now });
  recordShown(state, challenge);
  return text;
}

describe('anchor proximity (spike S5)', () => {
  it('accepts a fresh, signed response to a code the anchor showed, once', () => {
    const state = newAnchorState();
    const scanned = parseChallenge(show(state));
    const response = respond(scanned, { device: 'dev_me', secretKey: phone.secretKey });
    expect(acceptResponse(state, response, expected())).toEqual({ ok: true });
    expect(acceptResponse(state, response, expected())).toEqual({ ok: false, reason: 'code already used' });
  });

  it('fits in a QR code', () => {
    expect(show(newAnchorState()).length).toBeLessThan(200);
  });

  it('rejects stale codes, forged codes, other requests, other devices and bad signatures', () => {
    const state = newAnchorState();
    const scanned = parseChallenge(show(state));
    const ok = respond(scanned, { device: 'dev_me', secretKey: phone.secretKey });
    expect(acceptResponse(state, ok, expected(t0 + MAX_AGE_MS + 1)).reason).toBe('code is too old');
    const forged = makeChallenge({ request: 'req_1', anchor: 'parents-house', now: t0 }).challenge;
    expect(acceptResponse(state, respond(forged, { device: 'dev_me', secretKey: phone.secretKey }), expected()).reason).toBe('this anchor did not show that code');
    expect(acceptResponse(state, ok, { ...expected(), request: 'req_2' }).reason).toBe('code is for another request or anchor');
    expect(acceptResponse(state, respond(scanned, { device: 'dev_wife', secretKey: other.secretKey }), expected()).reason).toBe('not the device that must be at the place');
    expect(acceptResponse(state, respond(scanned, { device: 'dev_me', secretKey: other.secretKey }), expected()).reason).toBe('bad signature');
    const altered = { ...ok, challenge: { ...ok.challenge, shown_at: ok.challenge.shown_at + 1 } };
    expect(acceptResponse(state, altered, expected()).reason).toBe('this anchor did not show that code');
  });

  it('forgets codes older than the window as it rotates', () => {
    const state = newAnchorState();
    show(state, t0);
    show(state, t0 + MAX_AGE_MS + 5000);
    expect(state.shown.size).toBe(1);
  });

  it('refuses anything that is not an anchor code', () => {
    expect(() => parseChallenge('https://example.com')).toThrow();
    expect(() => parseChallenge(`njm1:${btoa('{"v":1}')}`)).toThrow();
  });
});
