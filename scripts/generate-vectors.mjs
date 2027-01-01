#!/usr/bin/env node
/**
 * Writes the conformance vectors in spec/vectors/ from packages/core (R8.7). Every implementation,
 * this one included (spec/vectors.test.js), must reproduce them exactly.
 *
 *   node scripts/generate-vectors.mjs           rewrite the files
 *   node scripts/generate-vectors.mjs --check   exit 1 if the files differ from what core computes
 *
 * Inputs are fixed, so the output is deterministic: randomness is given as explicit sequences.
 */
import { DAY_SECONDS, HOUR_SECONDS } from '../packages/core/src/durations.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { describeProcedure, effectiveTree, validateProcedure } from '../packages/core/src/procedure.js';
import { coefficients, leaves, share } from '../packages/core/src/sharing.js';
import { seal } from '../packages/core/src/hpke.js';
import { deriveLeafKey, wrapShare } from '../packages/core/src/keys.js';
import { appendEntry, verifyChain } from '../packages/core/src/audit.js';
import { classifyChange } from '../packages/core/src/changes.js';
import { evaluateRequest } from '../packages/core/src/evaluate.js';
import { checkStatement, matchingNumber, requestDigest, validateRequest } from '../packages/core/src/statements.js';
import { requestState } from '../packages/core/src/requests.js';
import { cellAt, placeDefinition, weakPlace } from '../packages/core/src/place.js';

const people = (...ids) => ids.map((person) => ({ person }));
const P = (require, extra = {}) => ({ format: 'notjustme-procedure/1', id: 'p', require, ...extra });
const WEEKDAYS = { witness: 'clock', tz: 'America/Chicago', windows: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '09:00', to: '17:00' }] };
const OWNER = P({ all: people('me', 'wife', 'brother') }, { time: WEEKDAYS, place: { strength: 'witnessed', anchor: 'parents-house', who: 'requester' }, self_approval: true });
const hex = (n) => n.toString(16).padStart(64, '0');
/** A fixed "random" sequence: SHA-256-free, just distinct large constants. */
const sequence = (seed, count) => Array.from({ length: count }, (_, i) => (BigInt(seed) * 0x9e3779b97f4a7c15n + BigInt(i) * 0xc2b2ae3d27d4eb4fn) ** 3n % 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n);

function procedureVectors() {
  const cases = [
    ['owner example', OWNER],
    ['threshold with factors', P({ any: [{ threshold: 2, of: people('a', 'b', 'c') }, { person: 'd', factors: { all: [{ authenticator: 'phone' }, { authenticator: 'key' }] } }] }, { wait: { min_seconds: 259200 }, rate: { max: 2, per_days: 30 } })],
    ['holder counted twice', P({ all: [{ any: people('me', 'wife') }, { any: people('me', 'brother') }] })],
    ['a place seen and heard by its anchor', P({ person: 'me' }, { place: { strength: 'sensed', anchor: 'parents-house', who: 'everyone' } })],
    ['bad threshold', P({ threshold: 4, of: people('a', 'b', 'c') })],
    ['overnight window', P({ person: 'me' }, { time: { ...WEEKDAYS, windows: [{ days: ['mon'], from: '22:00', to: '02:00' }] } })],
  ];
  return cases.map(([name, procedure]) => {
    const problems = validateProcedure(procedure).map((p) => ({ path: p.path, code: p.code }));
    const out = { name, procedure, problems };
    if (!problems.length) {
      out.effective_leaves = leaves(effectiveTree(procedure));
      out.description = describeProcedure(procedure);
    }
    return out;
  });
}

function sharingVectors() {
  const owner = effectiveTree(OWNER);
  const nested = effectiveTree(P({ any: [{ threshold: 2, of: people('a', 'b', 'c') }, { all: people('d', 'e') }] }));
  const cases = [
    { name: 'owner example', tree: owner, secret: sequence(1, 1)[0], rng: sequence(2, 12), subsets: [['r.0', 'r.1', 'r.2', 'r.3.0', 'r.3.1', 'r.3.2'], ['r.0', 'r.1', 'r.3.0', 'r.3.1', 'r.3.2']] },
    { name: 'nested threshold', tree: nested, secret: sequence(3, 1)[0], rng: sequence(4, 12), subsets: [['r.0', 'r.1.0.0', 'r.1.0.2'], ['r.0', 'r.1.1.0', 'r.1.1.1'], ['r.0', 'r.1.0.1', 'r.1.1.1'], ['r.1.0.0', 'r.1.0.1', 'r.1.0.2']] },
  ];
  return cases.map(({ name, tree, secret, rng, subsets }) => {
    let i = 0;
    const shares = share(tree, secret, { rng: () => rng[i++] });
    return {
      name,
      tree,
      secret: hex(secret),
      random: rng.slice(0, i).map(hex),
      shares: Object.fromEntries([...shares].map(([path, value]) => [path, hex(value)])),
      reconstruction: subsets.map((subset) => {
        const weights = coefficients(tree, subset);
        return { available: subset, coefficients: weights ? Object.fromEntries([...weights].map(([p, w]) => [p, hex(w)])) : null };
      }),
    };
  });
}

