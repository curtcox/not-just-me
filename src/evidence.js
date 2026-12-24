/**
 * Evidence that a statement was signed by a person's device, kept so that anyone holding a share can
 * check it again later, on their own (D3). The vault keeps, for each statement: the payload, the DBA
 * device credential, and the device statement (DBA's dba-statement+jwt) whose signed payload is that
 * payload. The time witness checks the same evidence before it releases its share.
 */
import { decodeJws, verifyCredential } from '../vendor/dba-verify/src/index.js';
import { checkStatement } from '../packages/core/index.js';
import { statementProblem } from './auth.js';

/**
 * @typedef {{payload: any, credential: string, statement: string}} Evidence
 */

/**
 * Checks one piece of evidence as of the time it was signed, and that its credential is not revoked
 * now. Fails closed.
 * @param {Evidence} evidence
 * @param {{verifier: any, audience: string, digest: string}} context verifier from vendor/dba-verify createVerifier
 * @returns {Promise<{ok: true, account: string, device: string, deviceKey: string} | {ok: false, reason: string}>}
 */
export async function verifyEvidence(evidence, { verifier, audience, digest }) {
  try {
    const { payload, credential, statement } = evidence || {};
    const check = checkStatement(payload, { digest, audience, now: payload?.iat });
    if (!check.ok) return { ok: false, reason: check.reason };
    decodeJws(credential);
    const { payload: cred } = await verifyCredential(credential, { jwks: await verifier.jwks(), issuer: verifier.issuer, audience, now: payload.iat });
    if (await verifier.isRevoked(cred)) return { ok: false, reason: 'credential revoked' };
    const problem = await statementProblem(statement, { credential: cred, audience, payload });
    if (problem) return { ok: false, reason: problem };
    return { ok: true, account: cred.acct, device: cred.sub, deviceKey: cred.cnf.jkt };
  } catch (error) {
    return { ok: false, reason: error.code || error.message };
  }
}
