/**
 * Evidence that a statement was signed by a person's device, kept so that anyone holding a share can
 * check it again later, on their own (D3). The vault keeps, for each statement: the payload, the DBA
 * device credential, and the raw DPoP proof whose nonce is the statement's digest, for the URL the
 * statement was sent to. The time witness checks the same evidence before it releases its share.
 */
import { decodeJws, verifyCredential, verifyProof } from '../vendor/dba-verify/src/index.js';
import { checkStatement } from '../packages/core/src/statements.js';
import { statementDigest } from './auth.js';

/**
 * @typedef {{payload: any, credential: string, proof_jws: string, url: string}} Evidence
 */

/** The URL statements about a request are sent to, whose DPoP proofs sign them. */
export const statementUrl = (origin, secret, digest) => `${origin}/api/v1/secrets/${secret}/requests/${digest}/statements`;
/** The URL a version statement is sent to with its version. */
export const versionUrl = (origin, secret) => `${origin}/api/v1/secrets/${secret}/versions`;
/** Where a version statement may be sent: with the first version, a re-key after a reveal, or an applied change. */
export const isVersionUrl = (origin, secret) => (url) => url === versionUrl(origin, secret) || (typeof url === 'string' && url.startsWith(`${origin}/api/v1/secrets/${secret}/requests/`) && /^[A-Za-z0-9_-]{1,128}\/(rekey|change)$/.test(url.slice(`${origin}/api/v1/secrets/${secret}/requests/`.length)));

/**
 * Checks one piece of evidence as of the time it was signed, and that its credential is not revoked
 * now. Fails closed.
 * @param {Evidence} evidence
 * @param {{verifier: any, audience: string, digest: string, url: string | ((url: string) => boolean)}} context
 *   verifier from vendor/dba-verify createVerifier; url the expected statement URL, or a test of it
 * @returns {Promise<{ok: true, account: string, device: string} | {ok: false, reason: string}>}
 */
export async function verifyEvidence(evidence, { verifier, audience, digest, url }) {
  try {
    const { payload, credential, proof_jws } = evidence || {};
    const check = checkStatement(payload, { digest, audience, now: payload?.iat });
    if (!check.ok) return { ok: false, reason: check.reason };
    if (typeof url === 'function' ? !url(evidence.url) : evidence.url !== url) return { ok: false, reason: 'statement was sent somewhere else' };
    decodeJws(credential);
    const { payload: cred } = await verifyCredential(credential, { jwks: await verifier.jwks(), issuer: verifier.issuer, audience, now: payload.iat });
    if (await verifier.isRevoked(cred)) return { ok: false, reason: 'credential revoked' };
    if (cred.sub !== payload.device) return { ok: false, reason: 'statement names another device' };
    await verifyProof(proof_jws, { method: 'POST', url: evidence.url, credential, jkt: cred.cnf.jkt, now: payload.iat, nonce: statementDigest(payload) });
    return { ok: true, account: cred.acct, device: cred.sub };
  } catch (error) {
    return { ok: false, reason: error.code || error.message };
  }
}
