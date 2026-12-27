/**
 * Routes for the notjustme.us Worker (src/index.js). Static assets from frontend/ are served before
 * the Worker runs. Every route is declared in ROUTES with its access, as in devicebasedauth.org; a
 * test fails for a route without one. Access is `public`, `person` (any signed-in DBA device), or
 * one of the audience's actions (`request`, `approve`, `manage`), checked against the device
 * credential's grants (src/auth.js).
 */
import { ACCESS, authorize, verifierFor } from './auth.js';
import { apiError, respondError, VaultError } from './vault/errors.js';
import { notify } from './vault/notices.js';
import { ensureUse } from './vault/billing.js';
import { GATE_BODY_LIMIT, readGateEvent } from './vault/gate-webhook.js';
import { SECOND_MS } from '../packages/core/index.js';
import { VAULT_HANDLERS } from './vault/service.js';
import { stubs } from './vault/stubs.js';
import { syncReminder } from './vault/reminders.js';

export const PUBLIC = 'public';
const V1 = '/api/v1';
const S = `${V1}/secrets/:id`;
const R = `${S}/requests/:digest`;

/** @type {{method: string, path: string, access: string, handler: string, max_body?: number}[]} */
export const ROUTES = [
  { method: 'GET', path: '/health', access: PUBLIC, handler: 'health' },
  { method: 'GET', path: '/version', access: PUBLIC, handler: 'version' },
  { method: 'GET', path: '/.well-known/devicebasedauth.json', access: PUBLIC, handler: 'dba-domain' },
  { method: 'GET', path: '/.well-known/apple-app-site-association', access: PUBLIC, handler: 'apple-app-links' },
  { method: 'GET', path: '/.well-known/assetlinks.json', access: PUBLIC, handler: 'android-app-links' },
  { method: 'GET', path: `${V1}/config`, access: PUBLIC, handler: 'config' },
  { method: 'GET', path: `${V1}/prices`, access: PUBLIC, handler: 'prices' },
  // The operator's, with a Worker secret of its own (src/vault/usage.js): totals only, no accounts.
  { method: 'GET', path: `${V1}/operator/usage`, access: PUBLIC, handler: 'operator-usage' },
  { method: 'GET', path: `${V1}/me`, access: ACCESS.PERSON, handler: 'me-get' },
  { method: 'PUT', path: `${V1}/me`, access: ACCESS.PERSON, handler: 'me-put' },
  { method: 'DELETE', path: `${V1}/me`, access: ACCESS.MANAGE, handler: 'me-delete' },
  { method: 'POST', path: `${V1}/me/keys`, access: ACCESS.PERSON, handler: 'me-keys' },
  { method: 'POST', path: `${V1}/me/keys/:key/disable`, access: ACCESS.PERSON, handler: 'me-key-disable' },
  { method: 'GET', path: `${V1}/push/key`, access: PUBLIC, handler: 'push-key' },
  { method: 'POST', path: `${V1}/me/push`, access: ACCESS.PERSON, handler: 'me-push-add' },
  { method: 'DELETE', path: `${V1}/me/push/:sid`, access: ACCESS.PERSON, handler: 'me-push-remove' },
  { method: 'POST', path: `${V1}/me/email`, access: ACCESS.PERSON, handler: 'me-email-add' },
  { method: 'POST', path: `${V1}/me/email/confirm`, access: ACCESS.PERSON, handler: 'me-email-confirm' },
  { method: 'DELETE', path: `${V1}/me/email`, access: ACCESS.PERSON, handler: 'me-email-remove' },
  { method: 'GET', path: `${V1}/me/billing`, access: ACCESS.PERSON, handler: 'me-billing' },
  { method: 'GET', path: `${V1}/me/billing/ledger`, access: ACCESS.PERSON, handler: 'me-billing-ledger' },
  { method: 'GET', path: `${V1}/me/export`, access: ACCESS.PERSON, handler: 'me-export' },
  { method: 'GET', path: `${V1}/me/export/secrets/:id`, access: ACCESS.PERSON, handler: 'me-export-secret' },
  { method: 'PUT', path: `${V1}/me/pins`, access: ACCESS.PERSON, handler: 'me-pins' },
  { method: 'POST', path: `${V1}/secrets`, access: ACCESS.MANAGE, handler: 'secret-create' },
  { method: 'POST', path: `${V1}/invites/accept`, access: ACCESS.PERSON, handler: 'invite-accept' },
  { method: 'GET', path: S, access: ACCESS.PERSON, handler: 'secret-get' },
  { method: 'GET', path: `${S}/gate`, access: ACCESS.MANAGE, handler: 'secret-gate' },
  { method: 'POST', path: `${S}/gate/events`, access: PUBLIC, handler: 'gate-event', max_body: GATE_BODY_LIMIT },
  { method: 'POST', path: `${S}/invites`, access: ACCESS.MANAGE, handler: 'secret-invite' },
  { method: 'GET', path: `${S}/keys`, access: ACCESS.PERSON, handler: 'secret-keys' },
  { method: 'POST', path: `${S}/versions`, access: ACCESS.MANAGE, handler: 'secret-version' },
  { method: 'POST', path: `${S}/anchors`, access: ACCESS.MANAGE, handler: 'secret-anchor' },
  { method: 'POST', path: `${S}/checkin`, access: ACCESS.PERSON, handler: 'secret-checkin' },
  { method: 'POST', path: `${S}/use`, access: ACCESS.PERSON, handler: 'secret-use-pay' },
  { method: 'POST', path: `${S}/place-seals`, access: ACCESS.PERSON, handler: 'secret-place-seals' },
  { method: 'POST', path: `${S}/consent`, access: ACCESS.PERSON, handler: 'secret-consent' },
  { method: 'PUT', path: `${S}/duress`, access: ACCESS.PERSON, handler: 'secret-duress' },
  { method: 'POST', path: `${S}/generate`, access: ACCESS.MANAGE, handler: 'secret-generate' },
  { method: 'POST', path: `${S}/generate/parts`, access: ACCESS.PERSON, handler: 'secret-generate-part' },
  { method: 'GET', path: `${S}/documents`, access: ACCESS.PERSON, handler: 'document-list' },
  { method: 'POST', path: `${S}/documents`, access: ACCESS.MANAGE, handler: 'document-add', max_body: 12 * 1024 * 1024 },
  { method: 'GET', path: `${S}/documents/:doc`, access: ACCESS.PERSON, handler: 'document-get' },
  { method: 'POST', path: `${S}/custodians/:person/remove`, access: ACCESS.MANAGE, handler: 'secret-remove' },
  { method: 'POST', path: `${S}/custodians/:person/confirm-agent`, access: ACCESS.MANAGE, handler: 'secret-confirm-agent' },
  { method: 'GET', path: `${S}/audit`, access: ACCESS.PERSON, handler: 'secret-audit' },
  { method: 'GET', path: `${S}/requests`, access: ACCESS.PERSON, handler: 'request-list' },
  { method: 'POST', path: `${S}/requests`, access: ACCESS.REQUEST, handler: 'request-open' },
  { method: 'GET', path: R, access: ACCESS.PERSON, handler: 'request-get' },
  { method: 'POST', path: `${R}/statements`, access: ACCESS.APPROVE, handler: 'request-statement' },
  { method: 'POST', path: `${R}/cancel`, access: ACCESS.REQUEST, handler: 'request-cancel' },
  { method: 'POST', path: `${R}/release`, access: ACCESS.REQUEST, handler: 'request-release' },
  { method: 'POST', path: `${R}/rekey`, access: ACCESS.REQUEST, handler: 'request-rekey' },
  { method: 'POST', path: `${R}/reshare`, access: ACCESS.MANAGE, handler: 'request-reshare' },
  { method: 'POST', path: `${R}/rotate`, access: ACCESS.MANAGE, handler: 'request-rotate' },
  { method: 'POST', path: `${R}/destroy`, access: ACCESS.MANAGE, handler: 'request-destroy' },
];
const MAX_BODY = 64 * 1024;
/**
 * The only routes a secret-scoped credential (an app's, through DBA's frame) may use: asking for a drill on a
 * granted secret and following or cancelling it (task K3). Approving, custodian steps, releasing and every
 * account route stay with the person's own devices.
 */
