/**
 * Leaf keys from WebAuthn PRF (spec/keys.md §2, spike S1). Registering creates a passkey (or uses a
 * security key) with the PRF extension, derives the leaf key from its PRF output, and registers only
 * the public key. Using a share asks the same authenticator again: the private key exists only in
 * memory while the share is unwrapped and re-wrapped.
 *
 * In the native apps the leaf key is made in the Secure Enclave or StrongBox instead (STATUS M1,
 * spec/native.md §2): its private half never exists outside the hardware.
 */
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { PRF_SALT, deriveLeafKey, encapsulations } from '/lib/packages/core/keys.js';
import { encOf } from '/lib/packages/core/hpke.js';
import { appAttestClientData, attestationChallenge } from '/lib/packages/core/attest.js';
import { attestHardwareKey, createHardwareKey, hardwareAgree, hardwareKeys } from './native.js';
import { bindingStrength, parseFlags, prfOutput } from '/lib/packages/client/authenticator.js';

const b64u = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const unb64u = (text) => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (text.length % 4)) % 4)), (c) => c.charCodeAt(0));

/** Whether this browser can make leaf keys at all. */
export async function prfSupported() {
  if (!window.PublicKeyCredential) return false;
  const caps = await window.PublicKeyCredential.getClientCapabilities?.().catch(() => null);
  return caps ? caps['extension:prf'] !== false : true;
}

async function evaluate(credentialId) {
  const assertion = await navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)), rpId: location.hostname, userVerification: 'required',
      allowCredentials: [{ type: 'public-key', id: unb64u(credentialId) }],
      extensions: { prf: { eval: { first: PRF_SALT } } },
    },
  });
  const output = prfOutput(assertion.getClientExtensionResults());
  if (!output) throw new Error('This authenticator did not return a PRF result');
  return { output, flags: parseFlags(new Uint8Array(assertion.response.authenticatorData)) };
}

/**
 * Creates an authenticator credential and derives its leaf key.
 * @param {{account: string, name: string}} who
 * @returns {Promise<{credential_id: string, public_key: string, backup_eligible: boolean, backup_state: boolean, strength: ReturnType<typeof bindingStrength>}>}
 */
export async function createLeafKey({ account, name }) {
  const hardware = await hardwareKeys();
  if (hardware) {
    const alias = `njm-leaf-${bytesToHex(crypto.getRandomValues(new Uint8Array(12)))}`;
    const challenge = attestationChallenge(account, alias);
    const created = await createHardwareKey(alias, bytesToHex(challenge));
    // Android attests the key as it is made; on iOS, App Attest then vouches for its public key.
    const attestation = created.attestation || (await attestHardwareKey(bytesToHex(appAttestClientData(challenge, created.publicKey))));
    return { credential_id: alias, public_key: created.publicKey, backup_eligible: false, backup_state: false, hardware: created.hardware, ...(attestation ? { attestation } : {}), strength: bindingStrength({ backupEligible: false, backedUp: false }) };
  }
  const created = await navigator.credentials.create({
    publicKey: {
      rp: { id: location.hostname, name: 'Not Just Me' },
      user: { id: new TextEncoder().encode(account).slice(0, 64), name: account, displayName: name },
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
      extensions: { prf: { eval: { first: PRF_SALT } } },
    },
  });
  const credentialId = b64u(created.rawId);
  const results = created.getClientExtensionResults();
  if (results.prf?.enabled === false) throw new Error('This authenticator cannot make leaf keys (no PRF). Try another passkey or a security key.');
  // Some authenticators answer PRF only on a later assertion.
  const output = prfOutput(results) || (await evaluate(credentialId)).output;
  const flags = parseFlags(new Uint8Array(created.response.getAuthenticatorData()));
  const { publicKey } = deriveLeafKey(output);
  return { credential_id: credentialId, public_key: bytesToHex(publicKey), backup_eligible: flags.backupEligible, backup_state: flags.backedUp, strength: bindingStrength(flags) };
}

/**
 * Unlocks a key to open one stored share. For a passkey, the authenticator gives the key's private
 * half, checked against the registered public key. For a hardware key, the hardware answers the
 * Diffie-Hellman step for each of the share's encapsulated keys, and the result can open only that
 * share. Pass the result to openShare or rewrapForRequest, then to forget().
 * @param {{credential_id: string, public_key: string, hardware?: string}} key
 * @param {{wrapped?: string, parts?: {wrapped: string}[]}} share the stored share it will open
 * @param {{also?: string[]}} [options] other values sealed to the key (hex) it must open, such as
 *   signing nonces
 * @returns {Promise<Uint8Array | {publicKey: Uint8Array, dh: (enc: Uint8Array) => Uint8Array}>}
 */
export async function unlockLeafKey(key, share, { also = [] } = {}) {
  if (key.hardware) {
    if (!(await hardwareKeys())) throw new Error(`The key ${key.label || ''} is kept in another device's secure hardware`);
    const peers = [...new Set([...encapsulations(share), ...also.map((sealed) => bytesToHex(encOf(hexToBytes(sealed))))])];
    const answers = await hardwareAgree(key.credential_id, peers, 'Unlock your share');
    const byPeer = new Map(peers.map((p, i) => [p, hexToBytes(answers[i])]));
    return { publicKey: hexToBytes(key.public_key), dh: (enc) => byPeer.get(bytesToHex(enc)) };
  }
  const { output } = await evaluate(key.credential_id);
  const derived = deriveLeafKey(output);
  if (bytesToHex(derived.publicKey) !== key.public_key) throw new Error('This authenticator does not hold that key');
  return derived.secretKey;
}

/** Drops an unlocked key: zeroes a private half, or the hardware's answers. */
export function forget(unlocked) {
  if (unlocked instanceof Uint8Array) unlocked.fill(0);
  else unlocked.dh = () => { throw new Error('forgotten'); };
}
