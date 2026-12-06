/**
 * The time witness's record of one secret (spec/witness.md), in a Durable Object in account B. It
 * holds the procedure versions it accepted, the receipts it issued, the statements it was sent
 * directly (vetoes, withdrawals) and its own releases. It releases its share only when its own
 * clock and its own check of every statement say the request is ready (D3, R2.10).
 */
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { effectiveTree, validateProcedure } from '../../packages/core/src/procedure.js';
import { leaves } from '../../packages/core/src/sharing.js';
import { unwrapShare, wrapShare } from '../../packages/core/src/keys.js';
import { releaseKey } from '../../packages/core/src/vault-crypto.js';
import { requestDigest, validateRequest } from '../../packages/core/src/statements.js';
import { requestState } from '../../packages/core/src/requests.js';
import { changeRules } from '../../packages/core/src/changes.js';
import { digestOf, receiptPayload, witnessReleasePayload, witnessSign } from '../../packages/core/src/witness-protocol.js';
import { check } from '../../src/vault/errors.js';
import { isVersionUrl, statementUrl, verifyEvidence } from '../../src/evidence.js';

const pad = (n) => String(n).padStart(6, '0');
const sameDoc = (a, b) => JSON.stringify({ p: a.procedure, c: a.custodians }) === JSON.stringify({ p: b.procedure, c: b.custodians });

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
    return Math.floor(this.context.now() / 1000);
  }

  async version(n) {
    const v = await this.storage.get(`v:${pad(n)}`);
    check(v, 404, 'unknown_version', `This witness has not accepted version ${n}`);
    return v;
  }

  /**
   * Accepts a version of a secret whose procedure names this witness, with the statement of a listed
   * custodian's device over the version document. A later version must keep the procedure and the
   * custodians (a re-key); procedure changes arrive in phase 4.
   * @param {{doc: any, evidence: import('../../src/evidence.js').Evidence}} input
   */
  async acceptVersion({ doc, evidence }) {
    check(doc?.secret === this.secret, 400, 'wrong_secret', 'The version is for another secret');
    check(doc?.format === 'notjustme-version/1' && Number.isSafeInteger(doc.version) && doc.version >= 1, 400, 'bad_version', 'Not a version document');
    check(!validateProcedure(doc.procedure).length, 400, 'bad_procedure', 'The procedure is not valid');
    check(doc.procedure.time?.witness === this.context.keys.id, 400, 'not_mine', 'The procedure does not name this witness');
    check(!(await this.storage.get(`v:${pad(doc.version)}`)), 409, 'exists', 'That version is already accepted');
    const digest = digestOf(doc);
    const signed = await verifyEvidence(evidence, { verifier: this.context.verifier, audience: this.context.audience, digest, url: isVersionUrl(this.context.vaultOrigin, doc.secret) });
    check(signed.ok, 403, 'bad_evidence', `The version statement does not check out: ${signed.reason}`);
    check(evidence.payload.typ === 'notjustme-version/1' && doc.custodians[evidence.payload.person] === signed.account, 403, 'not_custodian', 'The version must be signed by one of its custodians');
    const previous = doc.version > 1 ? await this.storage.get(`v:${pad(doc.version - 1)}`) : null;
    // Every version keeps the value, so it keeps the fingerprint fixed when the value was dealt (spec/keys.md §6).
    check(!previous?.doc.fingerprint || previous.doc.fingerprint === doc.fingerprint, 409, 'fingerprint_changed', 'A new version keeps the value, so it keeps its fingerprint');
    // A procedure change must be one this witness released a change request for (spec/witness.md §4).
    // A witness new to the secret (a time condition just added, a strengthening) has nothing to compare.
    if (previous && !sameDoc(previous.doc, doc)) {
      const approved = await this.storage.get(`change:${pad(doc.version - 1)}`);
      check(approved === digestOf(doc.procedure), 409, 'changed', 'This witness did not release a change to that procedure');
      check(Object.entries(doc.custodians).every(([p, a]) => previous.doc.custodians[p] === a), 409, 'changed', 'A change may not add or swap custodians');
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
    check(request.secret === this.secret, 400, 'wrong_secret', 'The request is for another secret');
    check(!validateRequest(request).length, 400, 'bad_request', 'The request is not valid');
    await this.version(request.procedure_version);
    if (request.kind === 'change') check(proposal && digestOf(proposal) === request.proposal, 400, 'bad_proposal', 'Send the procedure the change proposes');
    const digest = requestDigest(request);
    await this.storage.put(`r:${digest}`, { request, proposal: request.kind === 'change' ? proposal : null, statements: [], released_at: null });
    const payload = receiptPayload({ witness: this.context.keys.id, digest, opened_at: request.opened_at });
    return { opened_at: request.opened_at, digest, signature: witnessSign(payload, this.context.keys.signSecret) };
  }

  /** Checks evidence against the version's custodians; returns the payload or null. */
  async checked(evidence, r, doc, digest) {
    const urls = [statementUrl(this.context.vaultOrigin, r.request.secret, digest), statementUrl(this.context.origin, r.request.secret, digest)];
    const url = urls.includes(evidence?.url) ? evidence.url : urls[0];
    const result = await verifyEvidence(evidence, { verifier: this.context.verifier, audience: this.context.audience, digest, url });
    if (!result.ok || doc.custodians[evidence.payload.person] !== result.account) return null;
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
    check(r, 404, 'unknown_request', 'This witness has no receipt for that request');
    check(['notjustme-veto/1', 'notjustme-withdraw/1', 'notjustme-answer/1'].includes(evidence?.payload?.typ), 400, 'bad_statement', 'Send answers, withdrawals or vetoes');
    const { doc } = await this.version(r.request.procedure_version);
    const payload = await this.checked(evidence, r, doc, digest);
    check(payload, 403, 'bad_evidence', 'The statement does not check out');
    if (!r.statements.some((s) => s.payload.jti === payload.jti)) r.statements.push(evidence);
    await this.storage.put(`r:${digest}`, r);
    return { ok: true };
  }

  /**
   * Releases this witness's share for a request, re-wrapped to the request's ephemeral key, if the
   * request is ready by this witness's own judgement (spec/witness.md §3).
   * @param {string} digest
   * @param {{statements: import('../../src/evidence.js').Evidence[], wrapped: string}} input
   *   wrapped: this witness's share as the dealer wrapped it
   */
  async release(digest, { statements, wrapped }) {
    const r = await this.storage.get(`r:${digest}`);
    check(r, 404, 'unknown_request', 'This witness has no receipt for that request');
    // Releasing again returns the same answer: it opens only with the requester's ephemeral key.
    if (r.released) return r.released;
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
    check(result.state === 'ready', 409, 'not_ready', `The witness says the request is ${result.state}`, { failures: result.failures.map(({ requirement, code, message }) => ({ requirement, code, message })) });
    const leaf = leaves(effectiveTree(doc.procedure)).find((l) => l.holder === `time:${this.context.keys.id}`);
    const where = { secret: doc.secret, version: doc.version, path: leaf.path };
    let out = null;
    // A drill is checked the same way, and releases nothing (R2.12).
    if (r.request.kind !== 'drill') {
      let value;
      // The current key, then the previous one while a rotation runs.
      for (const secretKey of [this.context.keys.hpkeSecret, this.context.keys.previousHpkeSecret].filter(Boolean)) {
        try {
          value = unwrapShare(secretKey, hexToBytes(String(wrapped || '')), { ...where, key: leaf.key });
          break;
        } catch {
          // try the next key
        }
      }
      check(value !== undefined, 400, 'bad_share', "That is not this witness's share of this secret version");
      out = bytesToHex(wrapShare(hexToBytes(r.request.ephemeral_key), value, { ...where, key: releaseKey(digest) }));
    }
    r.released_at = new Date(this.context.now()).toISOString();
    const payload = witnessReleasePayload({ witness: this.context.keys.id, digest, path: leaf.path, wrapped: out });
    r.released = { ...payload, signature: witnessSign(payload, this.context.keys.signSecret) };
    await this.storage.put(`r:${digest}`, r);
    if (r.request.kind === 'change') await this.storage.put(`change:${pad(doc.version)}`, r.request.proposal);
    else if (r.request.kind !== 'drill') await this.storage.put('uses', [...uses, r.released_at]);
    return r.released;
  }
}
