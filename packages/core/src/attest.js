/**
 * Hardware attestation challenges (STATUS M1, spec/native.md §2). The app and the vault compute the
 * same values, so the app needs no round trip before making a key.
 *
 * - Android key attestation takes the challenge when the key is generated, before its public key
 *   exists, so the challenge binds the account and the key's alias (its `credential_id`). The
 *   certificate itself then carries the public key.
 * - App Attest attests a key of its own, not the leaf key, so its client data binds the challenge and
 *   the leaf's public key: the genuine app vouches that it made that key in the Secure Enclave.
 *
 * A challenge is not fresh: replaying an attestation can only claim again that the same key, for the
 * same account and alias, is in hardware, which stays true.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';

/**
 * @param {string} account the DBA account
 * @param {string} credentialId the key's alias on its device
 * @returns {Uint8Array} 32 bytes
 */
export function attestationChallenge(account, credentialId) {
  return sha256(utf8ToBytes(`notjustme-attest/1\n${account}\n${credentialId}`));
}

/**
 * App Attest's clientDataHash for a leaf key.
 * @param {Uint8Array} challenge from attestationChallenge
 * @param {string} publicKey the leaf's uncompressed P-256 point, hex
 * @returns {Uint8Array} 32 bytes
 */
export function appAttestClientData(challenge, publicKey) {
  return sha256(concatBytes(challenge, hexToBytes(publicKey)));
}
