/**
 * Procedure changes in the vault (spec/changes.md §2, D10, P4). A change is a request of kind
 * `change` that names the proposed procedure by digest. It is judged under the version as it stands,
 * with the wait and vetoes `changeRules` gives. Once it is released, its proposer deals the new
 * version under the proposed procedure. Where it can, the change is re-shared instead (task L2):
 * holders contribute their shares dealt over the new procedure and nobody sees the value. Otherwise
 * (a time witness or an anchor takes part) the proposer recovers the value and deals it again.
 */
import { DAY_SECONDS } from '../../packages/core/src/durations.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { checkContribution, combine, contribute } from '../../packages/core/src/reshare.js';
import { openShare, wrapShare } from '../../packages/core/src/keys.js';
import { receiversOf } from '../../packages/core/src/vault-crypto.js';
import { keyFor } from './vault-key.js';
import { GROUPS, commitmentsFromJson, verifyDealing, verifyShare } from '../../packages/core/src/vss.js';
import { changeRules } from '../../packages/core/src/changes.js';
import { describeProcedure, effectiveTree, validateProcedure } from '../../packages/core/src/procedure.js';
import { coefficients, leaves } from '../../packages/core/src/sharing.js';
import { digestOf } from '../../packages/core/src/witness-protocol.js';
import { check } from './errors.js';
import { HANDOFF_WAITS } from './handoff.js';

/**
 * Checks a proposed procedure against the current version and returns what is stored with the
 * request. Refuses a change that could never be applied: one naming people, anchors or witnesses
 * the secret does not have, or one that removes holders the current version cannot open without
 * (R7.9, P4).
 * @param {{meta: any, current: any, proposed: any, witnesses: string[], waits?: any}} input waits: a hand-off's (src/vault/handoff.js)
 */
export function checkProposal({ meta, current, proposed, witnesses, waits }) {
  const problems = validateProcedure(proposed);
  check(!problems.length, 400, 'bad_procedure', 'The proposed procedure is not valid', { problems });
  check(digestOf(proposed) !== digestOf(current), 400, 'no_change', 'The proposal is the procedure as it stands');
  const named = leaves(effectiveTree(proposed)).filter((l) => l.holder.startsWith('person:')).map((l) => l.holder.slice(7));
  for (const p of [...named, ...(proposed.liveness ? [proposed.liveness.person] : [])]) check(meta.custodians[p]?.account && meta.custodians[p].role !== 'observer', 400, 'not_custodian', `${p} has not joined this secret as an approver`);
  if (proposed.place?.strength === 'witnessed') check(meta.anchors?.[proposed.place.anchor], 400, 'unknown_anchor', `Pair the anchor ${proposed.place.anchor} first`);
  if (proposed.time) check(witnesses.includes(proposed.time.witness), 400, 'unknown_witness', `This vault does not work with a time witness called ${proposed.time.witness}`);
  const rules = changeRules(current, proposed, waits);
  if (rules.removed_people.length && !waits) {
    // The new version is dealt from the current one, so the holders who remain must be able to open it.
    const tree = effectiveTree(current);
    const remaining = leaves(tree).filter((l) => !rules.removed_people.includes(l.holder.slice(7))).map((l) => l.path);
    check(coefficients(tree, remaining), 400, 'would_lose_secret', `Without ${rules.removed_people.join(', ')} the current version cannot be opened, so the change could never be applied. Use the break-glass procedure instead.`);
  }
  const { class: kind, wait_seconds, removed_people, strengthens, weakens } = rules;
  return { procedure: proposed, class: kind, wait_seconds, removed_people, strengthens, weakens };
}

/**
 * How a request is judged: a change by `changeRules`, anything else by its version.
 * @param {any} current the version's procedure
 * @param {any} r the stored request
 * @param {any[]} payloads accepted statement payloads
 */
export function judging(current, r, payloads) {
  // Destroying is final, so it waits like a weakening, announced, and anyone can veto it (R1.7).
  if (r.request.kind === 'destroy') {
    const wait = { min_seconds: Math.max(DESTROY_WAIT_SECONDS, current.wait?.min_seconds || 0), veto: 'any_custodian' };
    return { procedure: { ...current, self_approval: true, wait }, statements: [{ typ: 'notjustme-answer/1', person: r.request.requester, answer: 'approve', iat: r.request.opened_at, jti: 'proposal' }, ...payloads] };
  }
  if (r.request.kind !== 'change') return { procedure: current, statements: payloads };
  const rules = changeRules(current, r.proposal.procedure, r.request.handoff ? HANDOFF_WAITS : undefined);
  return { procedure: rules.procedure, statements: rules.statements(payloads, r.request) };
}

