/**
 * Keys used in place (task U1–U4, spec/inplace.md): decryption keys and signing keys that are never
 * revealed, their distributed generation, the vault's part as signing coordinator, and documents
 * encrypted to a decryption key. Methods of SecretRecord.
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import {
  openShare, wrapShare, effectiveTree, checkGenerated, combineGenerated, generatePart,
  aggregate, fixSession, listFromJson, presentCommit, sessionPackage, sessionSecret, signShare,
  verifySigShare, GROUPS, commitmentsFromJson, verifyDealing, verifyShare, FINAL,
} from '../../packages/core/index.js';
import { checkProcedureFor, expectedShares } from './dealing.js';
import { check } from './errors.js';
import { actorOf, holderOf } from './visibility.js';
import { receivingKeys } from './bindings.js';
import { groupOf, people } from './util.js';
import { keyFor } from './vault-key.js';
import { PROCEDURE_ONLY } from '../../packages/core/index.js';
import { checkSeals, needsSeals, placeAfter } from './places.js';

/** The requests each type of secret allows. A key used in place is never revealed or rotated. */
export const KINDS_BY_TYPE = {
  value: ['reveal', 'drill', 'change', 'rotate', 'destroy'],
  'decryption-key': ['decrypt', 'drill', 'change', 'destroy'],
  'signing-key': ['sign', 'drill', 'change', 'destroy'],
  [PROCEDURE_ONLY]: ['change', 'destroy'],
};

/** Whether a secret is a key used in place. */
export const inPlace = (meta) => ['decryption-key', 'signing-key'].includes(meta.type);
/** Whether a procedure needs the time witness or an anchor, which do not take part in keys yet. */
export const keptByWitness = (procedure) => !!(procedure.time || procedure.place?.strength === 'witnessed');

const HEX = /^[0-9a-f]+$/;
const SCALAR = /^[0-9a-f]{64}$/;
/** A document's record as custodians see it: who pays for it stays inside the vault. */
const shown = ({ payer: _, ...doc }) => doc;
export const DOC_ID = /^doc_[0-9a-f]{16}$/;
/** The largest document (its ciphertext). */
export const MAX_DOCUMENT_BYTES = 8 * 1024 * 1024;

/** What custodians see of a key's generation while it runs. */
export function generationView(meta) {
  const g = meta.generating;
  if (!g) return null;
  return { procedure: g.procedure, keys: g.keys, waiting_for: g.people.filter((p) => !g.contributed.includes(p)), contributed: g.contributed };
}

/**
 * What a custodian sees of a signing request: the session once fixed, who has signed, the signature,
 * and their own sealed nonces (only they can open them).
 * @param {any} r
 * @param {string | null} holder
 */
export function signingView(r, holder) {
  if (r.request.kind !== 'sign') return null;
  const committed = Object.entries(r.sign_commits || {});
  return {
    committed: committed.map(([path, c]) => ({ path, holder: c.holder })),
    session: r.signing ? { id: r.signing.id, members: r.signing.members, list: r.signing.list, signed: Object.keys(r.signing.shares) } : null,
    signature: r.signature || null,
    mine: Object.fromEntries(committed.filter(([, c]) => c.holder === holder && c.sealed).map(([path, c]) => [path, { sealed: c.sealed, key_id: c.key_id }])),
  };
}

/**
 * Starts generating a key that no device ever holds (spec/inplace.md §4): every person the
 * procedure names deals a random part over it; the key is the sum.
 * @param {import('./secret.js').SecretRecord} record
 * @param {string} account the owner
 * @param {any} procedure
 * @param {Record<string, any[]>} peopleKeys
 * @param {any} [placeSeals] a weak place sealed to the custodians (R5.4)
 */
