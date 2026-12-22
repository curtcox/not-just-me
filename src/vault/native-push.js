/**
 * Notices to the native apps (task M1, spec/native.md §3) through Firebase Cloud Messaging's HTTP
 * v1 API, which delivers to Android directly and to iOS through APNs. APNs itself needs HTTP/2,
 * which a Worker's outbound fetch does not offer, so iOS goes through FCM too.
 *
 * Unlike Web Push, these notices are not encrypted to the device: Google (and Apple, for iOS) can
 * read their short text, which names who asks and which secret, never a purpose or anything secret
 * (review log N16).
 *
 * Configured by the Worker secret FCM_SERVICE_ACCOUNT: a Google service account's JSON key with
 * permission to send for the Firebase project (docs/ops/setup.md §5).
 */
import { DAY_SECONDS, HOUR_SECONDS, MINUTE_MS, SECOND_MS } from '../../packages/core/src/durations.js';
import { b64u } from '../../vendor/dba-verify/src/jose.js';
import { VaultError } from './errors.js';

const TIMEOUT_MS = 5 * SECOND_MS;
const TTL_SECONDS = DAY_SECONDS;
const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const FCM_TOKEN = /^[A-Za-z0-9_:-]{100,4096}$/;
const encoder = new TextEncoder();

/**
 * Validates an app's registration: `{platform: 'ios' | 'android', token}`, where token is the FCM
 * registration token. Returns the stored form.
 * @param {any} value
 */
export function cleanNativeToken(value) {
  const ok = value && typeof value === 'object' && ['ios', 'android'].includes(value.platform) && typeof value.token === 'string' && FCM_TOKEN.test(value.token);
  if (!ok) throw new VaultError(400, 'invalid_token', 'native must be {platform: "ios" or "android", token: an FCM registration token}');
  return { native: 'fcm', platform: value.platform, token: value.token, endpoint: `fcm:${value.token}` };
}

const accounts = new Map();

/** The parsed service account, with its RS256 signing key. Null when native push is not configured. */
async function serviceAccount(env) {
  if (!env.FCM_SERVICE_ACCOUNT) return null;
  let cached = accounts.get(env.FCM_SERVICE_ACCOUNT);
  if (!cached) {
    const { project_id, client_email, private_key } = JSON.parse(env.FCM_SERVICE_ACCOUNT);
    const der = Uint8Array.from(atob(private_key.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')), (c) => c.charCodeAt(0));
    const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
    cached = { project_id, client_email, key, token: null, expires: 0 };
    accounts.set(env.FCM_SERVICE_ACCOUNT, cached);
  }
  return cached;
}

/**
 * An OAuth access token for FCM, from a JWT the service account signs (RFC 7523). Cached until a
 * few minutes before it expires.
 */
async function accessToken(env, account, now) {
  if (account.token && account.expires - 5 * MINUTE_MS > now) return account.token;
  const iat = Math.floor(now / SECOND_MS);
  const enc = (o) => b64u(encoder.encode(JSON.stringify(o)));
  const input = `${enc({ alg: 'RS256', typ: 'JWT' })}.${enc({ iss: account.client_email, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + HOUR_SECONDS })}`;
  const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', account.key, encoder.encode(input)));
  const fetcher = env.PUSH_FETCH || fetch;
  const response = await fetcher(TOKEN_URL, {
    method: 'POST', signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${input}.${b64u(signature)}` }).toString(),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || typeof data.access_token !== 'string') throw new Error(`token endpoint answered ${response.status}`);
  account.token = data.access_token;
  account.expires = now + (Number(data.expires_in) || HOUR_SECONDS) * SECOND_MS;
  return account.token;
}

/** The FCM message for a notice: shown by the system, and the URL opens in the app. */
export function fcmMessage(token, { title, body, url, tag }) {
  return {
    message: {
      token,
      notification: { title, body },
      data: { url: url || '/app/', tag: tag || '' },
      android: { priority: 'high', ttl: `${TTL_SECONDS}s`, notification: { tag: tag || undefined } },
      apns: { headers: { 'apns-priority': '10' }, payload: { aps: { 'thread-id': tag || undefined, sound: 'default' } } },
    },
  };
}

/**
 * Sends one notice to one app. Never throws; returns { ok, status, gone } like sendNotice (gone: the
 * app was uninstalled or its token replaced, so the registration can be dropped).
 * @param {Record<string, any>} env
 * @param {{token: string}} registration
 * @param {{title: string, body: string, url?: string, tag?: string}} message
 */
export async function sendNativeNotice(env, registration, message, now = Date.now()) {
  try {
    const account = await serviceAccount(env);
    if (!account) return { ok: false, status: 0, error: 'push_unavailable' };
    const fetcher = env.PUSH_FETCH || fetch;
    const response = await fetcher(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(account.project_id)}/messages:send`, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${await accessToken(env, account, now)}` },
      body: JSON.stringify(fcmMessage(registration.token, message)),
    });
    const data = response.ok ? null : await response.json().catch(() => null);
    const code = data?.error?.details?.find?.((d) => d.errorCode)?.errorCode || data?.error?.status;
    return { ok: response.ok, status: response.status, gone: response.status === 404 || code === 'UNREGISTERED' };
  } catch (error) {
    return { ok: false, status: 0, error: error.name === 'TimeoutError' ? 'timeout' : 'network_error' };
  }
}
