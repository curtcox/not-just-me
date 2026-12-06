/**
 * What a WebAuthn authenticator says about itself, and what that means for a binding (master plan
 * §3.4, spike S1). Runs in browsers and in Node; it uses no browser API.
 */

/**
 * Flags from authenticator data (WebAuthn §6.1): byte 32, after the 32-byte RP id hash.
 * @param {Uint8Array} authData
 */
export function parseFlags(authData) {
  if (!(authData instanceof Uint8Array) || authData.length < 37) throw new RangeError('authenticator data is too short');
  const f = authData[32];
  return {
    userPresent: Boolean(f & 0x01),
    userVerified: Boolean(f & 0x04),
    backupEligible: Boolean(f & 0x08),
    backedUp: Boolean(f & 0x10),
    attestedCredentialData: Boolean(f & 0x40),
    extensionData: Boolean(f & 0x80),
    signCount: ((authData[33] << 24) | (authData[34] << 16) | (authData[35] << 8) | authData[36]) >>> 0,
  };
}

/**
 * The binding a credential can back.
 * - `device-bound`: not backup-eligible, such as a security key. It can back a non-transferable
 *   binding (R6.3).
 * - `synced`: backup-eligible, such as a passkey in iCloud Keychain or Google Password Manager. It is
 *   transferable through the platform account, so it is labelled that way and cannot back a
 *   non-transferable binding (threat model A7).
 * A backed-up credential that claims not to be backup-eligible is invalid (WebAuthn §6.1.3).
 * @param {{backupEligible: boolean, backedUp: boolean}} flags
 * @returns {{strength: 'device-bound' | 'synced', canBeNonTransferable: boolean, label: string}}
 */
export function bindingStrength({ backupEligible, backedUp }) {
  if (backedUp && !backupEligible) throw new Error('invalid flags: backed up but not backup-eligible');
  if (!backupEligible) return { strength: 'device-bound', canBeNonTransferable: true, label: 'This device only' };
  return { strength: 'synced', canBeNonTransferable: false, label: 'Transferable via your platform account' };
}

/**
 * Whether a WebAuthn PRF result can derive a leaf key.
 * @param {any} extensionResults `credential.getClientExtensionResults()`
 * @returns {Uint8Array | null} the 32-byte `results.first`, or null
 */
export function prfOutput(extensionResults) {
  const first = extensionResults?.prf?.results?.first;
  if (!first) return null;
  const bytes = first instanceof Uint8Array ? first : new Uint8Array(first);
  return bytes.length === 32 ? bytes : null;
}
