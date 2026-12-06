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
/**
 * The resources this credential's grants in our namespace are limited to, or null when some grant
 * covers every resource (no `resources`, or `*`). A limited credential is an app's (STATUS K3): DBA
 * lets the owner narrow `notjustme:request` to chosen secrets, `secret:<id>`.
 * @param {any} payload
 * @param {string} namespace
 * @returns {string[] | null}
 */
export function scopedResources(payload, namespace) {
  const ours = (Array.isArray(payload?.grants) ? payload.grants : []).filter((g) => Array.isArray(g?.actions) && g.actions.some((a) => String(a).startsWith(`${namespace}:`)));
  if (ours.some((g) => !Array.isArray(g.resources) || g.resources.includes('*'))) return null;
  return ours.flatMap((g) => g.resources);
}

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
 * @param {{secret?: string, app?: boolean}} [scope] the route's secret id, when it names one; `app` when a
 *   secret-scoped (app) credential may use the route at all
 * @returns {Promise<{ok: true, account: string, device: string, proof: any, credential: string, proof_jws: string, url: string} | {ok: false, status: number, code: string, message?: string}>}
 */
export async function authorize(request, env, access, verifier, { secret, app = false } = {}) {
  const auth = await verifier.authenticateRequest(request);
  if (!auth.ok) return { ok: false, status: auth.status, code: auth.code, message: auth.message };
  if (auth.kind !== 'device') return { ok: false, status: 401, code: 'device_credential_required' };
  const { namespace } = dbaSettings(env), resource = secret === undefined ? undefined : `secret:${secret}`;
  // K3: a credential limited to some secrets reaches only those secrets' routes, never account-wide ones.
  const scoped = scopedResources(auth.payload, namespace);
  if (scoped) {
    if (!resource || !app) return { ok: false, status: 403, code: 'resource_not_granted', message: 'This device may only ask to use the secrets it was granted' };
    if (!scoped.some((pattern) => pattern === resource || (pattern.endsWith('*') && resource.startsWith(pattern.slice(0, -1))))) {
      return { ok: false, status: 403, code: 'resource_not_granted', message: 'This device may not use this secret' };
    }
  }
  if (access !== ACCESS.PERSON) {
    const action = `${namespace}:${access}`;
    const decision = verifier.decide(auth.payload, { action, ...(resource ? { resource } : {}) }, { request, proof: auth.proof, confirmation: auth.confirmation });
    if (!decision.allow) return { ok: false, status: decision.status || 403, code: decision.code || 'forbidden', message: `This device may not ${access}`, reasons: decision.reasons };
  }
  return { ok: true, scoped: Boolean(scoped), account: auth.payload.acct, device: auth.payload.sub, proof: auth.proof, credential: auth.credential, proof_jws: request.headers.get('DPoP'), url: `${new URL(request.url).origin}${new URL(request.url).pathname}` };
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
