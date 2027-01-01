/**
 * One secret's record (in a SecretDO): its custodians, its immutable versions (procedure, ciphertext,
 * wrapped shares), its requests and its audit chain. Every change goes through here, so the DO's
 * single-threaded execution makes each one atomic. The record holds the vault's one share only
 * wrapped to the vault's key (D2); `release` unwraps it for a request that is ready, and wraps it
 * again to the requester's ephemeral key.
 */
import { PROCEDURE_ONLY } from '../../packages/core/index.js';
import { gateSetup, newGateKey, commitGateFirst } from './gate-procedure.js';
import { matchesGate, openGate } from './gate-requests.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { SECOND_MS, appendEntry, describeProcedure } from '../../packages/core/index.js';
import { rekey, reshare, witnessContribution, rotate, destroy, purge } from './applying.js';
import { funding, rentDue, funded, planRenewal } from './billing.js';
import { checkFinalLoss, finalLossView, receivingKeys, consentFinalLoss, keyAdded, keyDisabled, receivers } from './bindings.js';
import { checkDealing } from './dealing.js';
import { setDuressAlert, duressAlertOf, markDuress } from './duress.js';
import { check } from './errors.js';
import { pathHealth } from './health.js';
import {
  generationView, inPlace, keptByWitness, startGeneration, addPart, finishGeneration,
  signStatement, advanceSigning, addDocument, documents, document,
} from './in-place.js';
import { placeAfter, placeView, updatePlaceSeals } from './places.js';
import { ownShare, vaultPart, release } from './releasing.js';
import { livenessWatch, recordReminder } from './reminders.js';
import {
  open, loadRequest, stateOf, listRequests, requestView, statement, noticeTargets, recordNotices, cancel,
} from './secret-requests.js';
import { SecretStore, draftMeta } from './secret-store.js';
import { addUse, CHANGE_UNITS, moreUseView, useView, countReads, useSpent, moreUse, useBlock } from './use.js';
import { TYPES, people } from './util.js';
import { actorOf, custodianView, visibleHolder, ROLES, removeCustodian } from './visibility.js';
import { agentDevices, custodianAccounts, versionEvidence } from './witnessing.js';

export { MAX_OPEN_REQUESTS } from './secret-requests.js';

const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const sha256Hex = async (text) => bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))));

/**
 * @typedef {{now: () => number, audience: string, vault: {key_id: string, public_key: string, secretKey: Uint8Array}, witness: ReturnType<typeof import('./witness-client.js').witnessClient>}} Context
 *   now in ms; the vault's HPKE key pair (spec/keys.md); the time witnesses it works with
 */

export class SecretRecord {
  /**
   * @param {import('./secret-store.js').Storage} storage
   * @param {Context} context
   */
  constructor(storage, context) {
    this.store = new SecretStore(storage);
    this.context = context;
  }

  // ---- reading -----------------------------------------------------------------------------

  async meta() {
    const meta = await this.store.readMeta();
    check(meta && !meta.purged_at, 'not_found', 'No such secret');
    // Records end with the retention period after destruction (P8).
    if (meta.delete_after && this.context.now() >= Date.parse(meta.delete_after)) {
      await this.purge(meta);
      check(false, 'not_found', 'No such secret');
    }
    return meta;
  }

  /** The caller's person id in this secret, or a 403/404. */
  personOf(meta, account) {
    const entry = Object.entries(meta.custodians).find(([, c]) => c.account === account && (c.role !== 'agent' || c.confirmed));
    // Someone who is not a custodian learns nothing, not even that the secret exists.
    check(entry, 'not_found', 'No such secret');
    return entry[0];
  }

  async version(n) {
    const v = await this.store.readVersion(n);
    check(v, 'no_version', `No version ${n}`);
    return v;
  }

