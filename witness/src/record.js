/**
 * The time witness's record of one secret (spec/witness.md), in a Durable Object in account B. It
 * holds the procedure versions it accepted, the receipts it issued, the statements it was sent
 * directly (vetoes, withdrawals) and its own releases. It releases its share only when its own
 * clock and its own check of every statement say the request is ready (D3, R2.10).
 */
import {
  SECOND_MS, approverHolders, effectiveTree, validateProcedure, leaves, openShare, wrapShare, contribute,
  releaseKey, requestDigest, validateRequest, requestState, changeRules, digestOf,
  receiptPayload, witnessReleasePayload, witnessSign,
} from '../../packages/core/index.js';
import { GATE_ID, GATE_REQUEST } from '../../packages/core/index.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { check } from '../../src/vault/errors.js';
import { verifyEvidence } from '../../src/evidence.js';

const pad = (n) => String(n).padStart(6, '0');
const sameDoc = (a, b) => digestOf([a.procedure, a.custodians, a.agents ?? {}]) === digestOf([b.procedure, b.custodians, b.agents ?? {}]);
const sameAgent = (a, b) => a && b && a.device === b.device && a.deviceKey === b.deviceKey;

function validAgent(binding) {
  return /^dev_[A-Za-z0-9]{8,64}$/.test(binding?.device ?? '') && /^[A-Za-z0-9_-]{43}$/.test(binding?.deviceKey ?? '');
}

function hasBoundAgents(procedure, doc) {
  if (validateProcedure(procedure, { allowAgents: true }).length) return false;
  if (doc.agents?.[procedure.liveness?.person]) return false;
  return [...approverHolders(procedure)].every(([id, holder]) => holder.startsWith('agent:')
    ? doc.custodians[id] && validAgent(doc.agents?.[id])
    : !doc.agents?.[id]);
}

/**
 * @typedef {{now: () => number, keys: ReturnType<typeof import('./keys.js').witnessKeys>, verifier: any, audience: string, vaultOrigin: string, origin: string}} Context
 *   now in ms; origin is the witness's own origin (for statements sent to it directly)
 */

export class WitnessRecord {
  /**
   * @param {{get: Function, put: Function}} storage
   * @param {Context} context
   * @param {string} secret the secret this record is for
   */
  constructor(storage, context, secret) {
    this.storage = storage;
    this.context = context;
    this.secret = secret;
  }

  nowSeconds() {
    return Math.floor(this.context.now() / SECOND_MS);
  }

  async version(n) {
    const v = await this.storage.get(`v:${pad(n)}`);
    check(v, 'unknown_version', `This witness has not accepted version ${n}`);
    return v;
  }

  /**
   * Accepts a version of a secret whose procedure names this witness, with the statement of a listed
   * custodian's device over the version document. A later version must keep the procedure and the
   * custodians (a re-key); procedure changes arrive in phase 4.
   * @param {{doc: any, evidence: import('../../src/evidence.js').Evidence}} input
   */
  async acceptVersion({ doc, evidence }) {
    check(doc?.secret === this.secret, 'wrong_secret', 'The version is for another secret');
    check(doc?.format === 'notjustme-version/1' && Number.isSafeInteger(doc.version) && doc.version >= 1, 'bad_version', 'Not a version document');
    check(doc.gate === undefined || (typeof doc.gate === 'string' && GATE_ID.test(doc.gate) && !doc.fingerprint), 'bad_version', 'A procedure-only version must name its gate and carry no value fingerprint');
    check(hasBoundAgents(doc.procedure, doc), 'bad_procedure', 'The procedure is invalid or an agent is missing its confirmed device');
    check(doc.procedure.time?.witness === this.context.keys.id, 'not_mine', 'The procedure does not name this witness');
    check(!(await this.storage.get(`v:${pad(doc.version)}`)), 'exists', 'That version is already accepted');
    const digest = digestOf(doc);
    const signed = await verifyEvidence(evidence, { verifier: this.context.verifier, audience: this.context.audience, digest });
    check(signed.ok, 'bad_evidence', `The version statement does not check out: ${signed.reason}`);
    check(evidence.payload.typ === 'notjustme-version/1' && doc.custodians[evidence.payload.person] === signed.account && !doc.agents?.[evidence.payload.person], 'custodian_required', 'The version must be signed by one of its human custodians');
    const previous = doc.version > 1 ? await this.storage.get(`v:${pad(doc.version - 1)}`) : null;
    // Every version keeps the value, so it keeps the fingerprint fixed when the value was dealt (spec/keys.md §6).
    check(!previous?.doc.fingerprint || previous.doc.fingerprint === doc.fingerprint, 'fingerprint_changed', 'A new version keeps the value, so it keeps its fingerprint');
    // A procedure change must be one this witness released a change request for (spec/witness.md §4).
    // A witness new to the secret (a time condition just added, a strengthening) has nothing to compare.
    check(!previous || previous.doc.gate === doc.gate, 'changed', 'A version keeps its gate binding');
    if (previous && !sameDoc(previous.doc, doc)) {
      const approved = await this.storage.get(`change:${pad(doc.version - 1)}`);
      check(approved === digestOf(doc.procedure), 'changed', 'This witness did not release a change to that procedure');
      check(Object.entries(doc.custodians).every(([p, a]) => previous.doc.custodians[p] === a), 'changed', 'A change may not add or swap custodians');
      check(Object.entries(doc.agents ?? {}).every(([p, binding]) => sameAgent(previous.doc.agents?.[p], binding)), 'changed', 'A change may not add or swap agent devices');
      check(Object.entries(previous.doc.agents ?? {}).every(([p, binding]) => !doc.custodians[p] || sameAgent(doc.agents?.[p], binding)), 'changed', 'An agent seat may not become a human seat');
    }
    await this.storage.put(`v:${pad(doc.version)}`, { doc, digest, evidence, accepted_at: new Date(this.context.now()).toISOString() });
    return { accepted: doc.version, digest };
  }

