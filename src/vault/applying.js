/**
 * The ways a secret gets its next version after a request (methods of SecretRecord): a re-key after
 * a reveal, a change re-shared without anyone seeing the value, and a rotation.
 */
import { HOUR_MS, SECOND_MS, YEAR_MS } from '../../packages/core/src/durations.js';
import { trackHandoff } from './handoff.js';
import { digestOf } from '../../packages/core/src/witness-protocol.js';
import { check } from './errors.js';
import { checkContributions, reshareVersion } from './changes.js';
import { effectiveTree } from '../../packages/core/src/procedure.js';
import { leaves } from '../../packages/core/src/sharing.js';
import { evidenceForWitness, versionEvidence } from './witnessing.js';
import { groupOf, pad, people } from './util.js';
import { checkFinalLoss, receivingKeys } from './bindings.js';
import { placeAfter } from './places.js';

const REKEY_WINDOW_MS = HOUR_MS;
/** How long records are kept after a secret is destroyed (P8). */
export const RETENTION_MS = 2 * YEAR_MS;

/** @type {ThisType<import('./secret.js').SecretRecord> & Record<string, Function>} */
export const applying = {
  /**
   * After a reveal, the requester re-keys at once (master plan §3.2 step 4): a new data key under
   * the same procedure, as the next version, so shares released for the request become worthless.
   */
  async rekey(account, digest, dealing, peopleKeys, auth) {
    const meta = await this.meta();
    const me = this.personOf(meta, account);
    const r = await this.loadRequest(digest);
    check(r.request.requester === me && r.released_at && r.request.kind === 'reveal', 403, 'not_allowed', 'Only the requester re-keys, after a reveal');
    check(this.context.now() - Date.parse(r.released_at) <= REKEY_WINDOW_MS, 409, 'too_late', 'Re-keying must follow the reveal within an hour');
    check(r.request.procedure_version === meta.version, 409, 'stale', 'The secret has changed since this request');
    const current = await this.version(meta.version);
    check(JSON.stringify(dealing.procedure) === JSON.stringify(current.procedure), 400, 'procedure_changed', 'Re-keying keeps the procedure');
    return this.commit(meta, meta.version + 1, dealing, peopleKeys, account, `rekey after ${digest}`, auth);
  },

  /**
   * Applies a ready change by re-sharing (spec/sharing.md §6): the next version shares the same data
   * key over the proposed procedure, from the contributions of holders who count, and the shares of
   * earlier versions are retired. Nobody sees the value. A time witness in the procedure in force
   * judges the change itself and contributes its share; an anchor contributes as it would release.
   * A time witness in the proposal must accept the next version first, signed by the proposer.
   * @param {string} account
   * @param {string} digest
   * @param {Record<string, any[]>} peopleKeys
   * @param {{statement?: any}} [body] the proposer's version statement, when the proposal names a witness
   * @param {{device: string, credential: string, statement: string}} [auth]
   */
  async reshare(account, digest, peopleKeys, body = {}, auth = undefined) {
    const meta = await this.meta();
    const me = this.personOf(meta, account);
    const r = await this.loadRequest(digest);
    check(r.request.kind === 'change' && r.request.requester === me, 403, 'not_allowed', 'Only the proposer applies a change');
    const { state, failures, approved, version } = await this.stateOf(meta, r);
    check(state === 'ready', 409, 'not_ready', `The request is ${state}`, { failures });
    check(r.request.procedure_version === meta.version, 409, 'stale', 'The secret has changed since this proposal');
    const { procedure } = r.proposal;
    const anchor = version.procedure.place?.anchor;
    const counts = [...approved, me].map((p) => `person:${p}`).concat(anchor ? [`place:${anchor}`] : []);
    const contributions = [...(await this.storage.list({ prefix: `c:${digest}:` })).values()].filter((c) => counts.includes(c.holder)).map((c) => c.contribution);
    const receiving = receivingKeys(peopleKeys, version, this.context.now(), meta.key_announced);
    checkFinalLoss(meta, procedure, receiving);
    const witness = procedure.time?.witness;
    const keys = { vault: this.context.vault, people: receiving, witnesses: witness ? { [witness]: await this.context.witness.keys(witness) } : {}, anchors: await this.anchorKeys(meta.owner) };
    if (version.procedure.time) contributions.push(await this.witnessContribution(meta, version, r, digest, keys));
    const next = meta.version + 1;
    const signed = witness ? versionEvidence({ meta, version: next, procedure, fingerprint: version.fingerprint, statement: body.statement, by: me, auth, audience: this.context.audience, now: Math.floor(this.context.now() / SECOND_MS) }) : null;
    const { quorum, ...dealt } = reshareVersion({ secret: meta.id, version, next, procedure, contributions, vault: this.context.vault, keys, group: groupOf(meta) });
    // The witness must hold the version before it exists here, or its share could never be used.
    if (witness) await this.context.witness.acceptVersion(witness, meta.id, signed);
    const reason = `change ${digest} (re-shared)`;
    placeAfter(meta, procedure, r.proposal.place_seals);
    trackHandoff(meta, r);
    await this.storage.put(`v:${pad(next, 6)}`, { version: next, ...dealt, statement: signed?.evidence || null, created_at: new Date(this.context.now()).toISOString(), created_by: me, reason });
    // Retire every earlier version's shares, so a removed holder's old share opens nothing.
    for (const [k, v] of await this.storage.list({ prefix: 'v:' })) if (v.version <= meta.version && v.shares.length) await this.storage.put(k, { ...v, shares: [] });
    r.released_at = new Date(this.context.now()).toISOString();
    r.reshared = quorum;
    await this.storage.put(`r:${digest}`, r);
    meta.version = next;
    await this.log(meta, 'version.committed', { version: next, by: me, reason, people: people(procedure), quorum });
    await this.storage.put('meta', meta);
    return this.view(account);
  },

  /**
   * The time witness's contribution to a re-shared change: it judges the change by its own clock and
   * its own check of the statements (spec/witness.md §4), and deals its share over the proposal to
   * the keys named here. Checked against the old commitments like anyone's.
   */
  async witnessContribution(meta, version, r, digest, keys) {
    const id = version.procedure.time.witness;
    const leaf = leaves(effectiveTree(version.procedure)).find((l) => l.holder === `time:${id}`);
    const share = version.shares.find((s) => s.holder === leaf.holder);
    const named = { ...keys, vault: { key_id: keys.vault.key_id, public_key: keys.vault.public_key } };
    const out = await this.context.witness.contribute(id, meta.id, digest, { statements: evidenceForWitness(r.statements), share: { wrapped: share.wrapped, parts: share.parts }, keys: named });
    const [c] = checkContributions({ r, version, holder: leaf.holder, payload: { contributions: [out] }, group: groupOf(meta) });
    return c;
  },

  /**
   * Rotates the value (R1.6): once a rotate request is approved as a use would be, its requester
   * deals a new value under the same procedure, with a new fingerprint.
   */
  async rotate(account, digest, dealing, peopleKeys, auth) {
    const meta = await this.meta();
    const me = this.personOf(meta, account);
    const r = await this.loadRequest(digest);
    check(r.request.kind === 'rotate' && r.request.requester === me, 403, 'not_allowed', 'Only the requester rotates, with a rotate request');
    const { state, failures } = await this.stateOf(meta, r);
    check(state === 'ready', 409, 'not_ready', `The request is ${state}`, { failures });
    check(r.request.procedure_version === meta.version, 409, 'stale', 'The secret has changed since this request');
    const current = await this.version(meta.version);
    check(digestOf(dealing.procedure || {}) === digestOf(current.procedure), 400, 'procedure_changed', 'Rotating keeps the procedure');
    const view = await this.commit(meta, meta.version + 1, dealing, peopleKeys, account, `rotate ${digest}`, auth, { rotation: true });
    r.released_at = new Date(this.context.now()).toISOString();
    await this.storage.put(`r:${digest}`, r);
    return view;
  },

  /**
   * Destroys the secret (R1.7): once a destroy request has waited, announced, without a veto, every
   * version's ciphertext, shares and commitments are deleted, and nothing can use it again. The
   * audit chain records it; the records are deleted after the retention period (P8).
   */
  async destroy(account, digest) {
    const meta = await this.meta();
    const me = this.personOf(meta, account);
    const r = await this.loadRequest(digest);
    check(r.request.kind === 'destroy' && r.request.requester === me, 403, 'not_allowed', 'Only the requester destroys, with a destroy request');
    const { state, failures } = await this.stateOf(meta, r);
    check(state === 'ready', 409, 'not_ready', `The request is ${state}`, { failures });
    const now = this.context.now();
    const versions = [];
    for (const [k, v] of await this.storage.list({ prefix: 'v:' })) {
      versions.push(v.version);
      await this.storage.put(k, { version: v.version, procedure: v.procedure, created_at: v.created_at, destroyed: true, shares: [] });
    }
    for (const k of (await this.storage.list({ prefix: 'c:' })).keys()) await this.storage.delete(k);
    // Documents' contents are deleted by the caller (src/vault/service.js); their records end here.
    for (const [k, d] of await this.storage.list({ prefix: 'd:' })) await this.storage.put(k, { id: d.id, deleted_at: new Date(now).toISOString() });
    r.released_at = new Date(now).toISOString();
    await this.storage.put(`r:${digest}`, r);
    meta.status = 'destroyed';
    meta.destroyed_at = new Date(now).toISOString();
    meta.delete_after = new Date(now + RETENTION_MS).toISOString();
    await this.log(meta, 'secret.destroyed', { by: me, digest, versions, delete_after: meta.delete_after });
    await this.storage.put('meta', meta);
    return this.view(account);
  },

  /**
   * Deletes a destroyed secret's records once the retention period has passed (P8): requests,
   * versions, contributions and custodians go; the audit chain keeps only each entry's digests.
   * @param {any} meta
   */
  async purge(meta) {
    for (const prefix of ['r:', 'v:', 'c:', 'd:', 'g:']) for (const k of (await this.storage.list({ prefix })).keys()) await this.storage.delete(k);
    for (const [k, e] of await this.storage.list({ prefix: 'a:' })) await this.storage.put(k, { seq: e.seq, prev: e.prev, hash: e.hash });
    await this.storage.put('meta', { id: meta.id, status: 'purged', head: meta.head, destroyed_at: meta.destroyed_at, purged_at: new Date(this.context.now()).toISOString() });
  },
};