function hpkeVectors() {
  const recipient = deriveLeafKey(hexToBytes('11'.repeat(32)));
  const ephemeral = hexToBytes(hex(sequence(5, 1)[0]));
  const info = utf8ToBytes('notjustme-share/1');
  const aad = utf8ToBytes('vector');
  const plaintext = utf8ToBytes('a share or a data key');
  const where = { secret: 'sec_vector', version: 1, path: 'r.3.1', key: 'person:wife' };
  return {
    leaf_key: { prf_output: '11'.repeat(32), context: 'leaf', secret_key: bytesToHex(recipient.secretKey), public_key: bytesToHex(recipient.publicKey) },
    seal: { recipient_public_key: bytesToHex(recipient.publicKey), ephemeral_secret_key: bytesToHex(ephemeral), info: bytesToHex(info), aad: bytesToHex(aad), plaintext: bytesToHex(plaintext), sealed: bytesToHex(seal(recipient.publicKey, plaintext, { info, aad, ephemeralSecretKey: ephemeral })) },
    // Wrapping uses fresh randomness, so this vector is checked by opening, not by bytes.
    wrapped_share: { where, share: hex(sequence(6, 1)[0]), recipient_secret_key: bytesToHex(recipient.secretKey), wrapped: bytesToHex(wrapShare(recipient.publicKey, sequence(6, 1)[0], where)) },
  };
}

function auditVectors() {
  const events = [
    { at: '2026-12-07T16:00:00Z', kind: 'request.opened', body: { request: 'req_1', purpose: 'Pay the property tax' } },
    { at: '2026-12-07T16:05:00Z', kind: 'approval.received', body: { request: 'req_1', person: 'wife', answer: 'approve' } },
    { at: '2026-12-07T16:30:00Z', kind: 'share.released', body: { request: 'req_1', holder: 'vault' } },
  ];
  const entries = [];
  for (const event of events) entries.push(appendEntry(entries.at(-1) || null, event));
  // Runs a checker must accept or refuse, with the head a client remembered.
  const [a, b, c] = entries;
  const runs = [
    ['the whole chain', entries],
    ['a later run extending a remembered head', [b, c], { seq: a.seq, hash: a.hash }],
    ['a run containing the remembered head', entries, { seq: b.seq, hash: b.hash }],
    ['an edited body', [a, { ...b, body: { ...b.body, answer: 'deny' } }, c]],
    ['an entry left out', [a, c]],
    ['a rewritten history', [b, c], { seq: a.seq, hash: 'ff'.repeat(32) }],
    ['time going backwards', (() => { const x = appendEntry(null, events[0]); return [x, appendEntry(x, { ...events[1], at: '2026-12-07T15:00:00Z' })]; })()],
    ['a first entry not after genesis', [{ ...a, prev: '11'.repeat(32) }]],
  ];
  return {
    entries,
    checks: runs.map(([name, run, known]) => {
      const result = verifyChain(run, known ? { known } : {});
      return { name, entries: run, ...(known ? { known } : {}), ok: result.ok, ...(result.ok ? { head: result.head ? { seq: result.head.seq, hash: result.head.hash } : null } : { index: result.index }) };
    }),
  };
}

