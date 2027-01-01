/**
 * Requests and the signed statements about them (spec/statements.md). A request's digest binds every
 * statement to one request (R2.9). The vault checks every statement itself (D3): this module holds the
 * checks that do not depend on how the signature is made. Signatures are checked by a verifier that
 * the caller passes in: DBA device statements in production (src/auth.js, spec/statements.md §2),
 * P-256 keys in tests.
 */
import { HOUR_SECONDS } from './durations.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { canonicalJson } from './audit.js';
import { b64url } from './base64url.js';
import { ACTION_DIGEST, GATE_REQUEST } from './gates.js';
import { PLACE_PROOF, proofProblem } from './place-proof.js';
import { NONCE, SENSED } from './sense.js';

export const REQUEST_FORMAT = 'notjustme-request/1';
export const KINDS = ['reveal', 'decrypt', 'sign', 'document', 'drill', 'change', 'rotate', 'destroy', GATE_REQUEST];
/** Statement types and the members each must have, besides typ, aud, request, iat, jti, device. */
export const STATEMENT_TYPES = {
  'notjustme-answer/1': ['person', 'answer'],
  'notjustme-withdraw/1': ['person'],
  'notjustme-veto/1': ['person'],
  'notjustme-release/1': ['holder', 'wrapped'],
  // A holder's shares dealt over a proposed procedure (spec/sharing.md §6).
  'notjustme-contribution/1': ['holder', 'contributions'],
  // Threshold signing, round one and two (spec/inplace.md §3): nonce commitments, then signature shares.
  'notjustme-sign-commit/1': ['holder', 'commitments'],
  'notjustme-sign-share/1': ['holder', 'session', 'shares'],
  // Proof that a holder can open its share, in a drill (packages/core/src/possession.js).
  'notjustme-possession/1': ['holder', 'proofs'],
  // Signs a version document (packages/core/src/witness-protocol.js); `request` is its digest.
  'notjustme-version/1': ['person'],
  // Weak place evidence: where the person's phone says it is (R5.2), in microdegrees and whole metres
  // (canonical JSON has no fractions). The phone can be made to lie.
  'notjustme-place/1': ['person', 'cell', 'accuracy_m'],
  // A code the person read on an anchor's screen (packages/core/src/presence.js).
  'notjustme-presence/1': ['person', 'anchor', 'code'],
  // A phone's answer to an anchor's challenge, which the anchor then sees and hears (packages/core/src/sense.js).
  [SENSED]: ['person', 'anchor', 'nonce'],
  // An anchor without a share says whose phone it observed; `seen` is the jti of that person's statement.
  [PLACE_PROOF]: ['person', 'anchor', 'method', 'seen'],
};
/** Statements about where a person is, which only a person can make. */
export const WHEREABOUTS = ['notjustme-place/1', 'notjustme-presence/1', SENSED];
export const ANSWERS = ['approve', 'deny'];
/** How old a statement may be when the vault receives it. */
export const MAX_STATEMENT_AGE_S = 300;
/** Default lifetime of a request after any minimum wait (R3.7); a secret may set a shorter one. */
export const DEFAULT_REQUEST_TTL_S = 72 * HOUR_SECONDS;

const REQUEST_MEMBERS = ['format', 'secret', 'procedure_version', 'kind', 'purpose', 'requester', 'requester_device', 'ephemeral_key', 'opened_at', 'nonce'];

function checkRequestMembers(request, problems) {
  // A change request names the procedure it proposes by digest (spec/changes.md §2); decrypt and sign
  // name what they decrypt or sign (spec/inplace.md §1), so approvers approve exactly that.
  const extra = { change: ['proposal', 'handoff'], decrypt: ['target', 'document'], sign: ['target'], [GATE_REQUEST]: ['target', 'gate_expires_at'] }[request.kind] || [];
  for (const key of Object.keys(request)) if (!REQUEST_MEMBERS.includes(key) && !extra.includes(key)) problems.push(`unknown member ${key}`);
  checkRequestTarget(request, problems);
  for (const key of REQUEST_MEMBERS) if (!(key in request) && !(request.kind === GATE_REQUEST && key === 'ephemeral_key')) problems.push(`missing ${key}`);
}

function validGateBinding(request) {
  return typeof request.target === 'string' && ACTION_DIGEST.test(request.target)
    && Number.isSafeInteger(request.gate_expires_at) && request.gate_expires_at > request.opened_at;
}

/** The people and deadline of a role hand-off (spec/changes.md §5). */
function validHandoff(handoff) {
  return handoff && typeof handoff.from === 'string' && typeof handoff.to === 'string'
    && Number.isSafeInteger(handoff.until) && Object.keys(handoff).length === 3;
}

function checkRequestTarget(request, problems) {
  if (request.kind === 'decrypt' && !(typeof request.target === 'string' && /^0[23][0-9a-f]{64}$/.test(request.target))) problems.push('target');
  if (request.kind === 'sign' && !(typeof request.target === 'string' && /^([0-9a-f]{2}){1,4096}$/.test(request.target))) problems.push('target');
  if (request.kind === GATE_REQUEST && !validGateBinding(request)) problems.push('gate binding');
  if ('document' in request && !(typeof request.document === 'string' && /^doc_[0-9a-f]{16}$/.test(request.document))) problems.push('document');
  if (request.kind === 'change' && !(typeof request.proposal === 'string' && /^[A-Za-z0-9_-]{43}$/.test(request.proposal))) problems.push('proposal');
  if ('handoff' in request && !validHandoff(request.handoff)) problems.push('handoff');
}