  /**
   * Timestamps a request as it opens (spec/witness.md §2).
   * @param {any} partial the request without opened_at
   * @param {any} [proposal] for a change request, the procedure it proposes
   */
  async receipt(partial, proposal) {
    const request = { ...partial, opened_at: this.nowSeconds() };
    check(request.secret === this.secret, 'wrong_secret', 'The request is for another secret');
    check(!validateRequest(request).length, 'bad_request', 'The request is not valid');
    const { doc } = await this.version(request.procedure_version);
    check(doc.gate ? [GATE_REQUEST, 'change'].includes(request.kind) : request.kind !== GATE_REQUEST, 'bad_request', 'The request kind must match the version');
    check(!doc.agents?.[request.requester], 'bad_request', 'An agent cannot open a request');
    if (request.kind === 'change') check(proposal && hasBoundAgents(proposal, doc) && digestOf(proposal) === request.proposal, 'bad_proposal', 'Send the valid procedure the change proposes');
    const digest = requestDigest(request);
    await this.storage.put(`r:${digest}`, { request, proposal: request.kind === 'change' ? proposal : null, statements: [], released_at: null });
    const payload = receiptPayload({ witness: this.context.keys.id, digest, opened_at: request.opened_at });
    return { opened_at: request.opened_at, digest, signature: witnessSign(payload, this.context.keys.signSecret) };
  }

  /** Checks evidence against the version's custodians; returns the payload or null. */
  async checked(evidence, r, doc, digest) {
    const result = await verifyEvidence(evidence, { verifier: this.context.verifier, audience: this.context.audience, digest });
    if (!result.ok || doc.custodians[evidence.payload.person] !== result.account) return null;
    const agentDevice = doc.agents?.[evidence.payload.person];
    if (agentDevice && (!sameAgent(agentDevice, result) || ['notjustme-place/1', 'notjustme-presence/1'].includes(evidence.payload.typ))) return null;
    if (evidence.payload.typ === 'notjustme-answer/1' && result.device === r.request.requester_device) return null;
    return evidence.payload;
  }

  /**
   * A veto or withdrawal sent straight to the witness, so the vault cannot hide it.
   * @param {string} digest
   * @param {import('../../src/evidence.js').Evidence} evidence
   */
  async statement(digest, evidence) {
    const r = await this.storage.get(`r:${digest}`);
    check(r, 'unknown_request', 'This witness has no receipt for that request');
    check(['notjustme-veto/1', 'notjustme-withdraw/1', 'notjustme-answer/1'].includes(evidence?.payload?.typ), 'bad_statement', 'Send answers, withdrawals or vetoes');
    const { doc } = await this.version(r.request.procedure_version);
    const payload = await this.checked(evidence, r, doc, digest);
    check(payload, 'bad_evidence', 'The statement does not check out');
    if (!r.statements.some((s) => s.payload.jti === payload.jti)) r.statements.push(evidence);
    await this.storage.put(`r:${digest}`, r);
    return { ok: true };
  }

  /**
   * Judges a request with this witness's own clock and its own check of every statement, and fails
   * unless it is ready. Returns what releasing or contributing needs.
   * @param {any} r the stored request
   * @param {string} digest
   * @param {import('../../src/evidence.js').Evidence[]} statements
   */
  async judge(r, digest, statements) {
    const { doc } = await this.version(r.request.procedure_version);
    const seen = new Map();
    for (const e of [...(statements || []), ...r.statements]) {
      const payload = await this.checked(e, r, doc, digest);
      if (payload && !seen.has(payload.jti)) seen.set(payload.jti, payload);
    }
    const uses = (await this.storage.get('uses')) || [];
    // Place is the anchor's or the vault's to judge, and check-ins the vault's; everything else is
    // judged here too.
    let procedure = doc.procedure;
    let payloads = [...seen.values()];
    if (r.request.kind === 'change') {
      const rules = changeRules(doc.procedure, r.proposal);
      procedure = rules.procedure;
      payloads = rules.statements(payloads, r.request);
    }
    const { place: _place, liveness: _liveness, ...judged } = procedure;
    const result = requestState({ procedure: judged, request: r.request, statements: payloads, now: this.nowSeconds(), uses });
    check(result.state === 'ready', 'not_ready', `The witness says the request is ${result.state}`, { failures: result.failures.map(({ requirement, code, message }) => ({ requirement, code, message })) });
    const leaf = leaves(effectiveTree(doc.procedure)).find((l) => l.holder === `time:${this.context.keys.id}`);
    return { doc, leaf, uses };
  }