export async function startGeneration(record, account, procedure, peopleKeys, placeSeals) {
  const meta = await record.meta();
  check(meta.owner === account, 'owner_only', 'Only the owner starts generating the key');
  check(meta.status === 'draft' && !meta.generating, 'not_draft', 'The key is generated once, before the first version');
  check(inPlace(meta), 'not_a_key', 'Only a key used in place is generated; a value is dealt');
  checkProcedureFor(meta, procedure);
  check(!keptByWitness(procedure), 'witness_unsupported', 'A key used in place cannot be kept by a time witness or an anchor yet');
  const receiving = receivingKeys(peopleKeys, null, record.context.now(), meta.key_announced, meta.custodians);
  const keys = { vault: { key_id: record.context.vault.key_id, public_key: record.context.vault.public_key }, people: receiving, witnesses: {}, anchors: {} };
  meta.generating = { procedure, keys, people: people(procedure), contributed: [], started_at: new Date(record.context.now()).toISOString(), ...(needsSeals(meta, procedure) ? { place_seals: checkSeals(placeSeals) } : {}) };
  await record.log(meta, 'key.generation_started', { people: meta.generating.people });
  await record.store.saveMeta(meta);
  return record.view(account);
}

/**
 * One person's part of the key. The last part makes the first version.
 * @param {import('./secret.js').SecretRecord} record
 * @param {string} account
 * @param {{from: string, commitments: any, shares: any[]}} part
 */
export async function addPart(record, account, part, auth) {
  const meta = await record.meta();
  const me = actorOf(record, meta, account, auth);
  const g = meta.generating;
  check(g, 'not_generating', 'The key is not being generated');
  check(g.people.includes(me) && !g.contributed.includes(me), 'not_needed', 'Your part is not needed');
  const group = groupOf(meta);
  check(part?.from === `gen:${me}` && checkGenerated({ procedure: g.procedure, part, group }), 'bad_part', 'The part must be one consistent dealing over the procedure, from you');
  check(Array.isArray(part.shares) && part.shares.every((s) => typeof s.wrapped === 'string' && /^[0-9a-f]{1,511}$/.test(s.wrapped)), 'bad_part', 'shares must hold wrapped parts in hex');
  const expected = expectedShares(g.procedure, g.keys).sort().join('|');
  check(part.shares.map((s) => `${s.path} ${s.holder} ${s.key} ${s.key_id}`).sort().join('|') === expected, 'bad_part', 'The part must be wrapped to the keys the generation lists');
  // The vault checks its own piece now, so a bad part cannot make the key unusable later.
  const theirs = part.shares.find((s) => s.holder === 'vault');
  const value = openShare(keyFor(record.context.vault, theirs), { ...theirs, parts: [{ from: part.from, weight: '1', wrapped: theirs.wrapped }] }, { secret: meta.id, version: 1, order: GROUPS[group].ORDER });
  check(verifyShare(commitmentsFromJson(part.commitments, GROUPS[group]), theirs.path, value), 'bad_part', "The vault's piece does not match the part's commitments");
  const clean = { from: part.from, commitments: part.commitments, shares: part.shares.map(({ path, holder, key, key_id, wrapped }) => ({ path, holder, key, key_id, wrapped })) };
  await record.store.saveGeneration(me, clean);
  g.contributed.push(me);
  await record.log(meta, 'key.part_added', { person: me });
  if (g.contributed.length === g.people.length) await record.finishGeneration(meta);
  await record.store.saveMeta(meta);
  return record.view(account);
}

