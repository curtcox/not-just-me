/**
 * Procedure changes in the vault (spec/changes.md §2, D10, P4). A change is a request of kind
 * `change` that names the proposed procedure by digest. It is judged under the version as it stands,
 * with the wait and vetoes `changeRules` gives. Once it is released, its proposer deals the new
 * version under the proposed procedure. Until re-sharing (STATUS L2), the proposer sees the value
 * while doing so: the fallback disclosed in spike S2.
 */
import { changeRules } from '../../packages/core/src/changes.js';
import { describeProcedure, effectiveTree, validateProcedure } from '../../packages/core/src/procedure.js';
import { coefficients, leaves } from '../../packages/core/src/sharing.js';
import { digestOf } from '../../packages/core/src/witness-protocol.js';
import { check } from './errors.js';

/**
 * Checks a proposed procedure against the current version and returns what is stored with the
 * request. Refuses a change that could never be applied: one naming people, anchors or witnesses
 * the secret does not have, or one that removes holders the current version cannot open without
 * (R7.9, P4).
 * @param {{meta: any, current: any, proposed: any, witnesses: string[]}} input
 */
export function checkProposal({ meta, current, proposed, witnesses }) {
  const problems = validateProcedure(proposed);
  check(!problems.length, 400, 'bad_procedure', 'The proposed procedure is not valid', { problems });
  check(digestOf(proposed) !== digestOf(current), 400, 'no_change', 'The proposal is the procedure as it stands');
  const named = leaves(effectiveTree(proposed)).filter((l) => l.holder.startsWith('person:')).map((l) => l.holder.slice(7));
  for (const p of [...named, ...(proposed.liveness ? [proposed.liveness.person] : [])]) check(meta.custodians[p]?.account, 400, 'not_custodian', `${p} has not joined this secret`);
  if (proposed.place?.strength === 'witnessed') check(meta.anchors?.[proposed.place.anchor], 400, 'unknown_anchor', `Pair the anchor ${proposed.place.anchor} first`);
  if (proposed.time) check(witnesses.includes(proposed.time.witness), 400, 'unknown_witness', `This vault does not work with a time witness called ${proposed.time.witness}`);
  const rules = changeRules(current, proposed);
  if (rules.removed_people.length) {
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
  if (r.request.kind !== 'change') return { procedure: current, statements: payloads };
  const rules = changeRules(current, r.proposal.procedure);
  return { procedure: rules.procedure, statements: rules.statements(payloads, r.request) };
}

/** What custodians see of a proposal (R2.7, R7.6). */
export function proposalView(proposal, names) {
  if (!proposal) return null;
  return { ...proposal, description: describeProcedure(proposal.procedure, names) };
}