  /** What a custodian sees of the secret (R2.7). */
  async view(account, auth) {
    const meta = await this.meta();
    const me = this.personOf(meta, account);
    const current = meta.version ? await this.version(meta.version) : null;
    const names = Object.fromEntries(Object.entries(meta.custodians).map(([id, c]) => [id, c.name]));
    return {
      id: meta.id, label: meta.label, type: meta.type || 'value', public_key: meta.type && meta.type !== 'value' ? current?.commitments?.r?.[0] || null : null, generating: generationView(meta), status: meta.status, owner: meta.owner === account, me, version: meta.version, head: meta.head,
      custodians: Object.entries(meta.custodians).map(([id, c]) => custodianView(id, c, meta.owner === account)),
      checked_in_at: meta.checkins?.[me] || null, created_at: meta.created_at,
      anchors: Object.entries(meta.anchors || {}).map(([id, a]) => ({ id, name: a.name, mine: a.account === account, ...(a.senses ? { senses: true } : {}) })),
      procedure: current?.procedure || null,
      description: current ? describeProcedure(current.procedure, names) : null,
      my_shares: current ? current.shares.filter((s) => s.holder === visibleHolder(meta, me, auth) && !meta.disabled_keys?.includes(s.key_id)) : [],
      health: current ? pathHealth(meta, current) : null,
      handoff: meta.handoff || null, my_duress_alert: await this.duressAlertOf(me), place: placeView(meta), final_loss: finalLossView(meta, current?.procedure),
      ...(meta.owner === account ? { use: useView(meta, this.context.now()) } : {}),
      more_use: moreUseView(meta, this.context.now()),
    };
  }

  async audit(account, { after = -1 } = {}) {
    this.personOf(await this.meta(), account);
    return this.store.auditAfter(after);
  }

  // ---- writing -----------------------------------------------------------------------------

  async log(meta, kind, body) {
    const entry = appendEntry(meta.head, { at: new Date(this.context.now()).toISOString(), kind, body });
    await this.store.appendAudit(entry);
    meta.head = { seq: entry.seq, hash: entry.hash };
    if (addUse(meta, CHANGE_UNITS, this.context.now())) await this.useSpent();
  }

  /**
   * Creates the secret, with its creator as the first custodian.
   * @param {{id: string, account: string, person: string, name: string, label: string, type?: string}} input
   *   type: a value revealed, or a key used in place (spec/inplace.md §1); fixed for good
   */
  async create({ id, account, person, name, label, type = 'value' }) {
    check(!(await this.store.readMeta()), 'exists', 'That secret already exists');
    check(ID.test(person || ''), 'bad_person', 'Your id in this secret must be a lowercase id such as "me"');
    check(typeof label === 'string' && label.trim() && label.length <= 120, 'bad_label', 'A label is 1–120 characters');
    check(TYPES.includes(type), 'bad_type', `type is one of ${TYPES.join(', ')}`);
    const meta = draftMeta({ id, label: label.trim(), type, account, person, name, now: this.context.now() });
    if (type === PROCEDURE_ONLY) await this.store.saveGateKey(await newGateKey());
    await this.log(meta, 'secret.created', { label: meta.label, owner: person, type });
    await this.store.saveMeta(meta);
    return this.view(account);
  }

  /**
   * Invites a custodian. Returns the one-time code the owner passes on in person (no cold alerts).
   * @param {string} account the owner
   * @param {{person: string, name: string}} input
   */
  async invite(account, { person, name, role = 'approver' }) {
    const meta = await this.meta();
    check(meta.owner === account, 'owner_only', 'Only the owner invites custodians');
    check(ROLES.includes(role), 'bad_role', `role is one of ${ROLES.join(', ')}`);
    // Observers can join at any time: seeing is not a procedure change (R10.3).
    check(meta.status === 'draft' || role === 'observer', 'not_draft', 'Approvers are added before the first version; afterwards, invite an observer');
    check(ID.test(person || '') && !meta.custodians[person], 'bad_person', 'Choose a new lowercase id such as "wife"');
    check(typeof name === 'string' && name.trim() && name.length <= 80, 'bad_name', 'A name is 1–80 characters');
    const code = bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
    meta.custodians[person] = { account: null, name: name.trim(), role, invite: await sha256Hex(code) };
    await this.log(meta, 'custodian.invited', { person, name: name.trim(), role });
    await this.store.saveMeta(meta);
    return { person, code };
  }

