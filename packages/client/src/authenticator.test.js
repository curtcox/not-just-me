import { describe, expect, it } from 'vitest';
import { bindingStrength, parseFlags, prfOutput } from './authenticator.js';

const authData = (flags, count = 7) => {
  const data = new Uint8Array(37);
  data[32] = flags;
  data[36] = count;
  return data;
};

describe('authenticator flags', () => {
  it('reads UP, UV, BE, BS and the counter', () => {
    expect(parseFlags(authData(0x01 | 0x04 | 0x08 | 0x10))).toMatchObject({ userPresent: true, userVerified: true, backupEligible: true, backedUp: true, signCount: 7 });
    expect(parseFlags(authData(0x01))).toMatchObject({ userVerified: false, backupEligible: false });
    expect(() => parseFlags(new Uint8Array(10))).toThrow(RangeError);
  });

  it('labels synced passkeys as transferable and security keys as device-bound', () => {
    expect(bindingStrength({ backupEligible: false, backedUp: false })).toMatchObject({ strength: 'device-bound', canBeNonTransferable: true });
    expect(bindingStrength({ backupEligible: true, backedUp: false })).toMatchObject({ strength: 'synced', canBeNonTransferable: false });
    expect(bindingStrength({ backupEligible: true, backedUp: true }).label).toBe('Transferable via your platform account');
    expect(() => bindingStrength({ backupEligible: false, backedUp: true })).toThrow();
  });

  it('accepts only a 32-byte PRF result', () => {
    expect(prfOutput({ prf: { results: { first: new Uint8Array(32).buffer } } })).toHaveLength(32);
    expect(prfOutput({ prf: { enabled: true } })).toBeNull();
    expect(prfOutput({ prf: { results: { first: new Uint8Array(16) } } })).toBeNull();
    expect(prfOutput({})).toBeNull();
  });
});