function changeVectors() {
  const two = P({ all: people('me', 'wife') });
  const three = P({ all: people('me', 'wife', 'brother') });
  const timed = P(two.require, { time: WEEKDAYS });
  const withTime = (fields) => P(two.require, { time: { ...WEEKDAYS, ...fields } });
  const anchored = { strength: 'witnessed', anchor: 'house', who: 'requester' };
  const withPlace = (place) => P(two.require, { place });
  const weak = { strength: 'weak', who: 'requester', weak: { radius_m: 100, cells: ['a'.repeat(32)] } };
  const limited = P(two.require, { rate: { max: 1, per_days: 30 } });
  const liveness = { person: 'me', after_days: 30 };
  const watched = P(two.require, { liveness });
  const cases = [
    ['add an approver', two, three],
    ['remove an approver', three, two],
    ['lower a threshold', P({ threshold: 3, of: people('a', 'b', 'c') }), P({ threshold: 2, of: people('a', 'b', 'c') })],
    ['require a specific factor', two, P({ all: [{ person: 'me', factors: { authenticator: 'phone' } }, { person: 'wife' }] })],
    ['narrow a window', timed, withTime({ windows: [{ days: ['mon'], from: '10:00', to: '12:00' }] })],
    ['remove a time condition', timed, two],
    ['replace the time witness', timed, withTime({ witness: 'other-clock' })],
    ['change the time zone', timed, withTime({ tz: 'America/New_York' })],
    ['close an additional date', timed, withTime({ exceptions: [{ date: '2026-12-25', closed: true }] })],
    ['stop checking approval times', timed, withTime({ applies_to: 'release' })],
    ['add an earliest use', timed, withTime({ not_before: '2027-01-01T00:00:00Z' })],
    ['extend the validity period', withTime({ not_after: '2027-01-01T00:00:00Z' }), withTime({ not_after: '2027-02-01T00:00:00Z' })],
    ['require a place', two, withPlace(anchored)],
    ['require everyone to be present', withPlace(anchored), withPlace({ ...anchored, who: 'everyone' })],
    ['replace the anchor', withPlace(anchored), withPlace({ ...anchored, anchor: 'other-house' })],
    ['replace the anchor with weak location evidence', withPlace(anchored), withPlace(weak)],
    ['require the anchor to see and hear the phone', withPlace(anchored), withPlace({ ...anchored, strength: 'sensed' })],
    ['stop requiring the anchor to see and hear the phone', withPlace({ ...anchored, strength: 'sensed' }), withPlace(anchored)],
    ['see and hear at another anchor', withPlace(anchored), withPlace({ ...anchored, strength: 'sensed', anchor: 'other-house' })],
    ['accept a less precise phone location', withPlace(weak), withPlace({ ...weak, weak: { ...weak.weak, radius_m: 200 } })],
    ['shorten a wait', P(two.require, { wait: { min_seconds: DAY_SECONDS } }), P(two.require, { wait: { min_seconds: HOUR_SECONDS } })],
    ['take away wait vetoes', two, P(two.require, { wait: { veto: 'none' } })],
    ['remove the rate limit', limited, two],
    ['allow more uses per interval', limited, P(two.require, { rate: { max: 2, per_days: 30 } })],
    ['shorten the rate interval', limited, P(two.require, { rate: { max: 1, per_days: 7 } })],
    ['change who must check in', watched, P(two.require, { liveness: { ...liveness, person: 'wife' } })],
    ['fire the dead man’s switch sooner', watched, P(two.require, { liveness: { ...liveness, after_days: 10 } })],
    ['make the purpose optional', two, P(two.require, { purpose: 'optional' })],
    ['allow requester approval', two, P(two.require, { self_approval: true })],
    ['unchanged procedure', two, two],
    ['rename the procedure id', two, { ...two, id: 'new-id' }],
    ['relabel', two, { ...two, label: 'Everyday' }],
  ];
  return cases.map(([name, before, after]) => {
    const result = classifyChange(before, after);
    return { name, before, after, class: result.class, removed_people: result.removed_people, added_people: result.added_people };
  });
}

function evaluateVectors() {
  const evidence = {
    now: '2026-12-07T16:30:00Z',
    opened_at: '2026-12-07T16:00:00Z',
    requester: 'me',
    purpose: 'Pay the property tax',
    approvals: ['me', 'wife', 'brother'].map((person, i) => ({ person, answer: 'approve', at: `2026-12-07T16:0${i + 1}:00Z` })),
    place: { anchor: true },
  };
  const cases = [
    ['all conditions hold', OWNER, evidence],
    ['after hours (DST-aware)', OWNER, { ...evidence, now: '2026-12-07T23:30:00Z' }],
    ['brother denies', OWNER, { ...evidence, approvals: [...evidence.approvals, { person: 'brother', answer: 'deny', at: '2026-12-07T16:20:00Z' }] }],
    ['no anchor proof', OWNER, { ...evidence, place: {} }],
    ['within the minimum wait', { ...OWNER, wait: { min_seconds: DAY_SECONDS } }, evidence],
    ...moreEvaluateCases(evidence),
  ];
  return cases.map(([name, procedure, ev]) => {
    if (validateProcedure(procedure).length) throw new Error(`vector ${name}: the procedure is not valid`);
    const result = evaluateRequest(procedure, ev);
    return { name, procedure, evidence: ev, ok: result.ok, failures: result.failures.map((f) => ({ requirement: f.requirement, code: f.code })) };
  });
}

