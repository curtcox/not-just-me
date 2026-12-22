/**
 * The native apps' bridge (task M1, spec/native.md). In the iOS and Android shells the same app
 * runs inside Capacitor, which adds plugins; in a browser none of this exists and every function
 * here says so, so the web app is unchanged.
 *
 * NjmKeys keeps leaf keys in the Secure Enclave or StrongBox (spec/native.md §2). Its private half
 * never leaves the hardware: the app asks for the Diffie-Hellman step against the encapsulated keys
 * of the shares it opens, after one biometric check.
 */

import { SECOND_MS } from '/lib/packages/core/durations.js';

/** Capacitor, when running in a native shell. */
const capacitor = () => (window.Capacitor?.isNativePlatform?.() ? window.Capacitor : null);

/** Whether this is a native shell, and which. @returns {'ios' | 'android' | null} */
export function nativePlatform() {
  const cap = capacitor();
  return cap ? cap.getPlatform() : null;
}

function plugin(name) {
  const cap = capacitor();
  if (!cap) return null;
  return cap.Plugins?.[name] || cap.registerPlugin?.(name) || null;
}

/**
 * The hardware key store, if this device has one.
 * @returns {Promise<{hardware: 'secure-enclave' | 'strongbox' | 'tee'} | null>}
 */
export async function hardwareKeys() {
  const keys = plugin('NjmKeys');
  if (!keys) return null;
  const status = await keys.status().catch(() => null);
  return status?.available ? { hardware: status.hardware } : null;
}

/**
 * Creates a key in hardware. It needs the person's biometrics (or device passcode) to be used, and is
 * gone if they are re-enrolled, so it can never move to another device.
 * @param {string} alias
 * @param {string} challenge attestationChallenge (packages/core/src/attest.js), hex; Android's key
 *   attestation certifies it with the key
 * @returns {Promise<{publicKey: string, hardware: string, attestation?: {format: 'android-key', chain: string[]}}>}
 *   the uncompressed P-256 public key in hex
 */
export async function createHardwareKey(alias, challenge) {
  const { publicKey, hardware, attestation } = await plugin('NjmKeys').create({ alias, challenge });
  return { publicKey: publicKey.toLowerCase(), hardware, ...(attestation?.chain?.length ? { attestation: { format: 'android-key', chain: attestation.chain } } : {}) };
}

/**
 * App Attest (iOS): the genuine app vouches for a client-data hash, here one that binds a leaf key.
 * Null where it is not offered (Android, simulators, older iPhones) or fails: the key is then
 * registered as the app's own claim.
 * @param {string} clientDataHash appAttestClientData, hex
 * @returns {Promise<{format: 'apple-appattest', key_id: string, object: string} | null>}
 */
export async function attestHardwareKey(clientDataHash) {
  const keys = plugin('NjmKeys');
  if (nativePlatform() !== 'ios' || !keys?.attest) return null;
  const result = await keys.attest({ clientDataHash }).catch(() => null);
  return result?.keyId && result?.object ? { format: 'apple-appattest', key_id: result.keyId, object: result.object } : null;
}

/**
 * The Diffie-Hellman step for each encapsulated key, after one biometric check.
 * @param {string} alias
 * @param {string[]} peers uncompressed P-256 points in hex
 * @param {string} reason shown in the biometric prompt
 * @returns {Promise<string[]>} each shared x-coordinate (32 bytes) in hex, in order
 */
export async function hardwareAgree(alias, peers, reason) {
  const { secrets } = await plugin('NjmKeys').agree({ alias, peers, reason });
  if (!Array.isArray(secrets) || secrets.length !== peers.length) throw new Error('The secure key did not answer');
  return secrets.map((s) => s.toLowerCase());
}

/**
 * Turns on notices in a native app (spec/native.md §3): asks permission, and returns the FCM
 * registration token the vault sends to. Uses @capacitor-firebase/messaging.
 * @returns {Promise<{platform: 'ios' | 'android', token: string}>}
 */
export async function nativePushToken() {
  const messaging = plugin('FirebaseMessaging');
  if (!messaging) throw new Error('Notices are not available in this app');
  const { receive } = await messaging.requestPermissions();
  if (receive !== 'granted') throw new Error('Notices are turned off for this app in the phone’s settings');
  const { token } = await messaging.getToken();
  return { platform: nativePlatform(), token };
}