/**
 * Checks a request document. Returns the problems found; an empty list means valid.
 * @param {any} request
 * @returns {string[]}
 */
export function validateRequest(request) {
  const problems = [];
  if (!request || typeof request !== 'object') return ['not an object'];
  checkRequestMembers(request, problems);
  if (request.format !== REQUEST_FORMAT) problems.push('format');
  if (!KINDS.includes(request.kind)) problems.push('kind');
  if (!Number.isSafeInteger(request.procedure_version) || request.procedure_version < 1) problems.push('procedure_version');
  if (!Number.isSafeInteger(request.opened_at)) problems.push('opened_at');
  if (request.kind === GATE_REQUEST ? 'ephemeral_key' in request : typeof request.ephemeral_key !== 'string' || !/^04[0-9a-f]{128}$/.test(request.ephemeral_key)) problems.push('ephemeral_key');
  if (typeof request.purpose !== 'string' || request.purpose.length > 500) problems.push('purpose');
  return problems;
}

/**
 * The request digest: base64url(SHA-256(canonical JSON of the request)).
 * @param {any} request a valid request
 */
export function requestDigest(request) {
  return b64url(sha256(utf8ToBytes(canonicalJson(request))));
}

/**
 * The matching number shown to the requester and to every approver (R3.10): two digits from the
 * digest, so an approver can tell this request from one an attacker opened at the same moment.
 * @param {string} digest
 */
export function matchingNumber(digest) {
  const bytes = Uint8Array.from(atob(digest.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (digest.length % 4)) % 4)), (c) => c.charCodeAt(0));
  return String(((bytes[0] << 8) | bytes[1]) % 100).padStart(2, '0');
}

/** What is wrong with a statement about where a person is, or null. */
function whereaboutsProblem(payload) {
  if (payload.typ === PLACE_PROOF) return proofProblem(payload);
  const named = typeof payload.anchor === 'string' && payload.anchor.length <= 64;
  if (payload.typ === 'notjustme-place/1') {
    const { cell, accuracy_m: acc } = payload;
    return typeof cell === 'string' && /^[0-9a-f]{32}$/.test(cell) && Number.isSafeInteger(acc) && acc >= 0 && acc <= 100000 ? null : 'not a location';
  }
  if (payload.typ === 'notjustme-presence/1') {
    if (!named || typeof payload.code !== 'string' || payload.code.length > 32) return 'not a presence code';
    return payload.via === undefined || ['typed', 'nfc', 'ble', 'qr'].includes(payload.via) ? null : 'unknown way of reading the code';
  }
  return payload.typ === SENSED && !(named && NONCE.test(payload.nonce)) ? 'not an answer to an anchor' : null;
}

/**
 * Checks a statement's payload against a request: everything except the signature.
 * @param {any} payload
 * @param {{digest: string, audience: string, now: number, seen?: Set<string>}} context now in seconds
 * @returns {{ok: boolean, reason?: string}}
 */
export function checkStatement(payload, { digest, audience, now, seen }) {
  const required = STATEMENT_TYPES[payload?.typ];
  if (!required) return { ok: false, reason: 'unknown statement type' };
  for (const key of ['aud', 'request', 'iat', 'jti', 'device', ...required]) if (payload[key] === undefined) return { ok: false, reason: `missing ${key}` };
  if (payload.aud !== audience) return { ok: false, reason: 'wrong audience' };
  if (payload.request !== digest) return { ok: false, reason: 'statement is for another request' };
  if (!Number.isSafeInteger(payload.iat) || payload.iat > now + 30 || now - payload.iat > MAX_STATEMENT_AGE_S) return { ok: false, reason: 'statement is stale or from the future' };
  if (payload.typ === 'notjustme-answer/1' && !ANSWERS.includes(payload.answer)) return { ok: false, reason: 'unknown answer' };
  const problem = whereaboutsProblem(payload);
  if (problem) return { ok: false, reason: problem };
  if (seen?.has(payload.jti)) return { ok: false, reason: 'statement replayed' };
  return { ok: true };
}

/**
 * Accepts a signed statement: verifies the signature with the caller's verifier, then the payload,
 * and records its jti.
 * @param {{payload: any, signature: any}} statement
 * @param {{digest: string, audience: string, now: number, seen: Set<string>, requesterDevice?: string, verify: (statement: any) => boolean, deviceOf?: (person: string) => string[]}} context
 */
export function acceptStatement(statement, context) {
  if (!context.verify(statement)) return { ok: false, reason: 'bad signature' };
  const check = checkStatement(statement.payload, context);
  if (!check.ok) return check;
  const { person, device } = statement.payload;
  // R3.2, R3.4: an answer never comes from the device that opened the request, even when the
  // requester's own approval counts.
  if (statement.payload.typ === 'notjustme-answer/1' && device === context.requesterDevice) return { ok: false, reason: "an answer cannot come from the requester's device" };
  if (person && context.deviceOf && !context.deviceOf(person).includes(device)) return { ok: false, reason: `device ${device} is not one of ${person}'s devices` };
  context.seen.add(statement.payload.jti);
  return { ok: true };
}

/** The bytes a device signs for a statement: canonical JSON of the payload. */
export const statementBytes = (payload) => utf8ToBytes(canonicalJson(payload));