export async function finishGeneration(record, meta) {
  const g = meta.generating;
  const group = groupOf(meta);
  const keys = g.keys;
  const parts = [generatePart({ secret: meta.id, from: 'gen:vault', procedure: g.procedure, keys, group })];
  for (const p of g.people) parts.push(await record.store.readGeneration(p));
  const combined = combineGenerated({ parts, group });
  const checks = commitmentsFromJson(combined.commitments, GROUPS[group]);
  check(verifyDealing(effectiveTree(g.procedure), checks), 'bad_generation', 'The parts do not combine');
  // The vault keeps its own summed share as one, like any other version.
  const shares = combined.shares.map((s) => {
    if (s.holder !== 'vault') return s;
    const value = openShare(keyFor(record.context.vault, s), s, { secret: meta.id, version: 1, order: GROUPS[group].ORDER });
    return { path: s.path, holder: s.holder, key: s.key, key_id: s.key_id, wrapped: bytesToHex(wrapShare(hexToBytes(record.context.vault.public_key), value, { secret: meta.id, version: 1, path: s.path, key: s.key })) };
  });
  await record.store.saveVersion(1, { version: 1, procedure: g.procedure, ciphertext: null, shares, commitments: combined.commitments, fingerprint: null, statement: null, created_at: new Date(record.context.now()).toISOString(), created_by: 'generated', reason: 'generated' });
  for (const p of g.people) await record.store.deleteGeneration(p);
  placeAfter(meta, g.procedure, g.place_seals);
  delete meta.generating;
  meta.version = 1;
  meta.status = 'active';
  await record.log(meta, 'version.committed', { version: 1, by: 'generated', reason: 'generated', people: people(g.procedure), public_key: combined.commitments.r[0] });
}

/** Checks and records a signing statement (round one or two) from one holder. */
export function signStatement(record, meta, r, version, payload) {
  check(r.request.kind === 'sign', 'not_signing', 'Only a sign request takes signing statements');
  const mine = new Set(version.shares.filter((s) => s.holder === payload.holder).map((s) => s.path));
  const entries = Object.entries(payload.typ === 'notjustme-sign-commit/1' ? payload.commitments : payload.shares || {});
  check(entries.length >= 1 && entries.length <= 16 && entries.every(([path]) => mine.has(path)), 'not_your_share', 'You can sign only with your own shares');
  if (payload.typ === 'notjustme-sign-commit/1') {
    check(!r.signing, 'session_fixed', 'The signing session is already fixed');
    for (const [path, c] of entries) {
      check(SCALAR.test(c?.hiding) && SCALAR.test(c?.binding) && HEX.test(c?.sealed || '') && c.sealed.length <= 512 && typeof c.key_id === 'string', 'bad_commitment', 'A commitment is {hiding, binding, sealed, key_id} in hex');
      (r.sign_commits ||= {})[path] = { holder: payload.holder, hiding: c.hiding, binding: c.binding, sealed: c.sealed, key_id: c.key_id };
    }
    return;
  }
  check(r.signing && payload.session === r.signing.id, 'no_session', 'This is not the current signing session');
  const pkg = sessionPackage(r.signing, version.commitments);
  const list = listFromJson(r.signing.list);
  const message = hexToBytes(r.request.target);
  for (const [path, share] of entries) {
    const member = r.signing.members.find((m) => m.path === path);
    check(member && SCALAR.test(share), 'bad_signature_share', `${path} is not in the session`);
    check(verifySigShare(pkg, list, message, member.identifier, hexToBytes(share)), 'bad_signature_share', `The signature share for ${path} does not check out`);
    r.signing.shares[member.identifier] = share;
    // Nonces are single-use: the vault never hands them out again (spec/inplace.md §3).
    if (r.sign_commits?.[path]) delete r.sign_commits[path].sealed;
  }
}

/**
 * Fixes the session once the request is ready and enough holders have committed, signing for the
 * vault's own leaf at once; aggregates once every member has signed.
 */
