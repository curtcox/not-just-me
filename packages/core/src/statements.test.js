import { describe, expect, it } from 'vitest';
import { p256 } from '@noble/curves/nist.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { acceptStatement, checkStatement, matchingNumber, requestDigest, statementBytes, validateRequest } from './statements.js';

const request = {
  format: 'notjustme-request/1', secret: 'sec_1', procedure_version: 3, kind: 'reveal', purpose: 'Pay the property tax',
  requester: 'me', requester_device: 'dev_me_phone', ephemeral_key: `04${'ab'.repeat(64)}`, opened_at: 1796570000, nonce: 'n1',
};
const digest = requestDigest(request);
const keys = { dev_wife: p256.keygen(), dev_me_phone: p256.keygen(), dev_me_key: p256.keygen() };
const sign = (payload) => ({ payload, signature: p256.sign(sha256(statementBytes(payload)), keys[payload.device].secretKey, { prehash: false }) });
const verify = ({ payload, signature }) => p256.verify(signature, sha256(statementBytes(payload)), keys[payload.device].publicKey, { prehash: false });
const answer = (extra = {}) => ({ typ: 'notjustme-answer/1', aud: 'notjustme.us', request: digest, iat: 1796570100, jti: 'j1', device: 'dev_wife', person: 'wife', answer: 'approve', ...extra });
const context = (extra = {}) => ({ digest, audience: 'notjustme.us', now: 1796570110, seen: new Set(), requesterDevice: 'dev_me_phone', verify, deviceOf: (p) => ({ wife: ['dev_wife'], me: ['dev_me_phone', 'dev_me_key'] })[p], ...extra });

describe('requests', () => {
  it('validates a request and refuses unknown members', () => {
    expect(validateRequest(request)).toEqual([]);
    expect(validateRequest({ ...request, extra: 1 })).toContain('unknown member extra');
    expect(validateRequest({ ...request, kind: 'steal' })).toContain('kind');
  });
  it('digests the canonical form, independent of key order', () => {
    const reordered = Object.fromEntries(Object.entries(request).reverse());
    expect(requestDigest(reordered)).toBe(digest);
    expect(requestDigest({ ...request, purpose: 'Something else' })).not.toBe(digest);
    expect(matchingNumber(digest)).toMatch(/^\d\d$/);
  });
});

describe('statements', () => {
  it('accepts a signed answer once', () => {
    const ctx = context();
    expect(acceptStatement(sign(answer()), ctx)).toEqual({ ok: true });
    expect(acceptStatement(sign(answer()), ctx).reason).toBe('statement replayed');
  });
  it('refuses a statement for another request (R2.9)', () => {
    expect(checkStatement(answer({ request: 'other' }), context()).reason).toBe('statement is for another request');
  });
  it('refuses stale and future statements', () => {
    expect(checkStatement(answer({ iat: 1796570110 - 301 }), context()).ok).toBe(false);
    expect(checkStatement(answer({ iat: 1796570110 + 60 }), context()).ok).toBe(false);
  });
  it('refuses a forged signature', () => {
    const forged = { ...sign(answer()), payload: answer({ answer: 'deny' }) };
    expect(acceptStatement(forged, context()).reason).toBe('bad signature');
  });
  it("refuses an answer from another person's device (R3.2)", () => {
    expect(acceptStatement(sign(answer({ person: 'me', device: 'dev_wife' })), context()).ok).toBe(false);
  });
  it("refuses an answer from the requester's own device, but not from their other factor (R3.4)", () => {
    expect(acceptStatement(sign(answer({ person: 'me', device: 'dev_me_phone' })), context()).reason).toMatch(/requester's device/);
    expect(acceptStatement(sign(answer({ person: 'me', device: 'dev_me_key' })), context()).ok).toBe(true);
  });
  it('accepts a presence code typed, tapped, read by Bluetooth or scanned, and nothing else', () => {
    const presence = (via) => answer({ typ: 'notjustme-presence/1', answer: undefined, anchor: 'parents', code: 'ABCD2345', via });
    for (const via of [undefined, 'typed', 'nfc', 'ble', 'qr']) expect(checkStatement(presence(via), context()).ok).toBe(true);
    expect(checkStatement(presence('radio'), context()).reason).toBe('unknown way of reading the code');
  });
});