export const APP_HANDLERS = new Set(['request-list', 'request-open', 'request-get', 'request-cancel']);

const SERVICE = 'not-just-me';

/**
 * A JSON response with the headers every API response carries.
 * @param {unknown} body
 * @param {number} [status]
 * @returns {Response}
 */
export function json(body, status = 200) {
  return new Response(`${JSON.stringify(body)}\n`, {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'access-control-allow-origin': '*',
    },
  });
}

const HANDLERS = {
  'gate-event': gateWebhook,
  health: (env) => json({ ok: true, service: SERVICE, environment: env.ENVIRONMENT || 'unknown' }),
  version: (env) => json({ service: SERVICE, environment: env.ENVIRONMENT || 'unknown', git_sha: env.GIT_SHA || null }),
  // DBA proves that whoever registers the notjustme.us audience controls the domain by reading
  // {"account": "<DBA account id>"} here (DBA src/api/audiences.js). The id is not a secret.
  'dba-domain': (env) =>
    env.DBA_ACCOUNT ? json({ account: env.DBA_ACCOUNT }) : respondError(json, 'configuration_not_found', 'DBA_ACCOUNT is not configured'),
  // Universal links and App Links (task PL6): the native apps open notjustme.us/app/ links. Both
  // files stay 404 until the apps exist and their ids are set (docs/ops/store-review.md).
  'apple-app-links': (env) => {
    const ids = listed(env.APPLE_APP_IDS);
    if (!ids.length) return respondError(json, 'configuration_not_found', 'APPLE_APP_IDS is not configured');
    return json({ applinks: { details: [{ appIDs: ids, components: [{ '/': '/app/*', comment: 'The web app, in the native app' }] }] }, webcredentials: { apps: ids } });
  },
  'android-app-links': (env) => {
    const fingerprints = listed(env.ANDROID_CERT_SHA256);
    if (!env.ANDROID_PACKAGE || !fingerprints.length) return respondError(json, 'configuration_not_found', 'ANDROID_PACKAGE and ANDROID_CERT_SHA256 are not configured');
    return json([{ relation: ['delegate_permission/common.handle_all_urls', 'delegate_permission/common.get_login_creds'], target: { namespace: 'android_app', package_name: env.ANDROID_PACKAGE, sha256_cert_fingerprints: fingerprints } }]);
  },
};