  /**
   * Accepts an invitation with its code: the account consents to be a custodian.
   * @param {string} account
   * @param {{code: string}} input
   */
  async accept(account, { code, device, deviceKey, agentKey }) {
    const meta = await this.meta();
    check(!Object.values(meta.custodians).some((c) => c.account === account), 'already_custodian', 'You are already a custodian of this secret');
    const hash = await sha256Hex(String(code || ''));
    const entry = Object.entries(meta.custodians).find(([, c]) => c.invite && c.invite === hash);
    check(entry, 'not_found', 'That invitation is not valid');
    if (entry[1].role === 'agent') {
      check(deviceKey && agentKey?.device === device && agentKey?.key_id && !agentKey.disabled_at && !agentKey.backup_eligible && !agentKey.label.startsWith('anchor-'), 'bad_key', 'Register a receiving key on this device first');
      Object.assign(entry[1], { device, deviceKey, key_id: agentKey.key_id, confirmed: false });
    }
    entry[1].account = account;
    entry[1].invite = null;
    await this.log(meta, 'custodian.joined', { person: entry[0] });
    await this.store.saveMeta(meta);
    if (entry[1].role === 'agent') return { id: meta.id, pending: true };
    return this.view(account);
  }

  /** Confirms the exact machine identity and share key the candidate presented to the owner. */
  async confirmAgent(account, id, candidate) {
    const meta = await this.meta();
    check(meta.owner === account, 'owner_only', 'Only the owner confirms agents');
    const agent = meta.custodians[id];
    check(agent?.role === 'agent' && agent.account && ['account', 'device', 'deviceKey', 'key_id'].every((key) => agent[key] === candidate?.[key]), 'bad_key', 'Confirm the account, device and key shown for this agent');
    if (!agent.confirmed) {
      check(meta.status === 'draft', 'not_draft', 'Confirm agents before committing the first version');
      check(!Object.values(meta.custodians).some((c) => c.confirmed && c.deviceKey === agent.deviceKey), 'bad_key', 'This device key already holds another agent seat');
      agent.confirmed = true;
      await this.log(meta, 'agent.confirmed', { id, account: agent.account, device: agent.device, key_id: agent.key_id });
      await this.store.saveMeta(meta);
    }
    return { account: agent.account };
  }

  /** The accounts of joined custodians, for collecting their keys before dealing. */
  async accounts(account) {
    const meta = await this.meta();
    this.personOf(meta, account);
    return custodianAccounts(meta);
  }

  async agentDevices(account) {
    const meta = await this.meta();
    this.personOf(meta, account);
    return agentDevices(meta);
  }

  /**
   * Pairs an anchor: a device the owner keeps at a place (task W2). The device signs in as the
   * owner, registers a key labelled `anchor-<id>`, and names itself here. It then receives the
   * place's share, and only it can release it.
   * @param {string} account the owner
   * @param {string} device the anchor's DBA device
   * @param {{anchor: string, name: string, key_id: string}} input
   * @param {any[]} ownKeys the owner's registered keys
   */
  async addAnchor(account, device, { anchor, name, key_id, senses = false }, ownKeys) {
    const meta = await this.meta();
    check(meta.owner === account, 'owner_only', 'Only the owner pairs an anchor');
    check(meta.status === 'draft', 'not_draft', 'Anchors are paired before the first version; later, adding one is a procedure change (phase 4)');
    check(ID.test(anchor || '') && !meta.anchors?.[anchor], 'bad_anchor', 'Choose a new lowercase id such as "parents"');
    check(typeof name === 'string' && name.trim() && name.length <= 80, 'bad_name', 'A name is 1–80 characters');
    const key = ownKeys.find((k) => k.key_id === key_id);
    check(key && key.label === `anchor-${anchor}` && key.device === device, 'bad_key', `Register a key labelled anchor-${anchor} from this device first`);
    check(senses === false || (senses === true && this.context.place_sensors), 'bad_anchor', 'Checks by camera and microphone are not turned on here');
    meta.anchors = { ...meta.anchors, [anchor]: { name: name.trim(), account, device, key_id, public_key: key.public_key, ...(senses ? { senses } : {}) } };
    await this.log(meta, 'anchor.paired', { anchor, name: name.trim(), device, ...(senses ? { senses } : {}) });
    await this.store.saveMeta(meta);
    return this.view(account);
  }

