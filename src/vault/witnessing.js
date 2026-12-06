/**
 * The vault's side of the time witness protocol (spec/witness.md): the version statement that
 * the witness enforces, and checks of what the witness signs. The witness client comes from
 * src/vault/witness-client.js.
 */
import { checkStatement, requestDigest } from '../../packages/core/src/statements.js';
import { digestOf, receiptPayload, versionDocument, witnessReleasePayload, witnessVerify } from '../../packages/core/src/witness-protocol.js';
import { check } from './errors.js';

/** person id -> account for every joined custodian: what a version document names. */
export const custodianAccounts = (meta) => Object.fromEntries(Object.entries(meta.custodians).filter(([, c]) => c.account).map(([id, c]) => [id, c.account]));

/**
 * The version document for a new version, and the evidence that the committing custodian's device
 * signed it (on this very call: the router checked the proof's nonce). Returns null when the
 * procedure needs no witness and no statement was sent.
 * @param {{meta: any, version: number, procedure: any, fingerprint?: string, statement: any, by: string, auth: {device: string, credential: string, proof_jws: string, url: string}, audience: string, now: number}} input now in seconds
 */
export function versionEvidence({ meta, version, procedure, fingerprint, statement, by, auth, audience, now }) {
  if (!statement && !procedure.time) return null;
  check(statement, 400, 'version_not_signed', 'A procedure with a time witness needs a signed version statement (spec/witness.md §1)');
  const doc = versionDocument({ secret: meta.id, version, procedure, custodians: custodianAccounts(meta), fingerprint });
  const ok = checkStatement(statement, { digest: digestOf(doc), audience, now });
  check(ok.ok && statement.typ === 'notjustme-version/1', 400, 'bad_statement', `The version statement does not check out: ${ok.reason || 'wrong type'}`);
  check(statement.person === by && statement.device === auth?.device, 403, 'not_you', 'The version statement must be your own, from this device');
  return { doc, evidence: { payload: statement, credential: auth.credential, proof_jws: auth.proof_jws, url: auth.url } };
}

/**
 * Checks a witness receipt for a request and returns the request with the witness's opened_at.
 * @param {any} request
 * @param {{opened_at: number, digest: string, signature: string}} receipt
 * @param {string} id the witness id
 * @param {string} signKey hex
 */
export function applyReceipt(request, receipt, id, signKey) {
  const stamped = { ...request, opened_at: receipt.opened_at };
  const digest = requestDigest(stamped);
  check(Number.isSafeInteger(receipt.opened_at) && receipt.digest === digest && witnessVerify(receiptPayload({ witness: id, digest, opened_at: receipt.opened_at }), receipt.signature, signKey), 503, 'witness_unavailable', 'The time witness sent a receipt that does not check out');
  return stamped;
}

/** Checks the witness's signed release of its share. */
export function checkWitnessRelease(out, { id, digest, path, signKey, drill }) {
  const payload = witnessReleasePayload({ witness: id, digest, path, wrapped: out?.wrapped ?? null });
  check(witnessVerify(payload, out?.signature || '', signKey) && (drill || typeof out.wrapped === 'string'), 503, 'witness_unavailable', 'The time witness sent a release that does not check out');
  return payload;
}

/** The statements the witness needs to judge a request: everything but share releases. */
export const evidenceForWitness = (statements) => statements.filter((s) => s.payload.typ !== 'notjustme-release/1').map(({ payload, credential, proof_jws, url }) => ({ payload, credential, proof_jws, url }));