/** More cases, so that a second implementation is checked on every condition (R8.7, task PL4). */
function moreEvaluateCases(evidence) {
  const two = { threshold: 2, of: people('me', 'wife', 'brother') };
  const plain = { ...evidence, place: undefined };
  const at = (person, time, answer = 'approve') => ({ person, answer, at: time });
  // A weak place is salted cells (spec/procedure.md §3.1): the evidence is each person's cell.
  const def = placeDefinition({ lat_e6: 41878100, lon_e6: -87629800, radius_m: 200 }, { salt: 'ab'.repeat(32) });
  const near = weakPlace(def);
  const here = cellAt(def, { lat: 41.8789, lon: -87.6299 });
  const away = cellAt(def, { lat: 41.9, lon: -87.6299 });
  return [
    ["the requester's own approval does not count", P(two), { ...plain, approvals: [at('me', '2026-12-07T16:01:00Z'), at('wife', '2026-12-07T16:02:00Z')] }],
    ["the requester's own approval counts when allowed", P(two, { self_approval: true }), { ...plain, approvals: [at('me', '2026-12-07T16:01:00Z'), at('wife', '2026-12-07T16:02:00Z')] }],
    ['an approval outside the window does not count', P(two, { time: WEEKDAYS }), { ...plain, approvals: [at('wife', '2026-12-07T03:00:00Z'), at('brother', '2026-12-07T16:02:00Z')], opened_at: '2026-12-07T02:00:00Z' }],
    ['the window applies to the release only', P(two, { time: { ...WEEKDAYS, applies_to: 'release' } }), { ...plain, approvals: [at('wife', '2026-12-07T03:00:00Z'), at('brother', '2026-12-07T16:02:00Z')], opened_at: '2026-12-07T02:00:00Z' }],
    ['a closed date', P(two, { time: { ...WEEKDAYS, applies_to: 'release', exceptions: [{ date: '2026-12-07', closed: true }] } }), { ...plain, approvals: [at('wife', '2026-12-07T16:01:00Z'), at('brother', '2026-12-07T16:02:00Z')] }],
    ['before not_before', P(two, { time: { witness: 'clock', tz: 'Etc/UTC', not_before: '2027-01-01T00:00:00Z' } }), { ...plain, approvals: [at('wife', '2026-12-07T16:01:00Z'), at('brother', '2026-12-07T16:02:00Z')] }],
    ['after not_after', P(two, { time: { witness: 'clock', tz: 'America/New_York', not_after: '2026-12-07T16:15:00Z', applies_to: 'release' } }), { ...plain, approvals: [at('wife', '2026-12-07T16:01:00Z'), at('brother', '2026-12-07T16:02:00Z')] }],
    ['an answer after now is ignored', P(two), { ...plain, approvals: [at('wife', '2026-12-07T16:01:00Z'), at('brother', '2026-12-07T17:00:00Z')] }],
    ['a later answer replaces an earlier one', P(two), { ...plain, approvals: [at('wife', '2026-12-07T16:01:00Z'), at('brother', '2026-12-07T16:02:00Z'), at('brother', '2026-12-07T16:03:00Z', 'deny')] }],
    ['rate limited', P(two, { rate: { max: 1, per_days: 30 } }), { ...plain, approvals: [at('wife', '2026-12-07T16:01:00Z'), at('brother', '2026-12-07T16:02:00Z')], uses: ['2026-11-27T12:00:00Z'] }],
    ['rate allows after the period', P(two, { rate: { max: 1, per_days: 30 } }), { ...plain, approvals: [at('wife', '2026-12-07T16:01:00Z'), at('brother', '2026-12-07T16:02:00Z')], uses: ['2026-10-27T12:00:00Z'] }],
    ["a dead man's switch that has not fired", P({ person: 'wife' }, { liveness: { person: 'me', after_days: 30 } }), { ...plain, approvals: [at('wife', '2026-12-07T16:01:00Z')], last_seen: { me: '2026-11-20T00:00:00Z' } }],
    ["a dead man's switch that has fired", P({ person: 'wife' }, { liveness: { person: 'me', after_days: 30 } }), { ...plain, approvals: [at('wife', '2026-12-07T16:01:00Z')], last_seen: { me: '2026-10-20T00:00:00Z' } }],
    ['no check-in record', P({ person: 'wife' }, { liveness: { person: 'me', after_days: 30 } }), { ...plain, approvals: [at('wife', '2026-12-07T16:01:00Z')] }],
    ['near the place, by weak evidence', P(two, { place: { strength: 'weak', who: 'requester', weak: near } }), { ...plain, approvals: [at('wife', '2026-12-07T16:01:00Z'), at('brother', '2026-12-07T16:02:00Z')], place: { cells: { me: here } } }],
    ['an approver away from the place', P(two, { place: { strength: 'weak', who: 'each_approver', weak: near } }), { ...plain, approvals: [at('wife', '2026-12-07T16:01:00Z'), at('brother', '2026-12-07T16:02:00Z')], place: { cells: { wife: here, brother: away } } }],
    ['one person with two authenticators', P({ any: [{ threshold: 2, of: people('a', 'b', 'c') }, { person: 'd', factors: { all: [{ authenticator: 'phone' }, { authenticator: 'key' }] } }] }), { ...plain, requester: 'x', approvals: [at('d', '2026-12-07T16:01:00Z')] }],
    ['nested groups not yet satisfied', P({ all: [{ any: people('a', 'b') }, { any: people('c', 'd') }] }), { ...plain, requester: 'x', approvals: [at('a', '2026-12-07T16:01:00Z'), at('b', '2026-12-07T16:02:00Z')] }],
    ['nested groups satisfied', P({ all: [{ any: people('a', 'b') }, { any: people('c', 'd') }] }), { ...plain, requester: 'x', approvals: [at('b', '2026-12-07T16:01:00Z'), at('d', '2026-12-07T16:02:00Z')] }],
    ['no purpose', P(two), { ...plain, purpose: '  ', approvals: [at('wife', '2026-12-07T16:01:00Z'), at('brother', '2026-12-07T16:02:00Z')] }],
    ['no purpose, and none needed', P(two, { purpose: 'optional' }), { ...plain, purpose: '', approvals: [at('wife', '2026-12-07T16:01:00Z'), at('brother', '2026-12-07T16:02:00Z')] }],
    ['vetoed during the wait', P(two, { wait: { min_seconds: 600 } }), { ...plain, approvals: [at('wife', '2026-12-07T16:01:00Z'), at('brother', '2026-12-07T16:02:00Z')], vetoes: [{ person: 'me', at: '2026-12-07T16:05:00Z' }] }],
    ['a veto where vetoes are off', P(two, { wait: { min_seconds: 600, veto: 'none' } }), { ...plain, approvals: [at('wife', '2026-12-07T16:01:00Z'), at('brother', '2026-12-07T16:02:00Z')], vetoes: [{ person: 'me', at: '2026-12-07T16:05:00Z' }] }],
  ];
}

