/** The signed DBA webhook messages and callback (DBA spec/events.md §6). */
import { decodeJws, exportPublicJwk, generateKeyPair, importJwk, signJws, verifyJws } from '../../vendor/dba-verify/src/index.js';
import { DAY_SECONDS, SECOND_MS, digestOf } from '../../packages/core/index.js';
import { ACTION_DIGEST, GATE_ID } from '../../packages/core/index.js';
import { check } from './errors.js';

const EVENT = 'dba-gate+jwt';
const ANSWER = 'dba-gate-answer+jwt';
/** What the gate saw, for the service DBA answers (DBA spec/events.md §6). */
const EVIDENCE = 'dba-gate-evidence+jwt';
export const GATE_BODY_LIMIT = 8192;
const GATE_REQUEST_ID = /^gtr_[A-Za-z0-9]{16}$/;
const CALLBACK_PATH = /^\/api\/v1\/gate-links\/[A-Za-z0-9_.-]+\/callback$/;

export async function newGateKey() {
  const { privateKey, publicKey } = await generateKeyPair(true);
  return { private: await crypto.subtle.exportKey('jwk', privateKey), public: await exportPublicJwk(publicKey) };
}

const bounded = (value, limit) => typeof value === 'string' && value.length > 0 && value.length <= limit;

/** The callback is an exact DBA link on the configured issuer, never an arbitrary fetch target. */
function gateCallback(value, issuer) {
  if (!bounded(value, 2048) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.origin === new URL(issuer).origin && value === `${url.origin}${url.pathname}` && CALLBACK_PATH.test(url.pathname);
}

function httpAction(http) {
  check(typeof http?.method === 'string' && /^[A-Z]{1,16}$/.test(http.method) && typeof http.body_sha256 === 'string' && ACTION_DIGEST.test(http.body_sha256), 'bad_request', 'A gate must bind an HTTP method, URL and body digest');
  check(bounded(http.url, 2048) && URL.canParse(http.url), 'bad_request', 'The protected action needs a web URL');
  const url = new URL(http.url);
  check(['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && !url.hash, 'bad_request', 'The protected action needs a web URL without credentials or a fragment');
  return { method: http.method, origin: url.origin, body_sha256: http.body_sha256 };
}

async function checkSignature(jws, verifier) {
  let decoded;
  try { decoded = decodeJws(jws, GATE_BODY_LIMIT); } catch { check(false, 'bad_request', 'Expected a DBA gate JWS'); }
  const { header, payload } = decoded;
  check(header.typ === EVENT && header.alg === 'ES256' && bounded(header.kid, 128), 'bad_evidence', 'Expected an ES256 DBA gate JWS');
  const keyFor = async (force) => (await verifier.jwks(force)).keys.find((key) => key.kid === header.kid);
  const key = await keyFor(false) || await keyFor(true);
  check(key && await verifyJws(jws, key).catch(() => false), 'bad_evidence', 'The DBA gate signature does not check out');
  return payload;
}

/** Verifies issuer, exact webhook audience, lifetime and the signed HTTP binding before use. */
export async function readGateEvent(jws, { verifier, url, now }) {
  const event = await checkSignature(jws, verifier);
  check(event.iss === verifier.issuer && event.aud === url, 'bad_evidence', 'The gate event is for another issuer or webhook');
  check(Number.isSafeInteger(event.iat) && Number.isSafeInteger(event.exp) && event.iat <= now + 30 && event.exp > event.iat && event.exp <= event.iat + 7 * DAY_SECONDS + 1, 'bad_request', 'Invalid gate event lifetime');
  check((event.type === 'gate.test' || event.type === 'gate.request') && typeof event.gate === 'string' && GATE_ID.test(event.gate) && bounded(event.account, 128) && bounded(event.jti, 128), 'bad_request', 'Invalid DBA gate event');
  if (event.type === 'gate.test' || event.exp <= now || event.on_timeout !== 'deny') return { type: event.type, account: event.account, gate: event.gate, usable: event.type === 'gate.test' && event.exp > now };
  return protectedEvent(event, verifier.issuer);
}

function protectedEvent(event, issuer) {
  check(typeof event.request === 'string' && GATE_REQUEST_ID.test(event.request) && Number.isInteger(event.entry) && event.entry >= 0 && event.entry < 3 && gateCallback(event.callback, issuer), 'bad_request', 'Invalid gate request or callback');
  check(typeof event.number === 'string' && /^\d{2}$/.test(event.number), 'bad_request', 'Invalid DBA matching number');
  check(typeof event.device?.id === 'string' && /^dev_[A-Za-z0-9]{8,64}$/.test(event.device.id) && bounded(event.action, 128) && bounded(event.audience, 253), 'bad_request', 'Invalid gate action');
  const http = httpAction(event.http);
  const { type, account, gate, request, entry, exp, callback, action, audience, number } = event;
  const target = digestOf({ iss: event.iss, aud: event.aud, account, gate, request, entry, exp, device: event.device.id, action, audience, resource: event.resource ?? null, method: http.method, url: event.http.url, body_sha256: http.body_sha256 });
  return { type, usable: true, account, gate, request, entry, exp, callback, device: event.device.id, target, action, audience, number, ...http };
}

/** Sends a previously settled decision to this issuer. Only retries transient delivery failures. */
export async function postGateAnswer(event, decision, key, { issuer, now, evidence = [], fetcher = fetch }) {
  if (event.exp * SECOND_MS <= now || !gateCallback(event.callback, issuer)) return true;
  const { gate, request, entry } = event;
  const signer = await importJwk(key);
  const pieces = await Promise.all(evidence.map((claims) => signJws({ typ: EVIDENCE }, claims, signer)));
  const body = await signJws({ typ: ANSWER }, { gate, request, entry, decision, iat: Math.floor(now / SECOND_MS), ...(pieces.length ? { evidence: pieces } : {}) }, signer);
  let response;
  try {
    // Never followed. Workers refuse `redirect: 'error'` with an exception, so it is checked below.
    response = await fetcher(event.callback, { method: 'POST', headers: { 'content-type': 'application/jwt' }, body, redirect: 'manual', signal: AbortSignal.timeout(5 * SECOND_MS) });
  } catch { return false; }
  await response.body?.cancel().catch(() => {});
  const { status } = response;
  return (status >= 200 && status < 300) || (status >= 400 && status < 500 && status !== 429);
}