export async function advanceSigning(record, meta, r, digest) {
  if (r.signature) return;
  const { state, approved, version } = await record.stateOf(meta, r);
  if (FINAL.includes(state)) return;
  const message = hexToBytes(r.request.target);
  if (!r.signing) {
    if (state !== 'ready') return;
    const counts = new Set([...approved, r.request.requester].map((p) => holderOf(meta, p)));
    const offered = Object.fromEntries(Object.entries(r.sign_commits || {}).filter(([, c]) => counts.has(c.holder)).map(([path, c]) => [path, c]));
    const own = version.shares.find((s) => s.holder === 'vault');
    const share = await record.ownShare(meta, version);
    const round = presentCommit(share);
    offered[own.path] = { hiding: bytesToHex(round.commitments.hiding), binding: bytesToHex(round.commitments.binding) };
    let fixed;
    try {
      fixed = fixSession({ procedure: version.procedure, commits: offered });
    } catch {
      return;
    }
    const member = fixed.members.find((m) => m.path === own.path);
    fixed.id = bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([digest, fixed.list]))))).slice(0, 32);
    const signed = signShare(sessionSecret({ identifier: member.identifier, factor: BigInt(`0x${member.factor}`) }, share), sessionPackage(fixed, version.commitments), round.nonces, listFromJson(fixed.list), message);
    r.signing = { ...fixed, shares: { [member.identifier]: bytesToHex(signed) } };
    await record.log(meta, 'signing.started', { digest, session: fixed.id, signers: fixed.members.map((m) => version.shares.find((s) => s.path === m.path).holder) });
  }
  if (Object.keys(r.signing.shares).length < r.signing.members.length) return;
  const shares = Object.fromEntries(Object.entries(r.signing.shares).map(([id, hex]) => [id, hexToBytes(hex)]));
  const signature = aggregate(sessionPackage(r.signing, version.commitments), listFromJson(r.signing.list), message, shares);
  check(ed25519.verify(signature, message, hexToBytes(version.commitments.r[0])), 'bad_signature', 'The signature does not verify');
  r.signature = bytesToHex(signature);
  r.released_at = new Date(record.context.now()).toISOString();
  meta.uses.push({ at: r.released_at, digest });
  await record.log(meta, 'request.signed', { digest, signature: r.signature });
}

/**
 * Records a document encrypted to this decryption key (spec/inplace.md §5). Its content is stored
 * apart (R2) by the caller; the vault sees only ciphertext.
 * @param {import('./secret.js').SecretRecord} record
 * @param {string} account
 * @param {{id: string, name: string, size: number, key: {e: string, iv: string, ct: string}}} doc
 * @param {string} [paidUntil] when its first paid year ends, if it is charged for
 */
export async function addDocument(record, account, { id, name, size, key }, paidUntil) {
  const meta = await record.meta();
  const me = actorOf(record, meta, account);
  check(meta.type === 'decryption-key' && meta.status === 'active', 'not_a_document_key', 'Documents are kept under an active decryption key');
  check(DOC_ID.test(id || '') && !(await record.store.readDocument(id)), 'bad_document', 'A document id is doc_ and 16 hex digits, and new');
  check(typeof name === 'string' && name.trim() && name.length <= 200, 'bad_document', 'A name is 1–200 characters');
  check(Number.isSafeInteger(size) && size > 0 && size <= MAX_DOCUMENT_BYTES, 'bad_document', `A document is at most ${MAX_DOCUMENT_BYTES} bytes`);
  check(/^0[23][0-9a-f]{64}$/.test(key?.e) && /^[0-9a-f]{24}$/.test(key.iv) && /^[0-9a-f]{64,128}$/.test(key.ct), 'bad_document', 'key is the content key encrypted to the public key: {e, iv, ct}');
  const doc = { id, name: name.trim(), size, key: { e: key.e, iv: key.iv, ct: key.ct }, added_by: me, added_at: new Date(record.context.now()).toISOString() };
  await record.store.saveDocument(id, { ...doc, payer: account, ...(paidUntil ? { paid_until: paidUntil } : {}) });
  await record.log(meta, 'document.added', { id, name: doc.name, size, by: me });
  await record.store.saveMeta(meta);
  await record.planRenewal();
  return doc;
}

/** The secret's documents. */
export async function documents(record, account) {
  const meta = await record.meta();
  record.personOf(meta, account);
  return (await record.store.documents()).filter((d) => !d.deleted_at).map(shown);
}

/** One document's record, for a custodian. */
export async function document(record, account, id) {
  const meta = await record.meta();
  record.personOf(meta, account);
  const doc = await record.store.readDocument(id);
  check(doc && !doc.deleted_at, 'no_document', 'No such document');
  return shown(doc);
}
