/** Gate requests use the usual custodian statements, but can release only a decision. */
import { SECOND_MS, MINUTE_MS, HOUR_MS, requestDigest, validateRequest, FINAL, expiresAt } from '../../packages/core/index.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { GATE_REQUEST, PROCEDURE_ONLY } from '../../packages/core/index.js';
import { check } from './errors.js';
import { postGateAnswer } from './gate-webhook.js';
import { gateReceipt, witnessGateDecision } from './gate-procedure.js';
import { evidenceToSend, placeEvidence } from './place-proofs.js';

const MAX_PENDING_GATES = 2;
const sameEntry = (gate, event) => gate?.gate === event.gate && gate.request === event.request && gate.entry === event.entry;

export const matchesGate = (meta, event) => meta.type === PROCEDURE_ONLY && meta.status === 'active' && meta.owner === event.account && meta.gate === event.gate;

/** Public data approvers need, with no callback link or protected request URL. */
export function gateView(event) {
  if (!event) return {};
  const { action, audience, method, origin, body_sha256, number } = event;
  return { gate: { action, audience, method, origin, body_sha256, number } };
}

export async function scheduleGate(record, digest, at = record.context.now()) {
  await record.store.saveGateAlarm(digest, at);
  const previous = await record.store.renewalAlarm();
  if (previous === null || at < previous) await record.store.setRenewalAlarm(at);
}

/** The same issuer gate request and entry can only ever name one action and one vault request. */
export async function openGate(record, event) {
  const meta = await record.meta();
  if (!matchesGate(meta, event) || event.exp * SECOND_MS <= record.context.now()) return { decision: 'deny' };
  const requests = await record.store.requests();
  const previous = requests.find((r) => sameEntry(r.gate, event));
  if (previous) return previous.request.target === event.target ? {} : { decision: 'deny' };
  if ((await record.store.gateAlarms()).size >= MAX_PENDING_GATES) return { decision: 'deny' };
  const version = await record.version(meta.version);
  const requester = record.personOf(meta, event.account);
  const draft = {
    format: 'notjustme-request/1', secret: meta.id, procedure_version: meta.version, kind: GATE_REQUEST,
    requester, requester_device: event.device, target: event.target, gate_expires_at: event.exp,
    purpose: `${event.action} at ${event.audience}`, opened_at: Math.floor(record.context.now() / SECOND_MS),
    nonce: bytesToHex(crypto.getRandomValues(new Uint8Array(16))),
  };
  if (validateRequest(draft).length) return { decision: 'deny' };
  const { request, receipt } = await gateReceipt(record, draft, version.procedure.time?.witness);
  if (validateRequest(request).length || event.exp * SECOND_MS <= record.context.now()) return { decision: 'deny' };
  const digest = requestDigest(request);
  await record.store.saveRequest(digest, { request, digest, receipt, gate: event, statements: [], releases: {}, released_at: null, cancelled_at: null });
  await record.log(meta, 'request.opened', { digest, requester, kind: request.kind, purpose: request.purpose, version: meta.version, target: request.target, ...gateView(event) });
  await record.store.saveMeta(meta);
  await scheduleGate(record, digest, expiresAt(version.procedure, request) * SECOND_MS);
  return { opened: digest };
}

/** The requester explicitly releases a ready decision. The witness independently checks it if present. */
export async function releaseGate(record, meta, version, r) {
  check(meta.status === 'active', 'not_active', 'This approval gate is no longer active');
  const witness = await witnessGateDecision(record, meta, version, r);
  const now = record.context.now();
  check(now < expiresAt(version.procedure, r.request) * SECOND_MS, 'not_ready', 'The gate request expired');
  r.released_at = new Date(now).toISOString();
  if (witness) r.witness_release = witness;
  const seen = placeEvidence(r, version.procedure.place, Math.floor(now / SECOND_MS));
  if (seen) r.place_evidence = seen;
  meta.uses.push({ at: r.released_at, digest: r.digest });
  await record.store.saveRequest(r.digest, r);
  await record.log(meta, 'request.released', { digest: r.digest, target: r.request.target });
  await record.store.saveMeta(meta);
  await scheduleGate(record, r.digest);
  return { digest: r.digest, kind: GATE_REQUEST, decision: 'allow' };
}

const terminal = (state) => state === 'released' ? 'allow' : FINAL.includes(state) ? 'deny' : null;

async function deliverGate(record, meta, r, options) {
  const now = record.context.now();
  if (r.gate.exp * SECOND_MS <= now) return record.store.clearGateAlarm(r.digest);
  const { state, expires_at } = await record.stateOf(meta, r);
  const decision = meta.status === 'destroyed' ? 'deny' : terminal(state);
  if (!decision) return record.store.saveGateAlarm(r.digest, expires_at * SECOND_MS);
  const settled = await postGateAnswer(r.gate, decision, (await record.store.gateKey()).private, { ...options, now, evidence: evidenceToSend(r, decision, now) });
  if (settled) return record.store.clearGateAlarm(r.digest);
  // Back off across restarts and stop at the issuer's fail-closed deadline.
  const retries = r.gate_retries ?? 0;
  await record.store.saveRequest(r.digest, { ...r, gate_retries: retries + 1 });
  const delay = Math.min(MINUTE_MS * 2 ** Math.min(retries, 6), HOUR_MS);
  await record.store.saveGateAlarm(r.digest, Math.min(now + delay, r.gate.exp * SECOND_MS));
}

/** Durable outbox: only terminal decisions are sent; a queued answer survives a Worker restart. */
export async function deliverGateAnswers(record, options) {
  const meta = await record.meta();
  for (const [digest, at] of await record.store.gateAlarms()) {
    if (at <= record.context.now()) await deliverGate(record, meta, await record.loadRequest(digest), options);
  }
}
