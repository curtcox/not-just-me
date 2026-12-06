/**
 * Who is calling: devicebasedauth.org device credentials with DPoP proofs, verified offline with
 * the vendored DBA library (vendor/dba-verify). The vault never trusts a DBA "allow" for an approval
 * (D3): an approval is a statement whose digest is the DPoP proof's nonce, so the device key signs
 * the statement itself (spec/statements.md §2, the fallback until DBA ships G6).
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { createVerifier } from '../vendor/dba-verify/src/index.js';
import { statementBytes } from '../packages/core/src/statements.js';

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');

/** Route access levels besides `public`: any signed-in device, or one of the audience's actions. */
export const ACCESS = { PERSON: 'person', REQUEST: 'request', APPROVE: 'approve', MANAGE: 'manage' };

const DEFAULTS = {
  production: { audience: 'notjustme.us', namespace: 'notjustme' },
  staging: { audience: 'staging.notjustme.us', namespace: 'notjustme-staging' },
  local: { audience: 'localhost', namespace: 'notjustme-local' },
};

/**
 * The DBA settings for an environment. DBA_ISSUER, DBA_AUDIENCE and DBA_NAMESPACE override them.
 * @param {Record<string, any>} env
 */
export function dbaSettings(env) {
  const base = DEFAULTS[env.ENVIRONMENT] || DEFAULTS.production;
  return {
    issuer: env.DBA_ISSUER || 'https://devicebasedauth.org',
    audience: env.DBA_AUDIENCE || base.audience,
    namespace: env.DBA_NAMESPACE || base.namespace,
  };
}

const verifiers = new Map();

/**
 * One verifier per isolate and settings: it caches the issuer's keys and status lists, and keeps the
 * DPoP replay cache. Tests pass `fetch` and `now`.
 * @param {Record<string, any>} env
 * @param {{fetch?: typeof fetch, now?: () => number}} [options]
 */
export function verifierFor(env, options = {}) {
  const settings = dbaSettings(env);
  if (options.fetch || options.now) return createVerifier({ ...settings, ...options });
  const key = `${settings.issuer} ${settings.audience}`;
  if (!verifiers.has(key)) verifiers.set(key, createVerifier(settings));
  return verifiers.get(key);
}

/**
 * Authenticates a request and checks its access level.
 * @param {Request} request
 * @param {Record<string, any>} env
 * @param {string} access one of ACCESS
 * @param {ReturnType<typeof createVerifier>} verifier
 * @returns {Promise<{ok: true, account: string, device: string, proof: any, credential: string, proof_jws: string, url: string} | {ok: false, status: number, code: string, message?: string}>}
 */
export async function authorize(request, env, access, verifier) {
  const auth = await verifier.authenticateRequest(request);
  if (!auth.ok) return { ok: false, status: auth.status, code: auth.code, message: auth.message };
  if (auth.kind !== 'device') return { ok: false, status: 401, code: 'device_credential_required' };
  if (access !== ACCESS.PERSON) {
    const action = `${dbaSettings(env).namespace}:${access}`;
    const decision = verifier.decide(auth.payload, { action }, { request, proof: auth.proof, confirmation: auth.confirmation });
    if (!decision.allow) return { ok: false, status: decision.status || 403, code: decision.code || 'forbidden', message: `This device may not ${access}`, reasons: decision.reasons };
  }
  return { ok: true, account: auth.payload.acct, device: auth.payload.sub, proof: auth.proof, credential: auth.credential, proof_jws: request.headers.get('DPoP'), url: `${new URL(request.url).origin}${new URL(request.url).pathname}` };
}

/**
 * The digest a device puts in its DPoP proof's nonce to sign a statement.
 * @param {any} payload
 */
export const statementDigest = (payload) => b64url(sha256(statementBytes(payload)));

/**
 * Whether an authorized request signs this statement: its proof's nonce is the statement's digest,
 * and the statement names the signing device.
 * @param {{device: string, proof: any}} auth
 * @param {any} payload
 */
export function signsStatement(auth, payload) {
  return payload?.device === auth.device && auth.proof?.nonce === statementDigest(payload);
}
