/** Procedure-only versions hold no ciphertext, threshold shares or commitments. */
import { SECOND_MS, approversOf, leaves, effectiveTree } from '../../packages/core/index.js';
import { GATE_ID, PROCEDURE_ONLY } from '../../packages/core/index.js';
import { checkProcedureFor } from './dealing.js';
import { check } from './errors.js';
import { newGateKey } from './gate-webhook.js';
import { placeAfter, needsSeals, checkSeals } from './places.js';
import { applyReceipt, checkWitnessRelease, evidenceForWitness, versionEvidence } from './witnessing.js';

export { newGateKey };

export function gateSetup(record, meta, account) {
  check(meta.type === PROCEDURE_ONLY && meta.owner === account, 'not_found', 'No such procedure-only secret');
  return record.store.gateKey().then((key) => ({ public_jwk: key.public, gate: meta.gate ?? null }));
}

/** The first locked version fixes the gate ID. Later changes use the normal change classifier. */
export async function commitGateFirst(record, meta, account, input, auth) {
  check(typeof input.gate === 'string' && GATE_ID.test(input.gate), 'bad_request', 'Name the registered DBA gate');
  check(!Object.keys(input).some((key) => !['gate', 'procedure', 'statement', 'place_seals'].includes(key)), 'bad_version', 'A procedure-only secret takes no value or shares');
  const { procedure } = input;
  checkProcedureFor(meta, procedure);
  const seals = needsSeals(meta, procedure) ? checkSeals(input.place_seals) : undefined;
  meta.gate = input.gate;
  await commitGateVersion(record, meta, account, procedure, input.statement, auth, seals, 'first');
  return record.view(account);
}

/** Commits only the procedure, keeping the gate binding fixed and signing both for the witness. */
async function commitGateVersion(record, meta, account, procedure, statement, auth, seals, reason) {
  const version = meta.version + 1;
  const by = record.personOf(meta, account);
  check(statement, 'version_not_signed', 'Sign the procedure and gate ID on this device');
  const signed = versionEvidence({ meta, version, procedure, gate: meta.gate, statement, by, auth, audience: record.context.audience, now: Math.floor(record.context.now() / SECOND_MS) });
  if (procedure.time) await record.context.witness.acceptVersion(procedure.time.witness, meta.id, signed);
  placeAfter(meta, procedure, seals);
  await record.store.saveVersion(version, { version, procedure, gate: meta.gate, shares: [], statement: signed.evidence, created_at: new Date(record.context.now()).toISOString(), created_by: by, reason });
  meta.version = version;
  meta.status = 'active';
  await record.log(meta, 'version.committed', { version, by, reason, gate: meta.gate, people: approversOf(procedure) });
  await record.store.saveMeta(meta);
}

/** A time witness stamps the gate digest and independently checks approval before release. */
export async function gateReceipt(record, request, witness) {
  if (!witness) return { request, receipt: null };
  const { opened_at: _ignored, ...partial } = request;
  const receipt = await record.context.witness.receipt(witness, request.secret, partial);
  return { request: applyReceipt(request, receipt, witness, (await record.context.witness.keys(witness)).sign_key), receipt };
}

export async function witnessGateDecision(record, meta, version, r) {
  const witness = version.procedure.time?.witness;
  if (!witness) return null;
  const leaf = leaves(effectiveTree(version.procedure)).find((item) => item.holder === `time:${witness}`);
  const out = await record.context.witness.release(witness, meta.id, r.digest, { statements: evidenceForWitness(r.statements) });
  check(out?.wrapped === null, 'witness_unavailable', 'A procedure-only witness must release no share');
  checkWitnessRelease(out, { id: witness, digest: r.digest, path: leaf.path, signKey: (await record.context.witness.keys(witness)).sign_key, drill: true });
  return out;
}

/** Applies an already approved classified change without ever dealing or re-sharing a value. */
export async function applyGateChange(record, meta, account, version, r, body, auth) {
  check(!Object.keys(body).some((key) => key !== 'statement'), 'bad_version', 'A procedure-only change takes no value or shares');
  if (version.procedure.time) await witnessGateDecision(record, meta, version, r);
  await commitGateVersion(record, meta, account, r.proposal.procedure, body.statement, auth, r.proposal.place_seals, `change ${r.digest}`);
  r.released_at = new Date(record.context.now()).toISOString();
  await record.store.saveRequest(r.digest, r);
  return record.view(account);
}