const listed = (value) => String(value || '').split(',').map((v) => v.trim()).filter(Boolean);

/**
 * Matches a path against a pattern with `:name` segments.
 * @returns {Record<string, string> | null} the parameters, or null
 */
function match(pattern, pathname) {
  const a = pattern.split('/');
  const b = pathname.split('/');
  if (a.length !== b.length) return null;
  const params = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith(':')) {
      if (!b[i] || b[i].length > 128) return null;
      params[a[i].slice(1)] = decodeURIComponent(b[i]);
    } else if (a[i] !== b[i]) return null;
  }
  return params;
}

/**
 * The declared route for a request and its path parameters, or null.
 * @param {string} method
 * @param {string} pathname
 * @returns {{route: typeof ROUTES[number], params: Record<string, string>} | null}
 */
export function findRoute(method, pathname) {
  for (const route of ROUTES) {
    if (route.method !== method && !(method === 'HEAD' && route.method === 'GET')) continue;
    const params = match(route.path, pathname);
    if (params) return { route, params };
  }
  return null;
}

/** Reads a text body of at most `max` bytes. */
async function readTextBody(request, max) {
  if (request.method === 'GET' || request.method === 'HEAD') return undefined;
  if (Number(request.headers.get('content-length') || 0) > max) throw apiError('too_large', 'The body is too large');
  // Counted in bytes as they arrive, so a body with no content-length cannot run past the limit.
  const chunks = [];
  let size = 0;
  if (request.body) {
    for await (const chunk of request.body) {
      size += chunk.byteLength;
      if (size > max) throw apiError('too_large', 'The body is too large');
      chunks.push(chunk);
    }
  }
  if (!size) return undefined;
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/** Reads a JSON body of at most `max` bytes. */
export async function readBody(request, max = MAX_BODY) {
  const text = await readTextBody(request, max);
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw apiError('bad_json', 'The body is not JSON');
  }
}

/** Request headers a cross-origin caller may send: DBA's frame signs with these (task K1). */
export const CORS_HEADERS = ['authorization', 'dpop', 'dba-confirmation', 'dba-statement', 'content-type', 'idempotency-key', 'x-njm-pin'];

/**
 * CORS preflight for API routes, so devicebasedauth.org's frame can call the vault from its own origin.
 * Responses already allow any origin and never use cookies; authority comes only from the DBA credential
 * and DPoP proof each request carries. Unknown paths get 404.
 * @param {string} pathname
 */