  /**
   * Opens this witness's share as the vault stores it: dealt (`wrapped`), or re-shared (`parts`).
   * @param {{wrapped?: string, parts?: any[]}} share
   * @param {any} doc the version it belongs to
   * @param {any} leaf this witness's leaf in it
   */
  openMine(share, doc, leaf) {
    const stored = { path: leaf.path, key: leaf.key, ...(Array.isArray(share?.parts) ? { parts: share.parts } : { wrapped: String(share?.wrapped || '') }) };
    // The current key, then the previous one while a rotation runs.
    for (const secretKey of [this.context.keys.hpkeSecret, this.context.keys.previousHpkeSecret].filter(Boolean)) {
      try {
        return openShare(secretKey, stored, { secret: doc.secret, version: doc.version });
      } catch {
        // try the next key
      }
    }
    return check(false, 'bad_share', "That is not this witness's share of this secret version");
  }

  /**
   * Releases this witness's share for a request, re-wrapped to the request's ephemeral key, if the
   * request is ready by this witness's own judgement (spec/witness.md §3).
   * @param {string} digest
   * @param {{statements: import('../../src/evidence.js').Evidence[], share?: {wrapped?: string, parts?: any[]}, wrapped?: string}} input
   *   share: this witness's share as the vault stores it (`wrapped` alone: a dealt share)
   */
  async release(digest, { statements, share, wrapped }) {
    const r = await this.storage.get(`r:${digest}`);
    check(r, 'unknown_request', 'This witness has no receipt for that request');
    // Releasing again returns the same answer: it opens only with the requester's ephemeral key.
    if (r.released) return r.released;
    // A value's change is re-shared. A procedure-only change needs a signed decision instead.
    const change = r.request.kind === 'change';
    const procedureOnly = Boolean((await this.version(r.request.procedure_version)).doc.gate);
    check(!change || procedureOnly, 'reshare_instead', 'A change is applied by re-sharing; ask this witness to contribute');
    const { doc, leaf, uses } = await this.judge(r, digest, statements);
    let out = null;
    // A drill is checked the same way, and releases nothing (R2.12).
    if (r.request.kind !== 'drill' && !procedureOnly) {
      const value = this.openMine(share || { wrapped }, doc, leaf);
      out = bytesToHex(wrapShare(hexToBytes(r.request.ephemeral_key), value, { secret: doc.secret, version: doc.version, path: leaf.path, key: releaseKey(digest) }));
    }
    r.released_at = new Date(this.context.now()).toISOString();
    const payload = witnessReleasePayload({ witness: this.context.keys.id, digest, path: leaf.path, wrapped: out });
    r.released = { ...payload, signature: witnessSign(payload, this.context.keys.signSecret) };
    await this.storage.put(`r:${digest}`, r);
    if (change) await this.storage.put(`change:${pad(doc.version)}`, r.request.proposal);
    else if (r.request.kind !== 'drill') await this.storage.put('uses', [...uses, r.released_at]);
    return r.released;
  }

  /**
   * Contributes this witness's share to a re-shared change (spec/sharing.md §6, spec/witness.md §4),
   * once the change is ready by this witness's own judgement: the share dealt over the proposed
   * procedure, wrapped to the receiving keys the vault names. The vault checks it against the old
   * commitments. The witness then accepts the next version only under the proposed procedure.
   * @param {string} digest
   * @param {{statements: import('../../src/evidence.js').Evidence[], share: {wrapped?: string, parts?: any[]}, keys: any}} input
   */
  async contribute(digest, { statements, share, keys }) {
    const r = await this.storage.get(`r:${digest}`);
    check(r, 'unknown_request', 'This witness has no receipt for that request');
    check(r.request.kind === 'change', 'not_a_change', 'Only a change is re-shared');
    // Asking again returns the same contribution: the vault may have failed after the first.
    if (r.contribution) return r.contribution;
    const { doc, leaf } = await this.judge(r, digest, statements);
    check(!doc.gate, 'not_reshared', 'A procedure-only change has no share to contribute');
    check(keys && typeof keys === 'object', 'bad_keys', 'Send the keys the new procedure is dealt to');
    const value = this.openMine(share, doc, leaf);
    let contribution;
    try {
      contribution = contribute({ secret: doc.secret, version: doc.version + 1, from: leaf.path, share: value, procedure: r.proposal, keys });
    } catch (error) {
      check(false, 'bad_keys', error.message);
    }
    r.contribution = contribution;
    r.released_at = new Date(this.context.now()).toISOString();
    await this.storage.put(`r:${digest}`, r);
    await this.storage.put(`change:${pad(doc.version)}`, r.request.proposal);
    return contribution;
  }
}