  /**
   * A custodian says they are alive and well (task W3). It resets any dead man's switch that
   * watches them, including for requests already open.
   * @param {string} account
   */
  async checkIn(account) {
    const meta = await this.meta();
    const me = actorOf(this, meta, account);
    meta.checkins = { ...meta.checkins, [me]: new Date(this.context.now()).toISOString() };
    await this.log(meta, 'custodian.checked_in', { person: me });
    await this.store.saveMeta(meta);
    return this.view(account);
  }

  /** The anchors' public keys, for dealing. */
  async anchorKeys(account) {
    const meta = await this.meta();
    this.personOf(meta, account);
    return Object.fromEntries(Object.entries(meta.anchors || {}).map(([id, a]) => [id, { key_id: a.key_id, public_key: a.public_key, label: `anchor-${id}` }]));
  }

  /** Checks a dealing (src/vault/dealing.js) against this secret and its previous version. */
  async checkDealing(meta, version, dealing, peopleKeys, rotation = false) {
    const { procedure } = dealing;
    const witnesses = procedure?.time?.witness ? { [procedure.time.witness]: await this.context.witness.keys(procedure.time.witness) } : {};
    const previous = version > 1 ? await this.version(version - 1) : null;
    const receiving = receivingKeys(peopleKeys, previous, this.context.now(), meta.key_announced, meta.custodians);
    const keys = { vault: this.context.vault, people: receiving, witnesses, anchors: await this.anchorKeys(meta.owner) };
    const shares = checkDealing({ meta, version, dealing, keys, previous, rotation });
    checkFinalLoss(meta, procedure, receiving);
    return shares;
  }

  /**
   * Stores the first version of a draft secret, which makes it active.
   * @param {string} account the owner
   * @param {{procedure: any, ciphertext: {iv: string, ct: string}, shares: any[]}} dealing
   * @param {Record<string, any[]>} peopleKeys each joined custodian's registered keys
   * @param {{device: string, credential: string, statement: string}} [auth] the call's device statement, for the version statement
   */
  async commitFirst(account, dealing, peopleKeys, auth) {
    const meta = await this.meta();
    check(meta.owner === account, 'owner_only', 'Only the owner sets the first version');
    check(meta.status === 'draft', 'not_draft', 'Procedure changes arrive in phase 4');
    if (meta.type === PROCEDURE_ONLY) return commitGateFirst(this, meta, account, dealing, auth);
    return this.commit(meta, 1, dealing, peopleKeys, account, 'first', auth);
  }

  async commit(meta, version, dealing, peopleKeys, account, reason, auth, { rotation = false } = {}) {
    check(!inPlace(meta) || !keptByWitness(dealing.procedure || {}), 'witness_unsupported', 'A key used in place cannot be kept by a time witness or an anchor yet');
    const shares = await this.checkDealing(meta, version, dealing, peopleKeys, rotation);
    placeAfter(meta, dealing.procedure, dealing.place_seals);
    const by = this.personOf(meta, account);
    const signed = versionEvidence({ meta, version, procedure: dealing.procedure, fingerprint: dealing.fingerprint, statement: dealing.statement, by, auth, audience: this.context.audience, now: Math.floor(this.context.now() / SECOND_MS) });
    // The witness must hold the version before it exists here, or its share could never be used.
    if (dealing.procedure.time) await this.context.witness.acceptVersion(dealing.procedure.time.witness, meta.id, signed);
    await this.store.saveVersion(version, { version, procedure: dealing.procedure, ciphertext: dealing.ciphertext, shares, commitments: dealing.commitments, fingerprint: dealing.fingerprint, statement: signed?.evidence || null, created_at: new Date(this.context.now()).toISOString(), created_by: by, reason });
    meta.version = version;
    meta.status = 'active';
    await this.log(meta, 'version.committed', { version, by, reason, people: people(dealing.procedure) });
    await this.store.saveMeta(meta);
    return this.view(account);
  }

