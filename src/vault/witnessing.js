/**
 * The vault's side of the time witness protocol (spec/witness.md): the version statement that
 * the witness enforces, and checks of what the witness signs. The witness client comes from
 * src/vault/witness-client.js.
 */
import {
  checkStatement, requestDigest, digestOf, receiptPayload, versionDocument,
  witnessReleasePayload, witnessVerify,
} from '../../packages/core/index.js';
import { check } from './errors.js';

/** person id -> account for every joined custodian: what a version document names. */
export const custodianAccounts = (meta) => Object.fromEntries(Object.entries(meta.custodians).filter(([, c]) => c.account && (c.role !== 'agent' || c.confirmed)).map(([id, c]) => [id, c.account]));

/** Custodian ID to the DBA device and public-key thumbprint confirmed for an agent. */
export const agentDevices = (meta) => Object.fromEntries(Object.entries(meta.custodians).filter(([, c]) => c.role === 'agent' && c.confirmed).map(([id, c]) => [id, { device: c.device, deviceKey: c.deviceKey }]));

/**
 * The version document for a new version, and the evidence that the committing custodian's device
 * signed it (on this very call: the router checked the proof's nonce). Returns null when the
 * procedure needs no witness and no statement was sent.
 * @param {{meta: any, version: number, procedure: any, fingerprint?: string, gate?: string, statement: any, by: string, auth: {device: string, credential: string, statement: string}, audience: string, now: number}} input now in seconds
 */
export function versionEvidence({ meta, version, procedure, fingerprint, gate, statement, by, auth, audience, now }) {
  if (!statement && !procedure.time) return null;
  check(statement, 'version_not_signed', 'A procedure with a time witness needs a signed version statement (spec/witness.md §1)');
  const doc = versionDocument({ secret: meta.id, version, procedure, custodians: custodianAccounts(meta), fingerprint, gate, agents: agentDevices(meta) });
  const ok = checkStatement(statement, { digest: digestOf(doc), audience, now });
  check(ok.ok && statement.typ === 'notjustme-version/1', 'bad_statement', `The version statement does not check out: ${ok.reason || 'wrong type'}`);
  check(statement.person === by && statement.device === auth?.device, 'not_you', 'The version statement must be your own, from this device');
  return { doc, evidence: { payload: statement, credential: auth.credential, statement: auth.statement } };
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
  check(Number.isSafeInteger(receipt.opened_at) && receipt.digest === digest && witnessVerify(receiptPayload({ witness: id, digest, opened_at: receipt.opened_at }), receipt.signature, signKey), 'witness_unavailable', 'The time witness sent a receipt that does not check out');
  return stamped;
}

/** Checks the witness's signed release of its share. */
export function checkWitnessRelease(out, { id, digest, path, signKey, drill }) {
  const payload = witnessReleasePayload({ witness: id, digest, path, wrapped: out?.wrapped ?? null });
  check(witnessVerify(payload, out?.signature || '', signKey) && (drill || typeof out.wrapped === 'string'), 'witness_unavailable', 'The time witness sent a release that does not check out');
  return payload;
}

/** The statements the witness needs to judge a request: everything but share releases. */
export const evidenceForWitness = (statements) => statements.filter((s) => s.payload.typ !== 'notjustme-release/1').map(({ payload, credential, statement }) => ({ payload, credential, statement }));