const REQUEST = {
  format: 'notjustme-request/1', secret: 'sec_vector', procedure_version: 1, kind: 'reveal', purpose: 'Pay the property tax',
  requester: 'kid', requester_device: 'dev_kid', ephemeral_key: `04${'ab'.repeat(64)}`, opened_at: 1796570000, nonce: 'vector',
};

function statementVectors() {
  const digest = requestDigest(REQUEST);
  const answer = { typ: 'notjustme-answer/1', aud: 'notjustme.us', request: digest, iat: 1796570100, jti: 'j1', device: 'dev_wife', person: 'wife', answer: 'approve' };
  const context = { digest, audience: 'notjustme.us', now: 1796570110 };
  const cases = [
    ['valid answer', answer],
    ['other request', { ...answer, request: requestDigest({ ...REQUEST, nonce: 'other' }) }],
    ['stale', { ...answer, iat: 1796570110 - 301 }],
    ['wrong audience', { ...answer, aud: 'staging.notjustme.us' }],
    ['unknown answer', { ...answer, answer: 'maybe' }],
    ['veto', { typ: 'notjustme-veto/1', aud: 'notjustme.us', request: digest, iat: 1796570100, jti: 'j2', device: 'dev_bro', person: 'brother' }],
  ];
  return {
    request: REQUEST,
    request_problems: validateRequest(REQUEST),
    digest,
    matching_number: matchingNumber(digest),
    context,
    cases: cases.map(([name, payload]) => ({ name, payload, result: checkStatement(payload, context) })),
  };
}

