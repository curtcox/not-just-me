/**
 * Routes for the notjustme.us Worker (src/index.js). In phase 0 it serves the holding page (static assets from frontend/,
 * which Cloudflare serves before the Worker runs) and a few JSON routes that deploys, live checks
 * and DBA's domain verification read. Every route is declared in ROUTES with its access, as in
 * devicebasedauth.org; a test fails for a route without one.
 */

export const PUBLIC = 'public';

/** @type {{method: string, path: string, access: string, handler: string}[]} */
export const ROUTES = [
  { method: 'GET', path: '/health', access: PUBLIC, handler: 'health' },
  { method: 'GET', path: '/version', access: PUBLIC, handler: 'version' },
  { method: 'GET', path: '/.well-known/devicebasedauth.json', access: PUBLIC, handler: 'dba-domain' },
];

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
  health: (env) => json({ ok: true, service: SERVICE, environment: env.ENVIRONMENT || 'unknown' }),
  version: (env) => json({ service: SERVICE, environment: env.ENVIRONMENT || 'unknown', git_sha: env.GIT_SHA || null }),
  // DBA proves that whoever registers the notjustme.us audience controls the domain by reading
  // {"account": "<DBA account id>"} here (DBA src/api/audiences.js). The id is not a secret.
  'dba-domain': (env) =>
    env.DBA_ACCOUNT ? json({ account: env.DBA_ACCOUNT }) : json({ error: 'DBA_ACCOUNT is not configured', code: 'not_configured' }, 404),
};

/**
 * The declared route for a request, or null.
 * @param {string} method
 * @param {string} pathname
 */
export function findRoute(method, pathname) {
  return ROUTES.find((route) => route.path === pathname && (route.method === method || (method === 'HEAD' && route.method === 'GET'))) || null;
}

/**
 * Handles a request that no static asset matched.
 * @param {Request} request
 * @param {Record<string, any>} env
 * @returns {Promise<Response>}
 */
export async function handle(request, env) {
  const url = new URL(request.url);
  const route = findRoute(request.method, url.pathname);
  if (route) return HANDLERS[route.handler](env, request);
  if (ROUTES.some((r) => r.path === url.pathname)) return json({ error: 'Method not allowed', code: 'method_not_allowed' }, 405);
  return json({ error: 'Not found', code: 'not_found' }, 404);
}
