/**
 * The native apps' bridge (STATUS M1, spec/native.md). In the iOS and Android shells the same app
 * runs inside Capacitor, which adds plugins; in a browser none of this exists and every function
 * here says so, so the web app is unchanged.
 *
 * NjmKeys keeps leaf keys in the Secure Enclave or StrongBox (spec/native.md §2). Its private half
 * never leaves the hardware: the app asks for the Diffie-Hellman step against the encapsulated keys
 * of the shares it opens, after one biometric check.
 */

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
 * @returns {Promise<{publicKey: string, hardware: string}>} the uncompressed P-256 public key in hex
 */
export async function createHardwareKey(alias) {
  const { publicKey, hardware } = await plugin('NjmKeys').create({ alias });
  return { publicKey: publicKey.toLowerCase(), hardware };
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