function requestVectors() {
  const procedure = P({ threshold: 2, of: people('me', 'wife', 'brother') }, { wait: { min_seconds: HOUR_SECONDS } });
  const s = (typ, person, t, extra = {}) => ({ typ, person, iat: REQUEST.opened_at + t, ...extra });
  const yes = (person, t) => s('notjustme-answer/1', person, t, { answer: 'approve' });
  const no = (person, t) => s('notjustme-answer/1', person, t, { answer: 'deny' });
  const cases = [
    ['waiting for approvals', [yes('me', 10)], 4000],
    ['approved but within the wait', [yes('me', 10), yes('wife', 20)], 600],
    ['ready after the wait', [yes('me', 10), yes('wife', 20)], 4000],
    ['withdrawn', [yes('me', 10), yes('wife', 20), s('notjustme-withdraw/1', 'wife', 30)], 4000],
    ['denied', [no('me', 10), no('brother', 20)], 4000],
    ['vetoed', [yes('me', 10), yes('wife', 20), s('notjustme-veto/1', 'brother', 30)], 4000],
    ['expired', [yes('me', 10)], HOUR_SECONDS + 72 * HOUR_SECONDS],
    ['a withdrawal, then a new approval', [yes('me', 10), s('notjustme-withdraw/1', 'me', 20), yes('me', 30), yes('wife', 40)], 4000],
    ['denied by one, approved by two', [no('brother', 10), yes('me', 20), yes('wife', 30)], 4000],
    ['the requester cannot approve their own request', [yes('kid', 10), yes('me', 20)], 4000],
  ];
  return cases.map(([name, statements, after]) => {
    const now = REQUEST.opened_at + after;
    const result = requestState({ procedure, request: REQUEST, statements, now });
    return { name, procedure, request: REQUEST, statements, now, state: result.state, expires_at: result.expires_at, failures: result.failures.map((f) => ({ requirement: f.requirement, code: f.code })) };
  });
}

/** Every vector file: name -> content. */
export function buildVectors() {
  return {
    'procedure.json': { format: 'notjustme-vectors/1', spec: 'spec/procedure.md', cases: procedureVectors() },
    'sharing.json': { format: 'notjustme-vectors/1', spec: 'spec/sharing.md', note: 'Field elements are 32-byte big-endian hex. "random" lists the values the dealer draws, in order.', cases: sharingVectors() },
    'keys.json': { format: 'notjustme-vectors/1', spec: 'spec/keys.md', ...hpkeVectors() },
    'audit.json': { format: 'notjustme-vectors/1', spec: 'packages/core/src/audit.js', ...auditVectors() },
    'changes.json': { format: 'notjustme-vectors/1', spec: 'spec/changes.md', cases: changeVectors() },
    'evaluate.json': { format: 'notjustme-vectors/1', spec: 'packages/core/src/evaluate.js', cases: evaluateVectors() },
    'statements.json': { format: 'notjustme-vectors/1', spec: 'spec/statements.md', ...statementVectors() },
    'requests.json': { format: 'notjustme-vectors/1', spec: 'spec/requests.md', cases: requestVectors() },
  };
}

function main(argv) {
  const vectors = buildVectors();
  let stale = 0;
  for (const [name, content] of Object.entries(vectors)) {
    const path = `spec/vectors/${name}`;
    const text = `${JSON.stringify(content, null, 2)}\n`;
    if (argv.includes('--check')) {
      let current = '';
      try {
        current = readFileSync(path, 'utf8');
      } catch {
        // Missing counts as stale.
      }
      // keys.json holds one value sealed with fresh randomness; compare it without that field.
      const strip = (t) => (name === 'keys.json' ? t.replace(/"wrapped": "[0-9a-f]+"/, '') : t);
      if (strip(current) !== strip(text)) {
        console.error(`✗ ${path} differs from what packages/core computes`);
        stale++;
      }
    } else writeFileSync(path, text);
  }
  if (stale) return 1;
  console.log(argv.includes('--check') ? '✓ vectors are current' : `Wrote ${Object.keys(vectors).length} vector files to spec/vectors/.`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) process.exitCode = main(process.argv.slice(2));
