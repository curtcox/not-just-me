/**
 * Who is calling: devicebasedauth.org device credentials with DPoP proofs, verified offline with
 * the vendored DBA library (vendor/dba-verify). The vault never trusts a DBA "allow" for an approval
 * (D3): an approval is a DBA device statement (dba-statement+jwt, sent as the DBA-Statement header)
 * that the device key signs over the statement itself (spec/statements.md §2).
 */
import { createVerifier, decodeJws, verifyStatement } from '../vendor/dba-verify/src/index.js';
import { statementBytes } from '../packages/core/index.js';
import { errorCode } from './vault/error-codes.js';

/** Route access levels besides `public`: any signed-in device, or one of the audience's actions. */
/**
 * The resources this credential's grants in our namespace are limited to, or null when some grant
 * covers every resource (no `resources`, or `*`). A limited credential is an app's (task K3): DBA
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

/** The DBA frame signs an exact HTTPS or loopback HTTP origin as `requested_by`. */
function requestingOrigin(value) {
  if (typeof value !== 'string' || value.length > 300 || !URL.canParse(value)) return null;
  const url = new URL(value);
  const web = url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
  return web && url.origin === value ? value : null;
}

/**
 * Authenticates a request and checks its access level.
 * @param {Request} request
 * @param {Record<string, any>} env
 * @param {string} access one of ACCESS
 * @param {ReturnType<typeof createVerifier>} verifier
 * @param {{secret?: string, app?: boolean}} [scope] the route's secret id, when it names one; `app` when a
 *   secret-scoped (app) credential may use the route at all
 * @returns {Promise<{ok: true, account: string, device: string, requestedBy: string | null, proof: any, credential: string, statement: string | null} | {ok: false, status: number, code: string, message?: string}>}
 */
export async function authorize(request, env, access, verifier, { secret, app = false } = {}) {
  const auth = await verifier.authenticateRequest(request);
  if (!auth.ok) return { ok: false, status: auth.status, code: auth.code, message: auth.message };
  if (auth.kind !== 'device') return { ok: false, ...errorCode('device_credential_required') };
  const { namespace } = dbaSettings(env), resource = secret === undefined ? undefined : `secret:${secret}`;
  // K3: a credential limited to some secrets reaches only those secrets' routes, never account-wide ones.
  const scoped = scopedResources(auth.payload, namespace);
  if (scoped) {
    if (!resource || !app) return { ok: false, ...errorCode('resource_not_granted'), message: 'This device may only ask to use the secrets it was granted' };
    if (!scoped.some((pattern) => pattern === resource || (pattern.endsWith('*') && resource.startsWith(pattern.slice(0, -1))))) {
      return { ok: false, ...errorCode('resource_not_granted'), message: 'This device may not use this secret' };
    }
  }
  if (access !== ACCESS.PERSON) {
    const action = `${namespace}:${access}`;
    const decision = verifier.decide(auth.payload, { action, ...(resource ? { resource } : {}) }, { request, proof: auth.proof, confirmation: auth.confirmation });
    if (!decision.allow) {
      const fallback = errorCode('forbidden');
      return { ok: false, status: decision.status || fallback.status, code: decision.code || fallback.code, message: `This device may not ${access}`, reasons: decision.reasons };
    }
  }
  return { ok: true, scoped: Boolean(scoped), account: auth.payload.acct, device: auth.payload.sub, deviceKey: auth.payload.cnf?.jkt, requestedBy: requestingOrigin(auth.payload.requested_by), proof: auth.proof, credential: auth.credential, statement: request.headers.get(STATEMENT_HEADER) };
}

/** The header a device statement travels in, beside the call's own credential and DPoP proof. */
export const STATEMENT_HEADER = 'DBA-Statement';

/**
 * Whether two statement payloads are the same statement (canonical JSON, spec/statements.md §1).
 * @param {any} a
 * @param {any} b
 */
export function sameStatement(a, b) {
  try {
    const x = statementBytes(a), y = statementBytes(b);
    return x.length === y.length && x.every((v, i) => v === y[i]);
  } catch {
    return false;
  }
}

/**
 * Checks a device statement (DBA's dba-statement+jwt) against a credential: the credential's device
 * key signed exactly `payload`, for `audience`, and `payload.device` is that device. Freshness is
 * the caller's (checkStatement), so the statement is judged as of its own iat. Returns a reason when
 * it does not check out, else null.
 * @param {string} jws
 * @param {{credential: any, audience: string, payload: any}} input credential: the verified credential's payload
 * @returns {Promise<string | null>}
 */
export async function statementProblem(jws, { credential, audience, payload }) {
  if (typeof jws !== 'string') return 'statement_missing';
  try {
    const signed = await verifyStatement(jws, { credential, audience, now: Number.isSafeInteger(payload?.iat) ? payload.iat : 0 });
    if (!sameStatement(signed.payload, payload)) return 'statement_mismatch';
    if (payload.device !== credential.sub) return 'statement names another device';
    return null;
  } catch (error) {
    return error.code || error.message;
  }
}

/**
 * Whether an authorized call carries a device statement signing this payload.
 * @param {{credential: string}} auth from authorize
 * @param {any} payload
 * @param {string | null | undefined} jws the DBA-Statement header
 * @param {string} audience
 */
export async function signsStatement(auth, payload, jws, audience) {
  return !await statementProblem(jws, { credential: decodeJws(auth.credential).payload, audience, payload });
}
