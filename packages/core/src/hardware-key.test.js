// Leaf keys in hardware (STATUS M1): a Secure Enclave or StrongBox key never exports its private
// half, and can only do the Diffie-Hellman step. Every share a software key opens, a recipient made
// of that step alone opens too, and a wrong step opens nothing.
import { describe, expect, it } from 'vitest';
import { p256 } from '@noble/curves/nist.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { encOf, generateKeyPair, open, recipientOf, seal } from './hpke.js';
import { encapsulations, openShare, partKey, wrapShare } from './keys.js';

/** What the native plugin does: ECDH inside the hardware, returning the shared x-coordinate. */
function hardwareKey() {
  const { secretKey, publicKey } = generateKeyPair();
  const calls = [];
  return { publicKey, calls, agree: (enc) => { calls.push(bytesToHex(enc)); return p256.getSharedSecret(secretKey, enc, true).slice(1); } };
}

describe('a recipient with only a dh step', () => {
  it('opens what was sealed to its public key, and is given the encapsulated key', () => {
    const hw = hardwareKey();
    const sealed = seal(hw.publicKey, new Uint8Array([1, 2, 3]), { aad: new Uint8Array([9]) });
    expect(open({ publicKey: hw.publicKey, dh: hw.agree }, sealed, { aad: new Uint8Array([9]) })).toEqual(new Uint8Array([1, 2, 3]));
    expect(hw.calls).toEqual([bytesToHex(encOf(sealed))]);
  });

  it('refuses a dh step from another key, or one that returns the wrong length', () => {
    const hw = hardwareKey();
    const other = hardwareKey();
    const sealed = seal(hw.publicKey, new Uint8Array([1]));
    expect(() => open({ publicKey: hw.publicKey, dh: other.agree }, sealed)).toThrow();
    expect(() => open({ publicKey: hw.publicKey, dh: () => new Uint8Array(33) }, sealed)).toThrow(/32-byte/);
    expect(() => recipientOf({ publicKey: hw.publicKey })).toThrow(TypeError);
  });

  it('opens dealt and re-shared shares after answering each encapsulation in advance', () => {
    const hw = hardwareKey();
    const where = { secret: 'sec_1', version: 3 };
    const dealt = { path: '0', key: 'person:wife#phone', wrapped: bytesToHex(wrapShare(hw.publicKey, 42n, { ...where, path: '0', key: 'person:wife#phone' })) };
    const reshared = {
      path: '0', key: 'person:wife#phone',
      parts: [['vault', '02', 5n], ['me#phone', '03', 7n]].map(([from, weight, value]) => ({ from, weight, wrapped: bytesToHex(wrapShare(hw.publicKey, value, { ...where, path: '0', key: partKey('person:wife#phone', from) })) })),
    };
    for (const [share, expected] of [[dealt, 42n], [reshared, 2n * 5n + 3n * 7n]]) {
      // The app asks the plugin for every answer at once (one biometric prompt), then opens synchronously.
      const answers = new Map(encapsulations(share).map((enc) => [enc, hw.agree(hexToBytes(enc))]));
      const recipient = { publicKey: hw.publicKey, dh: (enc) => answers.get(bytesToHex(enc)) };
      expect(openShare(recipient, share, where)).toBe(expected);
    }
  });
});