export function preflight(pathname) {
  const methods = [...new Set(ROUTES.filter((r) => r.path.startsWith(V1) && match(r.path, pathname)).map((r) => r.method))];
  if (!methods.length) return respondError(json, 'not_found', 'Not found');
  return new Response(null, {
    status: 204,
    headers: {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': methods.join(', '),
      'access-control-allow-headers': CORS_HEADERS.join(', '),
      'access-control-max-age': '600',
      'cache-control': 'no-store',
      vary: 'Access-Control-Request-Headers',
    },
  });
}

/** The public gate endpoint accepts only a DBA-signed request for this exact URL and owner. */
async function gateWebhook(env, request, { params: { id }, route: { max_body: max }, overrides }) {
  const now = overrides.now?.() ?? Date.now();
  const verifier = overrides.verifier || verifierFor(env);
  const jws = await readTextBody(request, max);
  const event = await readGateEvent(jws, { verifier, url: request.url, now: Math.floor(now / SECOND_MS) });
  const deps = overrides.deps || stubs(env);
  if (!event.usable || !/^sec_[0-9a-f]{20}$/.test(id)) return json({ decision: 'deny' });
  const record = deps.secret(id);
  const matches = await record.matchesGate(event).catch((error) => {
    if (error.code === 'not_found') return false;
    throw error;
  });
  if (!matches) return json({ decision: 'deny' });
  if (event.type === 'gate.test') return json({ decision: 'allow' });
  if (!await ensureUse(env, deps, id, event.account, now)) return json({ decision: 'deny' });
  const { decision, opened } = await record.openGate(event);
  if (opened && overrides.ctx) overrides.ctx.waitUntil(notify(env, deps, id, opened, 'opened'));
  return decision ? json({ decision }) : json({ pending: true }, 202);
}

/**
 * Handles a request that no static asset matched.
 * @param {Request} request
 * @param {Record<string, any>} env
 * @param {{now?: () => number, verifier?: any, deps?: import('./vault/service.js').Deps, ctx?: {waitUntil: (p: Promise<unknown>) => void}}} [overrides]
 *   the Worker passes ctx; tests pass the rest
 * @returns {Promise<Response>}
 */
export async function handle(request, env, overrides = {}) {
  const url = new URL(request.url);
  if (request.method === 'OPTIONS') return preflight(url.pathname);
  const found = findRoute(request.method, url.pathname);
  if (!found) {
    if (ROUTES.some((r) => match(r.path, url.pathname))) return respondError(json, 'method_not_allowed', 'Method not allowed');
    return respondError(json, 'not_found', 'Not found');
  }
  const { route, params } = found;
  try {
    if (HANDLERS[route.handler]) return await HANDLERS[route.handler](env, request, { route, params, overrides });
    let auth = null;
    if (route.access !== PUBLIC) {
      auth = await authorize(request, env, route.access, overrides.verifier || verifierFor(env), { ...(route.path.includes('/:id') ? { secret: params.id } : {}), app: APP_HANDLERS.has(route.handler) });
      if (!auth.ok) return json({ error: auth.message || auth.code, code: auth.code, reasons: auth.reasons }, auth.status);
    }
    // Bounds what one person can make the vault do, whatever it costs them (P15). Cloudflare counts per
    // minute; far more than a person needs, so it never stands in the way of an approval or a veto.
    const limiter = auth && (request.method === 'GET' ? env.READS : env.CHANGES);
    if (limiter && !(await limiter.limit({ key: auth.account })).success) throw apiError('slow_down', 'That is too many calls in a minute. Wait a minute, then try again.');
    const deps = overrides.deps || stubs(env);
    const body = await readBody(request, route.max_body);
    const result = await VAULT_HANDLERS[route.handler]({ auth, body, params, query: url.searchParams, headers: request.headers, deps, env, defer: (p) => overrides.ctx?.waitUntil(p) });
    // Any change to a secret may start, move or end its dead man's switch (task W3).
    if (request.method !== 'GET' && route.path.includes('/:id')) {
      const sync = syncReminder(deps, params.id);
      if (overrides.ctx) overrides.ctx.waitUntil(sync);
      else await sync;
    }
    return json(result);
  } catch (error) {
    if (error instanceof VaultError) return json({ error: error.message, code: error.code, ...(error.details ? { details: error.details } : {}) }, error.status);
    console.error(JSON.stringify({ level: 'error', route: route.handler, message: error.message }));
    return respondError(json, 'internal', 'Internal error');
  }
}
