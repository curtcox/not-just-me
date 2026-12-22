/**
 * The request lifecycle (spec/requests.md). A request's state is a pure function of the request, the
 * procedure version it was opened under, the statements the vault accepted for it and the time, so
 * the vault, the witness and every custodian's client derive the same state from the same log (R2.8).
 */
import { SECOND_MS } from './durations.js';
import { effectiveTree } from './procedure.js';
import { satisfiedBy } from './sharing.js';
import { evaluateRequest } from './evaluate.js';
import { DEFAULT_REQUEST_TTL_S } from './statements.js';

/** States in which nothing more can happen. */
export const FINAL = ['released', 'rehearsed', 'denied', 'vetoed', 'expired', 'cancelled'];

const iso = (seconds) => new Date(seconds * SECOND_MS).toISOString();

function peopleIn(node, out = new Set()) {
  if ('person' in node) out.add(node.person);
  for (const child of node.all || node.any || node.of || []) peopleIn(child, out);
  return out;
}

/**
 * When the request stops accepting statements: after the minimum wait plus the request's lifetime.
 * @param {any} procedure
 * @param {{opened_at: number}} request
 * @param {{ttl_seconds?: number}} [options]
 */
export function expiresAt(procedure, request, { ttl_seconds = DEFAULT_REQUEST_TTL_S } = {}) {
  return request.opened_at + (procedure.wait?.min_seconds || 0) + ttl_seconds;
}

/**
 * Turns accepted statement payloads into the evaluator's evidence. A withdrawal cancels that person's
 * earlier answers (R3.7); a later answer counts again.
 * @param {any[]} statements accepted payloads, any order
 */
export function answersFrom(statements) {
  const sorted = [...statements].sort((a, b) => a.iat - b.iat);
  const latest = new Map();
  const vetoes = [];
  for (const s of sorted) {
    if (s.typ === 'notjustme-answer/1') latest.set(s.person, { person: s.person, answer: s.answer, at: iso(s.iat) });
    else if (s.typ === 'notjustme-withdraw/1') latest.delete(s.person);
    else if (s.typ === 'notjustme-veto/1') vetoes.push({ person: s.person, at: iso(s.iat) });
  }
  return { approvals: [...latest.values()], vetoes };
}

/**
 * Weak place evidence from location statements: the cell (spec/procedure.md §3.1) each person's
 * latest location is in, when its accuracy is no worse than the place's radius. A blurrier fix
 * proves nothing.
 * @param {any} procedure
 * @param {any[]} statements accepted payloads
 * @returns {Record<string, string>} person -> cell name
 */
export function cellsFrom(procedure, statements) {
  const radius = procedure.place?.weak?.radius_m;
  const out = {};
  if (!radius) return out;
  for (const s of [...statements].sort((a, b) => a.iat - b.iat)) {
    if (s.typ === 'notjustme-place/1' && s.accuracy_m <= radius) out[s.person] = s.cell;
  }
  return out;
}

/**
 * The state of a request.
 * @param {{procedure: any, request: any, statements: any[], now: number, uses?: string[], place?: any, released?: boolean, cancelled?: boolean, ttl_seconds?: number, names?: Record<string, string>, last_seen?: Record<string, string>}} input
 *   now in seconds; `place` is {anchor: true} once the place's anchor released or contributed its share; weak
 *   cells come from the statements. `released` and `cancelled` are the vault's own recorded events
 * @returns {{state: 'open' | 'ready' | 'released' | 'rehearsed' | 'denied' | 'vetoed' | 'expired' | 'cancelled', expires_at: number, failures: any[], approved: string[]}}
 */
export function requestState({ procedure, request, statements, now, uses, place, released, cancelled, ttl_seconds, names, last_seen }) {
  const expires_at = expiresAt(procedure, request, { ttl_seconds });
  const { approvals, vetoes } = answersFrom(statements);
  const evidence = { now: iso(now), opened_at: iso(request.opened_at), requester: request.requester, purpose: request.purpose, approvals, vetoes, uses, place: { ...place, cells: cellsFrom(procedure, statements) }, names, last_seen };
  const result = evaluateRequest(procedure, evidence);
  const out = (state) => ({ state, expires_at, failures: result.failures, approved: result.approved });
  if (released) return out(request.kind === 'drill' ? 'rehearsed' : 'released');
  if (cancelled) return out('cancelled');
  if (procedure.wait?.veto !== 'none' && vetoes.length) return out('vetoed');
  // Denied: the people who have not denied can no longer satisfy the procedure.
  const denied = new Set(approvals.filter((a) => a.answer === 'deny').map((a) => a.person));
  const possible = [...peopleIn(procedure.require)].filter((p) => !denied.has(p) && (p !== request.requester || procedure.self_approval));
  const peopleTree = effectiveTree({ ...procedure, time: undefined, place: undefined });
  if (denied.size && !satisfiedBy(peopleTree, ['vault', ...possible.map((p) => `person:${p}`)])) return out('denied');
  if (now >= expires_at) return out('expired');
  return out(result.ok ? 'ready' : 'open');
}
