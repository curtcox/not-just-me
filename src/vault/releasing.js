/**
 * Releasing a ready request to its requester (spec/requests.md §4): the released shares of approving
 * holders, plus the vault's own share re-wrapped to the ephemeral key, once they satisfy the
 * procedure. For a decrypt request (spec/inplace.md §2) every holder, the vault included, sends a
 * partial decryption instead of its share, so the key itself is never released. A drill is checked
 * the same way and releases nothing (R2.12).
 */
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { effectiveTree } from '../../packages/core/src/procedure.js';
import { coefficients, leaves } from '../../packages/core/src/sharing.js';
import { openShare, wrapShare } from '../../packages/core/src/keys.js';
import { releaseKey } from '../../packages/core/src/vault-crypto.js';
import { wrapPartial } from '../../packages/core/src/threshold-decrypt.js';
import { GROUPS } from '../../packages/core/src/vss.js';
import { check } from './errors.js';
import { drillResult } from './health.js';
import { reshares } from './changes.js';
import { checkWitnessRelease, evidenceForWitness } from './witnessing.js';
import { groupOf, pad } from './util.js';
import { keyFor } from './vault-key.js';

/** Methods of SecretRecord for releasing requests. */
/** @type {ThisType<import('./secret.js').SecretRecord> & Record<string, Function>} */
export const releasing = {
  /**
   * The vault's own share of a version. A share still wrapped to the previous vault key is
   * re-wrapped to the current one and stored (docs/ops/runbooks.md §4); the caller stores meta.
   */
  async ownShare(meta, version) {
    const { vault } = this.context;
    const own = version.shares.find((s) => s.holder === 'vault');
    const where = { secret: meta.id, version: version.version };
    const value = openShare(keyFor(vault, own), own, { ...where, order: GROUPS[groupOf(meta)].ORDER });
    if (own.key_id !== vault.key_id) {
      const fresh = { ...own, key_id: vault.key_id, wrapped: bytesToHex(wrapShare(hexToBytes(vault.public_key), value, { ...where, path: own.path, key: own.key })) };
      version.shares = version.shares.map((s) => (s === own ? fresh : s));
      await this.storage.put(`v:${pad(version.version, 6)}`, version);
      await this.log(meta, 'vault.share_rewrapped', { version: version.version, key_id: vault.key_id });
    }
    return value;
  },

  /** The vault's own share for a request: re-wrapped, or as a partial decryption. */
  async vaultPart(meta, version, r, digest) {
    const own = version.shares.find((s) => s.holder === 'vault');
    const where = { secret: meta.id, version: version.version };
    const value = await this.ownShare(meta, version);
    if (r.request.kind === 'decrypt') return wrapPartial({ ...where, path: own.path, share: value, commitments: version.commitments, target: r.request.target, digest, ephemeralKey: r.request.ephemeral_key });
    return bytesToHex(wrapShare(hexToBytes(r.request.ephemeral_key), value, { ...where, path: own.path, key: releaseKey(digest) }));
  },

  async release(account, digest) {
    const meta = await this.meta();
    const me = this.personOf(meta, account);
    const r = await this.loadRequest(digest);
    check(r.request.requester === me, 403, 'requester_only', 'Only the requester receives the release');
    const { state, failures, approved, version } = await this.stateOf(meta, r);
    check(state === 'ready', 409, 'not_ready', `The request is ${state}`, { failures });
    check(!['rotate', 'destroy', 'sign'].includes(r.request.kind), 409, 'not_a_use', `A ${r.request.kind} request is applied with its own call, not released`);
    check(!reshares(version, r), 409, 'reshare_instead', 'This change is applied by re-sharing, so nobody needs to see the value');
    const tree = effectiveTree(version.procedure);
    const vaultLeaf = leaves(tree).find((l) => l.holder === 'vault');
    // A change's proposer may add their own shares: the remaining holders may need them (spec/changes.md §2).
    // A decrypt request's requester may add their own partials: asking is their consent.
    const own = ['change', 'decrypt'].includes(r.request.kind) ? `person:${r.request.requester}` : null;
    const counted = Object.entries(r.releases).filter(([, x]) => approved.includes(x.holder.slice(7)) || x.holder === own || x.holder === `place:${version.procedure.place?.anchor}`);
    const time = version.procedure.time;
    const timeLeaf = time && leaves(tree).find((l) => l.holder === `time:${time.witness}`);
    // A drill counts proven shares instead of released ones, and finishes either way with what it found.
    const drill = r.request.kind === 'drill';
    const proven = drill ? leaves(tree).filter((l) => l.holder.startsWith('place:') || (r.proven?.[l.path] && [...approved, r.request.requester].includes(l.holder.slice(7)))).map((l) => l.path) : [];
    const weights = coefficients(tree, [vaultLeaf.path, ...(timeLeaf ? [timeLeaf.path] : []), ...counted.map(([p]) => p), ...proven], GROUPS[groupOf(meta)].ORDER);
    check(weights || drill, 409, 'shares_missing', 'Approvers have not released enough shares yet');
    // The witness judges the request again with its own clock, and releases its share only then.
    let witnessed = null;
    if (time) {
      const share = version.shares.find((s) => s.holder === timeLeaf.holder);
      const out = await this.context.witness.release(time.witness, meta.id, digest, { statements: evidenceForWitness(r.statements), wrapped: share.wrapped });
      witnessed = checkWitnessRelease(out, { id: time.witness, digest, path: timeLeaf.path, signKey: (await this.context.witness.keys(time.witness)).sign_key, drill: r.request.kind === 'drill' });
      r.witness_release = out;
    }
    r.released_at = new Date(this.context.now()).toISOString();
    let releases = [];
    if (!drill) {
      releases = [{ path: vaultLeaf.path, holder: 'vault', wrapped: await this.vaultPart(meta, version, r, digest) }, ...(witnessed ? [{ path: witnessed.path, holder: timeLeaf.holder, wrapped: witnessed.wrapped }] : []), ...counted.filter(([p]) => weights.has(p)).map(([path, x]) => ({ path, holder: x.holder, wrapped: x.wrapped }))];
      // A change is not a use of the secret for rate limits, though its proposer sees the value.
      if (r.request.kind !== 'change') meta.uses.push({ at: r.released_at, digest });
    }
    // A drill says which of the people involved proved they can still open their shares (R9.8).
    if (drill) r.drill = { ...drillResult(version, r, approved), would_open: !!weights };
    await this.storage.put(`r:${digest}`, r);
    await this.log(meta, drill ? 'request.rehearsed' : 'request.released', { digest, holders: releases.map((x) => x.holder), ...(r.drill ? { drill: r.drill } : {}) });
    await this.storage.put('meta', meta);
    const decrypt = r.request.kind === 'decrypt';
    return {
      digest, kind: r.request.kind, version: version.version, procedure: version.procedure, ciphertext: drill || decrypt ? null : version.ciphertext, commitments: version.commitments, fingerprint: version.fingerprint,
      value_version: version.value_version || version.version, releases, drill: r.drill || null, ...(decrypt ? { target: r.request.target, document: r.request.document || null } : {}),
    };
  },
};