/**
 * The fragment of an in-app URL, if it is one the app's own routes use; anything else is ignored, so
 * a link or notice can only move within the app.
 * @param {string} url
 * @returns {string | null}
 */
export function appHash(url) {
  const at = String(url || '').indexOf('#');
  const hash = at < 0 ? '' : String(url).slice(at);
  return /^#\/[\w/-]*$/.test(hash) ? hash : null;
}

/**
 * Opens what a tapped notice is about: a push notice from the vault (spec/native.md §3) or a reminder
 * the app scheduled itself (liveness.js).
 * @param {(hash: string) => void} go
 */
export function onNativeNoticeOpened(go) {
  plugin('FirebaseMessaging')?.addListener?.('notificationActionPerformed', (event) => {
    const hash = appHash(event?.notification?.data?.url);
    if (hash) go(hash);
  });
  plugin('LocalNotifications')?.addListener?.('localNotificationActionPerformed', (event) => {
    const hash = appHash(event?.notification?.extra?.hash);
    if (hash) go(hash);
  });
}

/**
 * Universal links and App Links (task PL6): https://notjustme.us/app/#/… opens in the app at the
 * same screen. Only links to the pinned origin's /app/ are followed.
 * @param {string} origin the vault's origin
 * @param {(hash: string) => void} go
 */
export function onAppLinkOpened(origin, go) {
  plugin('App')?.addListener?.('appUrlOpen', (event) => {
    let url;
    try { url = new URL(event?.url); } catch { return; }
    if (url.origin !== origin || !url.pathname.startsWith('/app')) return;
    const hash = appHash(url.href);
    if (hash) go(hash);
  });
}

/**
 * Calls back each time the app returns to the front.
 * @param {() => void} fn
 */
export function onResume(fn) {
  plugin('App')?.addListener?.('resume', fn);
}

/** The phone's own scheduled notifications (@capacitor/local-notifications), in the apps only. */
export const localNotifications = () => plugin('LocalNotifications');

/**
 * Anchors served nearby (spec/anchors.md §2): the NjmNearby plugin. An anchor serves its nearby link
 * by NFC (Android, as a tag phones can tap) and Bluetooth LE; a phone reads it by Bluetooth.
 * @returns {Promise<{serve: boolean, nfc: boolean, read: boolean} | null>}
 */
export async function nearbyStatus() {
  const nearby = plugin('NjmNearby');
  if (!nearby) return null;
  return nearby.status().catch(() => null);
}

/**
 * Serves the anchor's current links, replacing any served before; with no links, stops.
 * @param {{nfc: string, ble: string} | null} links
 */
export async function serveNearby(links) {
  const nearby = plugin('NjmNearby');
  if (!nearby) return;
  await (links ? nearby.serve(links) : nearby.stop()).catch(() => {});
}

/**
 * Reads the link of an anchor nearby by Bluetooth: in the apps through NjmNearby, in a browser
 * through Web Bluetooth where it exists (Chrome on Android and desktop), which asks the person to
 * choose the anchor.
 * @param {{service: string, characteristic: string}} ids
 * @returns {Promise<string>}
 */
export async function readNearby({ service, characteristic }) {
  const nearby = plugin('NjmNearby');
  if (nearby) return (await nearby.read({ timeout: 20 * SECOND_MS })).link;
  if (!navigator.bluetooth) throw new Error('This browser cannot use Bluetooth: type the code instead');
  const device = await navigator.bluetooth.requestDevice({ filters: [{ services: [service] }] });
  const server = await device.gatt.connect();
  try {
    const value = await (await (await server.getPrimaryService(service)).getCharacteristic(characteristic)).readValue();
    return new TextDecoder().decode(value);
  } finally {
    server.disconnect();
  }
}

/** Whether this phone or browser can read an anchor by Bluetooth. */
export async function canReadNearby() {
  if (plugin('NjmNearby')) return !!(await nearbyStatus())?.read;
  return !!(await navigator.bluetooth?.getAvailability?.().catch(() => false));
}
