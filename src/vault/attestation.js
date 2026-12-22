/**
 * Checks that a hardware leaf key really is in hardware (task M1, spec/native.md §2), instead of
 * trusting the app's claim:
 *   - Android key attestation: the key's certificate chain from AndroidKeyStore, up to Google's roots,
 *     whose KeyDescription says where the key lives (TEE or StrongBox), that it is for key agreement,
 *     needs the person to unlock it, was made on a locked, verified device, and by this app.
 *   - App Attest: the genuine app, on a genuine iPhone, vouches for the leaf key's public key
 *     (`appAttestClientData`). Apple has no attestation for Secure Enclave keys themselves.
 * Either gives `{attested, hardware}`; a key whose check fails is still registered, as the app's own
 * claim, with the reason recorded.
 */
import { HOUR_MS } from '../../packages/core/src/durations.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { appAttestClientData, attestationChallenge } from '../../packages/core/src/attest.js';
import { children, int, readNode, seq, verifyChain } from './der.js';
import { decodeCbor } from './cbor.js';
import { APPLE_ROOTS, GOOGLE_ROOTS } from './attestation-roots.js';

const KEY_DESCRIPTION = '1.3.6.1.4.1.11129.2.1.17';
const APPLE_NONCE = '1.2.840.113635.100.8.2';
const STATUS_URL = 'https://android.googleapis.com/attestation/status';
const LEVELS = { 1: 'tee', 2: 'strongbox' };
const AGREE_KEY = 6;

const b64 = (text) => Uint8Array.from(atob(String(text)), (c) => c.charCodeAt(0));
const equal = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const problem = (message) => { throw Object.assign(new Error(message), { code: 'attestation' }); };

/** The tagged fields of an AuthorizationList, by tag number. */
function authorizations(node) {
  return new Map(seq(node).map((field) => [field.tag, children(field.body)[0]]));
}

/** Revoked certificate serials, cached for an hour. */
let revoked = { at: 0, serials: null };
async function revokedSerials(env, now) {
  if (env.ATTEST_REVOKED) return new Set(env.ATTEST_REVOKED);
  if (revoked.serials && now - revoked.at < HOUR_MS) return revoked.serials;
  const response = await (env.ATTEST_FETCH || fetch)(STATUS_URL);
  if (!response.ok) problem('Google’s revocation list could not be fetched');
  const serials = new Set(Object.keys((await response.json()).entries || {}).map((s) => s.toLowerCase().replace(/^0+(?=.)/, '')));
  revoked = { at: now, serials };
  return serials;
}

/**
 * @param {{chain: string[]}} attestation base64 DER certificates, the key's first
 * @param {{account: string, credential_id: string, public_key: string}} key
 * @param {Record<string, any>} env
 * @param {number} now
 */
async function androidKey(attestation, key, env, now) {
  const chain = (Array.isArray(attestation.chain) ? attestation.chain : []).map(b64);
  const roots = (env.ATTEST_GOOGLE_ROOTS || GOOGLE_ROOTS).map(b64);
  const certs = await verifyChain(chain, roots, now);
  const serials = await revokedSerials(env, now);
  if (certs.some((c) => serials.has(c.serial))) problem('A certificate in the chain is revoked');
  const leaf = certs[0];
  if (bytesToHex(leaf.publicKey) !== key.public_key) problem('The certificate is for another key');
  const ext = leaf.extensions.get(KEY_DESCRIPTION);
  if (!ext) problem('The certificate has no key description');
  const fields = seq(readNode(ext));
  const [attestLevel, keyMintLevel] = [int(fields[1]), int(fields[3])];
  if (!LEVELS[attestLevel] || attestLevel !== keyMintLevel) problem('The key is not kept in secure hardware');
  if (!equal(fields[4].body, attestationChallenge(key.account, key.credential_id))) problem('The attestation is for another account or key');
  const soft = authorizations(fields[6]);
  const hard = authorizations(fields[7]);
  const purposes = hard.get(1) ? children(hard.get(1).body).map(int) : [];
  if (!purposes.includes(AGREE_KEY)) problem('The key is not for key agreement');
  if (hard.get(2) && int(hard.get(2)) !== 3) problem('The key is not an EC key');
  if (hard.has(503)) problem('The key can be used without unlocking the phone');
  if (hard.get(702) && int(hard.get(702)) !== 0) problem('The key was imported, not made in the hardware');
  const root = hard.get(704) && seq(hard.get(704));
  const locked = root && root[1].body[0] !== 0;
  const boot = root && int(root[2]);
  if (!locked || (boot !== 0 && boot !== 1)) problem('The phone’s bootloader is unlocked or its software unverified');
  const app = soft.get(709) || hard.get(709);
  if (!app) problem('The attestation does not name the app');
  const [packages, digests] = seq(readNode(app.body));
  const names = seq(packages, 17).map((p) => new TextDecoder().decode(seq(p)[0].body));
  const pkg = env.ANDROID_PACKAGE || 'us.notjustme.app';
  if (!names.includes(pkg)) problem(`The key was made by another app, not ${pkg}`);
  const wanted = String(env.ANDROID_CERT_SHA256 || '').split(',').map((f) => f.replaceAll(':', '').trim().toLowerCase()).filter(Boolean);
  const signed = seq(digests, 17).map((d) => bytesToHex(d.body));
  if (wanted.length && !signed.some((d) => wanted.includes(d))) problem('The app that made the key is not signed with our certificate');
  return { attested: 'android-key', hardware: LEVELS[attestLevel] };
}

