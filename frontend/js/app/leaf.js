/**
 * Leaf keys from WebAuthn PRF (spec/keys.md §2, spike S1). Registering creates a passkey (or uses a
 * security key) with the PRF extension, derives the leaf key from its PRF output, and registers only
 * the public key. Using a share asks the same authenticator again: the private key exists only in
 * memory while the share is unwrapped and re-wrapped.
 */
import { bytesToHex } from '@noble/hashes/utils.js';
import { PRF_SALT, deriveLeafKey } from '/lib/packages/core/keys.js';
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
 * Asks the authenticator for a key's private half, checking it matches the registered public key.
 * @param {{credential_id: string, public_key: string}} key
 * @returns {Promise<Uint8Array>} the secret key; drop it as soon as it is used
 */
export async function unlockLeafKey(key) {
  const { output } = await evaluate(key.credential_id);
  const derived = deriveLeafKey(output);
  if (bytesToHex(derived.publicKey) !== key.public_key) throw new Error('This authenticator does not hold that key');
  return derived.secretKey;
}
