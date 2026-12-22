/**
 * Role hand-off (task PL3, R3.11, T15; spec/changes.md §5). An approver hands their role to
 * another custodian for a while, for example during a holiday. It is a change request that replaces
 * them with that custodian everywhere in the procedure, so the new holder gets shares by re-sharing
 * and the old holder's shares are retired. Because it is a change:
 *
 * - it is weakening, so it is announced, waits 7 days and can be vetoed (D10);
 * - the custodian taking over must not already be named, so no one holds two roles (T15);
 * - only the approver whose role it is can hand it off, so their removal waits 7 days, not 30.
 *
 * When `until` passes, the app asks the custodian holding the role to hand it back: a hand-off the
 * other way, which ends it. The person handing off contributes their own shares when the change is
 * re-shared, so the usual check that the remaining holders could open the secret does not apply.
 */
import { DAY_SECONDS, SECOND_MS } from '../../packages/core/src/durations.js';
import { canonicalJson } from '../../packages/core/src/audit.js';
import { effectiveTree, replacePerson } from '../../packages/core/src/procedure.js';
import { leaves } from '../../packages/core/src/sharing.js';
import { check } from './errors.js';

/** A hand-off's waits: the person removed is the proposer, who consents, so no 30-day removal wait. */
export const HANDOFF_WAITS = { weakening_days: 7, removal_days: 7 };
const MAX_DAYS = 180;

const named = (procedure) => leaves(effectiveTree(procedure)).filter((l) => l.holder.startsWith('person:')).map((l) => l.holder.slice(7));

/**
 * Checks a hand-off proposed with a change request and returns it as stored in the request.
 * @param {{meta: any, current: any, proposed: any, handoff: any, me: string, now: number}} input now in ms
 */
export function checkHandoff({ meta, current, proposed, handoff, me, now }) {
  const { from, to, until } = handoff || {};
  check(from === me, 403, 'not_your_role', 'You can hand off only your own role');
  check(named(current).includes(from), 400, 'bad_handoff', 'You are not named in the procedure');
  check(typeof to === 'string' && meta.custodians[to]?.account && meta.custodians[to].role !== 'observer', 400, 'bad_handoff', 'Hand off to a custodian who has joined as an approver');
  check(!named(current).includes(to) && current.liveness?.person !== to, 409, 'two_roles', 'That custodian already has a role here, and nobody may hold two (T15)');
  // Handing the role back ends the hand-off, whenever it happens.
  const returning = meta.handoff?.to === from && meta.handoff.from === to;
  const seconds = Math.floor(now / SECOND_MS);
  check(Number.isSafeInteger(until) && (returning || (until > seconds + DAY_SECONDS && until <= seconds + MAX_DAYS * DAY_SECONDS)), 400, 'bad_handoff', `A hand-off lasts between a day and ${MAX_DAYS} days`);
  check(canonicalJson(replacePerson(current, from, to)) === canonicalJson(proposed), 400, 'bad_handoff', 'A hand-off changes nothing but who holds the role');
  return { from, to, until };
}

/** Keeps track of a hand-off once its change is applied, and forgets it once the role is back. */
export function trackHandoff(meta, r) {
  const h = r.request.handoff;
  if (h && meta.handoff?.to === h.from && meta.handoff.from === h.to) delete meta.handoff;
  else if (h) meta.handoff = { ...h, digest: r.digest };
  else if (meta.handoff && named(r.proposal.procedure).includes(meta.handoff.from) && !named(r.proposal.procedure).includes(meta.handoff.to)) delete meta.handoff;
}
