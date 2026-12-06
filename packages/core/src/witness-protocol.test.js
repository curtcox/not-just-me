import { describe, expect, it } from 'vitest';
import { ed25519 } from '@noble/curves/ed25519.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { digestOf, receiptPayload, versionDocument, witnessSign, witnessVerify } from './witness-protocol.js';

describe('witness protocol', () => {
  it('signs and checks receipts, and refuses any change', () => {
    const seed = ed25519.utils.randomSecretKey();
    const pub = bytesToHex(ed25519.getPublicKey(seed));
    const receipt = receiptPayload({ witness: 'clock', digest: 'd1', opened_at: 1796570000 });
    const sig = witnessSign(receipt, seed);
    expect(witnessVerify(receipt, sig, pub)).toBe(true);
    expect(witnessVerify({ ...receipt, opened_at: 1796560000 }, sig, pub)).toBe(false);
    expect(witnessVerify(receipt, 'zz', pub)).toBe(false);
  });
  it('digests version documents canonically', () => {
    const a = versionDocument({ secret: 's', version: 1, procedure: { b: 1, a: 2 }, custodians: { me: 'acct_1' } });
    const b = versionDocument({ custodians: { me: 'acct_1' }, procedure: { a: 2, b: 1 }, version: 1, secret: 's' });
    expect(digestOf(a)).toBe(digestOf(b));
  });
});
