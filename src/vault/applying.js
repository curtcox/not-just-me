/**
 * The ways a secret gets its next version after a request (methods of SecretRecord): a re-key after
 * a reveal, a change re-shared without anyone seeing the value, and a rotation.
 */
import { HOUR_MS, SECOND_MS, YEAR_MS, digestOf, effectiveTree, leaves } from '../../packages/core/index.js';
import { applyGateChange } from './gate-procedure.js';
import { trackHandoff } from './handoff.js';
import { check } from './errors.js';
import { checkContributions, reshareVersion } from './changes.js';
import { evidenceForWitness, versionEvidence } from './witnessing.js';
import { groupOf, people } from './util.js';
import { checkFinalLoss, receivingKeys } from './bindings.js';
import { placeAfter } from './places.js';
import { holderOf } from './visibility.js';

const REKEY_WINDOW_MS = HOUR_MS;
/** How long records are kept after a secret is destroyed (P8). */
export const RETENTION_MS = 2 * YEAR_MS;

/**
 * After a reveal, the requester re-keys at once (master plan §3.2 step 4): a new data key under
 * the same procedure, as the next version, so shares released for the request become worthless.
 */
export async function rekey(record, account, digest, dealing, peopleKeys, auth) {
  const meta = await record.meta();
  const me = record.personOf(meta, account);
  const r = await record.loadRequest(digest);
  check(r.request.requester === me && r.released_at && r.request.kind === 'reveal', 'not_allowed', 'Only the requester re-keys, after a reveal');
  check(record.context.now() - Date.parse(r.released_at) <= REKEY_WINDOW_MS, 'too_late', 'Re-keying must follow the reveal within an hour');
  check(r.request.procedure_version === meta.version, 'stale', 'The secret has changed since this request');
  const current = await record.version(meta.version);
  check(JSON.stringify(dealing.procedure) === JSON.stringify(current.procedure), 'procedure_changed', 'Re-keying keeps the procedure');
  return record.commit(meta, meta.version + 1, dealing, peopleKeys, account, `rekey after ${digest}`, auth);
}

/**
 * Applies a ready change by re-sharing (spec/sharing.md §6): the next version shares the same data
 * key over the proposed procedure, from the contributions of holders who count, and the shares of
 * earlier versions are retired. Nobody sees the value. A time witness in the procedure in force
 * judges the change itself and contributes its share; an anchor contributes as it would release.
 * A time witness in the proposal must accept the next version first, signed by the proposer.
 * @param {import('./secret.js').SecretRecord} record
 * @param {string} account
 * @param {string} digest
 * @param {Record<string, any[]>} peopleKeys
 * @param {{statement?: any}} [body] the proposer's version statement, when the proposal names a witness
 * @param {{device: string, credential: string, statement: string}} [auth]
 */
export async function reshare(record, account, digest, peopleKeys, body = {}, auth = undefined) {
  const meta = await record.meta();
  const me = record.personOf(meta, account);
  const r = await record.loadRequest(digest);
  check(r.request.kind === 'change' && r.request.requester === me, 'not_allowed', 'Only the proposer applies a change');
  const { state, failures, approved, version } = await record.stateOf(meta, r);
  check(state === 'ready', 'not_ready', `The request is ${state}`, { failures });
  check(r.request.procedure_version === meta.version, 'stale', 'The secret has changed since this proposal');
  return version.gate ? applyGateChange(record, meta, account, version, r, body, auth)
    : applySharedChange(record, { meta, r, approved, version, account, me, digest, peopleKeys, body, auth });
}

async function applySharedChange(record, { meta, r, approved, version, account, me, digest, peopleKeys, body, auth }) {
  const { procedure } = r.proposal;
  const anchor = version.procedure.place?.anchor;
  const counts = [...approved, me].map((p) => holderOf(meta, p)).concat(anchor ? [`place:${anchor}`] : []);
  const contributions = (await record.store.contributions(digest)).filter((c) => counts.includes(c.holder)).map((c) => c.contribution);
  const receiving = receivingKeys(peopleKeys, version, record.context.now(), meta.key_announced, meta.custodians);
  checkFinalLoss(meta, procedure, receiving);
  const witness = procedure.time?.witness;
  const keys = { vault: record.context.vault, people: receiving, witnesses: witness ? { [witness]: await record.context.witness.keys(witness) } : {}, anchors: await record.anchorKeys(meta.owner) };
  if (version.procedure.time) contributions.push(await record.witnessContribution(meta, version, r, digest, keys));
  const next = meta.version + 1;
  const signed = witness ? versionEvidence({ meta, version: next, procedure, fingerprint: version.fingerprint, statement: body.statement, by: me, auth, audience: record.context.audience, now: Math.floor(record.context.now() / SECOND_MS) }) : null;
  const { quorum, ...dealt } = reshareVersion({ secret: meta.id, version, next, procedure, contributions, vault: record.context.vault, keys, group: groupOf(meta) });
  // The witness must hold the version before it exists here, or its share could never be used.
  if (witness) await record.context.witness.acceptVersion(witness, meta.id, signed);
  const reason = `change ${digest} (re-shared)`;
  placeAfter(meta, procedure, r.proposal.place_seals);
  trackHandoff(meta, r);
  await record.store.saveVersion(next, { version: next, ...dealt, statement: signed?.evidence || null, created_at: new Date(record.context.now()).toISOString(), created_by: me, reason });
  // Retire every earlier version's shares, so a removed holder's old share opens nothing.
  await record.store.retireShares(meta.version);
  r.released_at = new Date(record.context.now()).toISOString();
  r.reshared = quorum;
  await record.store.saveRequest(digest, r);
  meta.version = next;
  await record.log(meta, 'version.committed', { version: next, by: me, reason, people: people(procedure), quorum });
  await record.store.saveMeta(meta);
  return record.view(account);
}

