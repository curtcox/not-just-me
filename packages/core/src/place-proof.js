/**
 * What an anchor says when it holds no share (spec/anchors.md §6): a `notjustme-place-proof/1` statement,
 * signed by the anchor's own device, that it observed one person's phone for one request. The vault
 * counts it while it is fresh, and can pass its meaning on to a service as DBA gate evidence.
 */
import { MINUTE_MS, SECOND_MS } from './durations.js';
import { SENSED } from './sense.js';

export const PLACE_PROOF = 'notjustme-place-proof/1';
/**
 * How each place strength is observed: the person's statement the anchor checked, the method named, and
 * the strength told to services. `high` is left for something that a relay cannot pass.
 */
export const OBSERVED = {
  witnessed: { answer: 'notjustme-presence/1', method: 'code', strength: 'low' },
  sensed: { answer: SENSED, method: 'camera-sound', strength: 'medium' },
};
/** How long an observation counts towards a decision, in seconds. */
export const PROOF_S = (10 * MINUTE_MS) / SECOND_MS;
/** How long after the observation the evidence given to a service holds, so a slow delivery still works. */
export const EVIDENCE_S = 2 * PROOF_S;

/** What is wrong with a place proof's own members, or null. */
export function proofProblem({ anchor, person, method, seen }) {
  if (![anchor, person, seen].every((x) => typeof x === 'string' && x.length > 0 && x.length <= 128)) return 'not a place proof';
  return Object.values(OBSERVED).some((o) => o.method === method) ? null : 'unknown way of observing';
}
