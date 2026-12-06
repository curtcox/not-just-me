/**
 * The ways a secret gets its next version after a request (methods of SecretRecord): a re-key after
 * a reveal, a change dealt by its proposer, and a change re-shared without anyone seeing the value.
 */
import { digestOf } from '../../packages/core/src/witness-protocol.js';
import { check } from './errors.js';
import { reshares, reshareVersion } from './changes.js';
import { pad, people } from './util.js';
import { checkFinalLoss, receivingKeys } from './bindings.js';

const REKEY_WINDOW_MS = 3600 * 1000;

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
   * earlier versions are retired. Nobody sees the value.
   */
  async reshare(account, digest, peopleKeys) {
    const meta = await this.meta();
    const me = this.personOf(meta, account);
    const r = await this.loadRequest(digest);
    check(r.request.kind === 'change' && r.request.requester === me, 403, 'not_allowed', 'Only the proposer applies a change');
    const { state, failures, approved, version } = await this.stateOf(meta, r);
    check(state === 'ready', 409, 'not_ready', `The request is ${state}`, { failures });
    check(reshares(version, r), 409, 'not_reshared', 'This change is applied by recovering the value');
    check(r.request.procedure_version === meta.version, 409, 'stale', 'The secret has changed since this proposal');
    const counts = [...approved, me].map((p) => `person:${p}`);
    const contributions = [...(await this.storage.list({ prefix: `c:${digest}:` })).values()].filter((c) => counts.includes(c.holder)).map((c) => c.contribution);
    const receiving = receivingKeys(peopleKeys, version, this.context.now(), meta.key_announced);
    checkFinalLoss(meta, r.proposal.procedure, receiving);
    const keys = { vault: this.context.vault, people: receiving, witnesses: {}, anchors: await this.anchorKeys(meta.owner) };
    const { quorum, ...next } = reshareVersion({ secret: meta.id, version, next: meta.version + 1, procedure: r.proposal.procedure, contributions, vault: this.context.vault, keys });
    const reason = `change ${digest} (re-shared)`;
    await this.storage.put(`v:${pad(meta.version + 1, 6)}`, { version: meta.version + 1, ...next, statement: null, created_at: new Date(this.context.now()).toISOString(), created_by: me, reason });
    // Retire every earlier version's shares, so a removed holder's old share opens nothing.
    for (const [k, v] of await this.storage.list({ prefix: 'v:' })) if (v.version <= meta.version && v.shares.length) await this.storage.put(k, { ...v, shares: [] });
    r.released_at = new Date(this.context.now()).toISOString();
    r.reshared = quorum;
    await this.storage.put(`r:${digest}`, r);
    meta.version += 1;
    await this.log(meta, 'version.committed', { version: meta.version, by: me, reason, people: people(next.procedure), quorum });
    await this.storage.put('meta', meta);
    return this.view(account);
  },

  /**
   * Applies a released change (spec/changes.md §2): its proposer deals the next version under the
   * proposed procedure, within an hour, and before anything else changes the secret.
   */
  async applyChange(account, digest, dealing, peopleKeys, auth) {
    const meta = await this.meta();
    const me = this.personOf(meta, account);
    const r = await this.loadRequest(digest);
    check(r.request.kind === 'change' && r.request.requester === me && r.released_at, 403, 'not_allowed', 'Only the proposer applies a change, once it is released');
    check(this.context.now() - Date.parse(r.released_at) <= REKEY_WINDOW_MS, 409, 'too_late', 'A change must be applied within an hour of its release');
    check(r.request.procedure_version === meta.version, 409, 'stale', 'The secret has changed since this proposal');
    check(digestOf(dealing.procedure || {}) === r.request.proposal, 400, 'not_the_proposal', 'The new version must use exactly the procedure that was approved');
    return this.commit(meta, meta.version + 1, dealing, peopleKeys, account, `change ${digest}`, auth);
  },
};
