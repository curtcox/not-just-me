/**
 * Routes of the time witness Worker (spec/witness.md). It runs in Cloudflare account B, apart from
 * the vault (P5). The vault calls it; anyone may read its public keys.
 */
import { verifierFor } from '../../src/auth.js';
import { VaultError } from '../../src/vault/errors.js';
import { witnessKeys } from './keys.js';

const SECRET = /^sec_[0-9a-f]{20}$/;
const MAX_BODY = 256 * 1024;

const json = (body, status = 200) => new Response(`${JSON.stringify(body)}\n`, { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });

/** Routes: [method, pattern, handler]. */
export const WITNESS_ROUTES = [
  ['GET', /^\/health$/, 'health'],
  ['GET', /^\/\.well-known\/notjustme-witness\.json$/, 'keys'],
  ['POST', /^\/v1\/secrets\/([^/]+)\/versions$/, 'version'],
  ['POST', /^\/v1\/secrets\/([^/]+)\/receipts$/, 'receipt'],
  ['POST', /^\/v1\/secrets\/([^/]+)\/requests\/([^/]{1,128})\/statements$/, 'statement'],
  ['POST', /^\/v1\/secrets\/([^/]+)\/requests\/([^/]{1,128})\/release$/, 'release'],
  ['POST', /^\/v1\/secrets\/([^/]+)\/requests\/([^/]{1,128})\/contribute$/, 'contribute'],
];

/**
 * @param {Request} request
 * @param {Record<string, any>} env
 * @param {{record?: (secret: string) => any, verifier?: any}} [overrides] tests pass a record factory
 */
export async function handleWitness(request, env, overrides = {}) {
  const url = new URL(request.url);
  const found = WITNESS_ROUTES.map(([method, re, name]) => ({ method, m: url.pathname.match(re), name })).find((r) => r.m);
  if (!found) return json({ error: 'Not found', code: 'not_found' }, 404);
  if (found.method !== request.method) return json({ error: 'Method not allowed', code: 'method_not_allowed' }, 405);
  try {
    if (found.name === 'health') return json({ ok: true, service: 'not-just-me-witness', environment: env.ENVIRONMENT || 'unknown' });
    const keys = witnessKeys(env);
    if (found.name === 'keys') return json({ id: keys.id, sign_key: keys.sign_key, hpke_key: keys.hpke_key });
    const secret = found.m[1];
    if (!SECRET.test(secret)) return json({ error: 'Not found', code: 'not_found' }, 404);
    const text = await request.text();
    if (text.length > MAX_BODY) throw new VaultError(413, 'too_large', 'The body is too large');
    let body;
    try {
      body = JSON.parse(text || '{}');
    } catch {
      throw new VaultError(400, 'bad_json', 'The body is not JSON');
    }
    const record = overrides.record ? overrides.record(secret) : recordStub(env, secret);
    if (found.name === 'version') return json(await record.acceptVersion(body));
    if (found.name === 'receipt') return json(await record.receipt(body.request, body.proposal));
    if (found.name === 'statement') return json(await record.statement(found.m[2], body.evidence));
    if (found.name === 'contribute') return json(await record.contribute(found.m[2], body));
    return json(await record.release(found.m[2], body));
  } catch (error) {
    if (error instanceof VaultError) return json({ error: error.message, code: error.code, ...(error.details ? { details: error.details } : {}) }, error.status);
    console.error(JSON.stringify({ level: 'error', where: 'witness', message: error.message }));
    return json({ error: 'Internal error', code: 'internal' }, 500);
  }
}

/** The witness's settings for its record. */
export function witnessContext(env, { verifier, now = () => Date.now() } = {}) {
  return { now, keys: witnessKeys(env), verifier: verifier || verifierFor(env), audience: verifierFor(env).audience, vaultOrigin: env.VAULT_ORIGIN, origin: env.WITNESS_ORIGIN || '' };
}

function recordStub(env, secret) {
  const stub = env.WITNESS_SECRETS.get(env.WITNESS_SECRETS.idFromName(secret));
  return new Proxy({}, {
    get: (_, method) => async (...args) => {
      const result = await stub.call(secret, method, args);
      if (!result.ok) throw new VaultError(result.status, result.code, result.message, result.details);
      return result.value;
    },
  });
}