/**
 * @param {{key_id: string, object: string}} attestation App Attest's key id and attestation object, base64
 * @param {{account: string, credential_id: string, public_key: string}} key
 * @param {Record<string, any>} env
 * @param {number} now
 */
async function appAttest(attestation, key, env, now) {
  const roots = (env.ATTEST_APPLE_ROOTS || APPLE_ROOTS).map(b64);
  if (!roots.length) problem('Apple’s App Attest root is not configured');
  const object = decodeCbor(b64(attestation.object));
  if (object?.fmt !== 'apple-appattest') problem('Not an App Attest attestation');
  const certs = await verifyChain((object.attStmt?.x5c || []).map((c) => new Uint8Array(c)), roots, now);
  const authData = new Uint8Array(object.authData);
  const clientData = appAttestClientData(attestationChallenge(key.account, key.credential_id), key.public_key);
  const nonce = sha256(concatBytes(authData, clientData));
  const ext = certs[0].extensions.get(APPLE_NONCE);
  if (!ext || !equal(children(seq(readNode(ext))[0].body)[0].body, nonce)) problem('The attestation is for another key or account');
  const keyId = b64(attestation.key_id);
  if (!equal(sha256(certs[0].publicKey), keyId)) problem('The attestation’s key id does not match its certificate');
  const ids = String(env.APPLE_APP_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!ids.some((id) => equal(authData.subarray(0, 32), sha256(utf8ToBytes(id))))) problem('The attestation is for another app');
  const counter = new DataView(authData.buffer, authData.byteOffset + 33, 4).getUint32(0);
  const aaguid = new TextDecoder().decode(authData.subarray(37, 53)).replace(/\0+$/, '');
  const credLength = new DataView(authData.buffer, authData.byteOffset + 53, 2).getUint16(0);
  if (counter !== 0) problem('The App Attest key was used before');
  if (aaguid !== 'appattest' && !(aaguid === 'appattestdevelop' && env.APP_ATTEST_DEVELOPMENT === 'allow')) problem('The attestation is from a development build');
  if (!equal(authData.subarray(55, 55 + credLength), keyId)) problem('The attestation’s credential does not match its key id');
  return { attested: 'apple-appattest', hardware: 'secure-enclave' };
}

/**
 * Checks a key's attestation.
 * @param {any} attestation from POST /me/keys
 * @param {{account: string, credential_id: string, public_key: string, hardware: string}} key
 * @param {Record<string, any>} env
 * @param {number} now
 * @returns {Promise<{attested: string, hardware: string} | {attested: false, attestation_problem: string}>}
 */
export async function checkAttestation(attestation, key, env, now) {
  try {
    if (!key.credential_id) problem('A hardware key needs its alias as credential_id');
    if (attestation?.format === 'android-key') return await androidKey(attestation, key, env, now);
    if (attestation?.format === 'apple-appattest') return await appAttest(attestation, key, env, now);
    problem('Unknown attestation format');
  } catch (error) {
    return { attested: false, attestation_problem: String(error.message).slice(0, 200) };
  }
}

/** For tests: forget the cached revocation list. */
export const resetRevocationCache = () => { revoked = { at: 0, serials: null }; };