  // Version changes.
  rekey(account, digest, dealing, peopleKeys, auth) { return rekey(this, account, digest, dealing, peopleKeys, auth); }
  reshare(account, digest, peopleKeys, body, auth) { return reshare(this, account, digest, peopleKeys, body, auth); }
  witnessContribution(meta, version, r, digest, keys) { return witnessContribution(this, meta, version, r, digest, keys); }
  rotate(account, digest, dealing, peopleKeys, auth) { return rotate(this, account, digest, dealing, peopleKeys, auth); }
  destroy(account, digest) { return destroy(this, account, digest); }
  purge(meta) { return purge(this, meta); }

  // Private place copies.
  updatePlaceSeals(account, input, ownKeys) { return updatePlaceSeals(this, account, input, ownKeys); }

  // Liveness reminders.
  livenessWatch() { return livenessWatch(this); }
  recordReminder(result) { return recordReminder(this, result); }

  // Custodian keys.
  consentFinalLoss(account, procedure, auth) { return consentFinalLoss(this, account, procedure, auth); }
  keyAdded(account, key) { return keyAdded(this, account, key); }
  keyDisabled(account, keyId) { return keyDisabled(this, account, keyId); }
  receivers(account, peopleKeys) { return receivers(this, account, peopleKeys); }

  // Custodian visibility.
  removeCustodian(account, person) { return removeCustodian(this, account, person); }

  // Releases.
  ownShare(meta, version) { return ownShare(this, meta, version); }
  vaultPart(meta, version, r, digest) { return vaultPart(this, meta, version, r, digest); }
  release(account, digest) { return release(this, account, digest); }

  // Keys used in place and documents.
  startGeneration(account, procedure, peopleKeys, placeSeals) { return startGeneration(this, account, procedure, peopleKeys, placeSeals); }
  addPart(account, part, auth) { return addPart(this, account, part, auth); }
  finishGeneration(meta) { return finishGeneration(this, meta); }
  signStatement(meta, r, version, payload) { return signStatement(this, meta, r, version, payload); }
  advanceSigning(meta, r, digest) { return advanceSigning(this, meta, r, digest); }
  addDocument(account, document, paidUntil) { return addDocument(this, account, document, paidUntil); }
  documents(account) { return documents(this, account); }
  document(account, id) { return document(this, account, id); }

  // Funding.
  funding() { return funding(this); }
  rentDue(now) { return rentDue(this, now); }
  funded(paidUntil, document) { return funded(this, paidUntil, document); }
  planRenewal() { return planRenewal(this); }

  // Usage.
  countReads(units) { return countReads(this, units); }
  useSpent() { return useSpent(this); }
  moreUse(block, paid, by) { return moreUse(this, block, paid, by); }
  useBlock(account) { return useBlock(this, account); }

  // Duress.
  setDuressAlert(account, people) { return setDuressAlert(this, account, people); }
  duressAlertOf(me) { return duressAlertOf(this, me); }
  markDuress(meta, r, me) { return markDuress(this, meta, r, me); }

  // Requests.
  async gateSetup(account) { return gateSetup(this, await this.meta(), account); }
  async matchesGate(event) { return matchesGate(await this.meta(), event); }
  openGate(event) { return openGate(this, event); }
  open(account, device, input, attribution) { return open(this, account, device, input, attribution); }
  loadRequest(digest) { return loadRequest(this, digest); }
  stateOf(meta, r) { return stateOf(this, meta, r); }
  listRequests(account) { return listRequests(this, account); }
  requestView(account, digest, auth) { return requestView(this, account, digest, auth); }
  statement(account, auth, digest, payload, options) { return statement(this, account, auth, digest, payload, options); }
  noticeTargets(digest, event) { return noticeTargets(this, digest, event); }
  recordNotices(digest, results) { return recordNotices(this, digest, results); }
  cancel(account, digest) { return cancel(this, account, digest); }
}