/**
 * The time witness's contribution to a re-shared change: it judges the change by its own clock and
 * its own check of the statements (spec/witness.md §4), and deals its share over the proposal to
 * the keys named here. Checked against the old commitments like anyone's.
 */
export async function witnessContribution(record, meta, version, r, digest, keys) {
  const id = version.procedure.time.witness;
  const leaf = leaves(effectiveTree(version.procedure)).find((l) => l.holder === `time:${id}`);
  const share = version.shares.find((s) => s.holder === leaf.holder);
  const named = { ...keys, vault: { key_id: keys.vault.key_id, public_key: keys.vault.public_key } };
  const out = await record.context.witness.contribute(id, meta.id, digest, { statements: evidenceForWitness(r.statements), share: { wrapped: share.wrapped, parts: share.parts }, keys: named });
  const [c] = checkContributions({ r, version, holder: leaf.holder, payload: { contributions: [out] }, group: groupOf(meta) });
  return c;
}

/**
 * Rotates the value (R1.6): once a rotate request is approved as a use would be, its requester
 * deals a new value under the same procedure, with a new fingerprint.
 */
export async function rotate(record, account, digest, dealing, peopleKeys, auth) {
  const meta = await record.meta();
  const me = record.personOf(meta, account);
  const r = await record.loadRequest(digest);
  check(r.request.kind === 'rotate' && r.request.requester === me, 'not_allowed', 'Only the requester rotates, with a rotate request');
  const { state, failures } = await record.stateOf(meta, r);
  check(state === 'ready', 'not_ready', `The request is ${state}`, { failures });
  check(r.request.procedure_version === meta.version, 'stale', 'The secret has changed since this request');
  const current = await record.version(meta.version);
  check(digestOf(dealing.procedure || {}) === digestOf(current.procedure), 'procedure_changed', 'Rotating keeps the procedure');
  const view = await record.commit(meta, meta.version + 1, dealing, peopleKeys, account, `rotate ${digest}`, auth, { rotation: true });
  r.released_at = new Date(record.context.now()).toISOString();
  await record.store.saveRequest(digest, r);
  return view;
}

/**
 * Destroys the secret (R1.7): once a destroy request has waited, announced, without a veto, every
 * version's ciphertext, shares and commitments are deleted, and nothing can use it again. The
 * audit chain records it; the records are deleted after the retention period (P8).
 */
export async function destroy(record, account, digest) {
  const meta = await record.meta();
  const me = record.personOf(meta, account);
  const r = await record.loadRequest(digest);
  check(r.request.kind === 'destroy' && r.request.requester === me, 'not_allowed', 'Only the requester destroys, with a destroy request');
  const { state, failures } = await record.stateOf(meta, r);
  check(state === 'ready', 'not_ready', `The request is ${state}`, { failures });
  const now = record.context.now();
  // Documents' contents are deleted by the caller (src/vault/service.js).
  const versions = await record.store.destroyContents(new Date(now).toISOString());
  r.released_at = new Date(now).toISOString();
  await record.store.saveRequest(digest, r);
  meta.status = 'destroyed';
  meta.destroyed_at = new Date(now).toISOString();
  meta.delete_after = new Date(now + RETENTION_MS).toISOString();
  await record.log(meta, 'secret.destroyed', { by: me, digest, versions, delete_after: meta.delete_after });
  await record.store.saveMeta(meta);
  return record.view(account);
}

/**
 * Deletes a destroyed secret's records once the retention period has passed (P8): requests,
 * versions, contributions and custodians go; the audit chain keeps only each entry's digests.
 * @param {import('./secret.js').SecretRecord} record
 * @param {any} meta
 */
export async function purge(record, meta) {
  await record.store.purge(meta, record.context.now);
}