/** What custodians see of a proposal (R2.7, R7.6). */
export function proposalView(proposal, names) {
  if (!proposal) return null;
  // Its sealed place copies are kept for when it applies; custodians see the place once it does.
  const { place_seals: _sealed, ...shown } = proposal;
  return { ...shown, description: describeProcedure(proposal.procedure, names) };
}

/** How long a destruction waits after it is proposed, at least. */
export const DESTROY_WAIT_SECONDS = 7 * DAY_SECONDS;

/** Whether a request is a change, which is always re-shared (spec/sharing.md §6). */
export const reshares = (_version, r) => r.request.kind === 'change';

/**
 * Checks a holder's contributions to a re-shared change and returns them (spec/sharing.md §6).
 * @param {{r: any, version: any, holder: string, payload: any}} input
 */
export function checkContributions({ r, version, holder, payload, group = 'p256' }) {
  check(reshares(version, r), 409, 'not_reshared', 'This request is not a change that is re-shared');
  const mine = new Set(version.shares.filter((s) => s.holder === holder).map((s) => s.path));
  const list = payload.contributions;
  check(Array.isArray(list) && list.length >= 1 && list.length <= 16, 400, 'bad_contribution', 'contributions must be a list of 1 to 16');
  for (const c of list) {
    check(mine.has(c?.from), 403, 'not_your_share', 'You can contribute only your own shares');
    check(checkContribution({ oldCommitments: version.commitments, procedure: r.proposal.procedure, contribution: c, group }), 400, 'bad_contribution', `The contribution from ${c.from} does not match its commitments`);
    check(Array.isArray(c.shares) && c.shares.every((s) => typeof s.wrapped === 'string' && /^[0-9a-f]{1,511}$/.test(s.wrapped)), 400, 'bad_contribution', 'shares must hold wrapped parts in hex');
  }
  return list.map(({ from, commitments, shares }) => ({ from, commitments, shares: shares.map(({ path, holder: h, key, key_id, wrapped }) => ({ path, holder: h, key, key_id, wrapped })) }));
}

/**
 * Builds the next version of a re-shared change from the holders' contributions and the vault's own
 * (spec/sharing.md §6). The ciphertext and fingerprint stay; the vault keeps its new share as one.
 * @param {{secret: string, version: any, next: number, procedure: any, contributions: any[], vault: {key_id: string, public_key: string, secretKey: Uint8Array}, keys: any, group?: string}} input
 */
export function reshareVersion({ secret, version, next, procedure, contributions, vault, keys, group = 'p256' }) {
  const { ORDER } = GROUPS[group];
  const own = version.shares.find((s) => s.holder === 'vault');
  const mine = contribute({ secret, version: next, from: own.path, share: openShare(keyFor(vault, own), own, { secret, version: version.version, order: ORDER }), procedure, keys, group });
  const tree = effectiveTree(procedure);
  const expected = leaves(tree).flatMap((leaf) => receiversOf(leaf, keys).map((k) => `${leaf.path} ${leaf.holder} ${leaf.key} ${k.key_id}`)).sort().join('|');
  for (const c of contributions) check(c.shares.map((s) => `${s.path} ${s.holder} ${s.key} ${s.key_id}`).sort().join('|') === expected, 409, 'bad_contribution', `The contribution from ${c.from} is not wrapped to the keys the new procedure needs; it must be sent again`);
  const combined = combine({ before: version.procedure, contributions: [mine, ...contributions], group });
  check(combined, 409, 'shares_missing', 'Not enough holders have contributed yet');
  const checks = commitmentsFromJson(combined.commitments, GROUPS[group]);
  check(verifyDealing(tree, checks), 500, 'bad_reshare', 'The combined commitments are not consistent');
  const shares = combined.shares.map((s) => {
    if (s.holder !== 'vault') return s;
    const value = openShare(vault.secretKey, s, { secret, version: next, order: ORDER });
    check(verifyShare(checks, s.path, value), 409, 'bad_contribution', "A contribution to the vault's share does not match its commitments");
    return { path: s.path, holder: s.holder, key: s.key, key_id: s.key_id, wrapped: bytesToHex(wrapShare(hexToBytes(vault.public_key), value, { secret, version: next, path: s.path, key: s.key })) };
  });
  return { procedure, ciphertext: version.ciphertext, value_version: version.value_version || version.version, fingerprint: version.fingerprint, commitments: combined.commitments, shares, quorum: combined.quorum };
}
