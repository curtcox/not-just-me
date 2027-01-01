/** Request operations of a secret record. */
import { bytesToHex } from '@noble/hashes/utils.js';
import {
  SECOND_MS, describeProcedure, checkStatement, matchingNumber, requestDigest, validateRequest, FINAL,
  requestState, digestOf, PLACE_PROOF, SENSED, WHEREABOUTS,
} from '../../packages/core/index.js';
import { check } from './errors.js';
import { duressView, withDuress } from './duress.js';
import { checkHandoff, HANDOFF_WAITS } from './handoff.js';
import { checkContributions, checkProposal, judging, proposalView, reshares } from './changes.js';
import { checkSeals, needsSeals } from './places.js';
import { KINDS_BY_TYPE, inPlace, keptByWitness, signingView } from './in-place.js';
import { actorOf, holderOf, visibleHolder } from './visibility.js';
import { groupOf } from './util.js';
import { checkPossession } from './health.js';
import { applyReceipt } from './witnessing.js';
import { gateView, scheduleGate } from './gate-requests.js';
import { acceptProof, proofsView, seenAt } from './place-proofs.js';

const HEX = /^[0-9a-f]+$/;
/** Open requests one person may have on one secret at a time (prompt fatigue, R3.10). */
export const MAX_OPEN_REQUESTS = 2;

/**
 * Opens a request (spec/statements.md §1).
 * @param {import('./secret.js').SecretRecord} record
 * @param {string} account
 * @param {string} device the requesting DBA device
 * @param {{kind: string, purpose: string, ephemeral_key: string, proposal?: any}} input proposal: the procedure a change proposes
 * @param {{requested_by?: string}} [attribution] the origin from the verified opening credential (K2)
 */
export async function open(record, account, device, input, attribution) {
  const { kind, purpose, ephemeral_key, proposal } = input;
  const meta = await record.meta();
  const me = actorOf(record, meta, account);
  check(meta.status === 'active', 'not_active', 'The secret has no version yet');
  const allowed = KINDS_BY_TYPE[meta.type || 'value'];
  check(allowed.includes(kind), 'bad_kind', `Requests for this secret may ${allowed.join(', ')}`);
  const current = await record.version(meta.version);
  const document = kind === 'decrypt' && input.document ? await record.store.readDocument(input.document) : null;
  check(!input.document || (document && !document.deleted_at && document.key.e === input.target), 'no_document', 'No such document, or it was not encrypted to this key');
  check(!['rotate', 'destroy'].includes(kind) || !current.procedure.time, 'witness_unsupported', 'Rotating or destroying a secret kept by a time witness arrives later');
  let proposed = null;
  let handoff = null;
  if (kind === 'change') {
    // One change at a time, so concurrent changes cannot combine into something nobody approved (R7.8).
    for (const r of await record.store.requests()) {
      if (r.request.kind === 'change' && !FINAL.includes((await record.stateOf(meta, r)).state)) check(false, 'change_pending', 'Another change is pending; it must end first');
    }
    handoff = input.handoff ? checkHandoff({ meta, current: current.procedure, proposed: proposal, handoff: input.handoff, me, now: record.context.now() }) : null;
    proposed = checkProposal({ meta, current: current.procedure, proposed: proposal, witnesses: record.context.witness.list().map((w) => w.id), waits: handoff ? HANDOFF_WAITS : undefined });
    check(!inPlace(meta) || !keptByWitness(proposed.procedure), 'witness_unsupported', 'A key used in place cannot be kept by a time witness or an anchor yet');
    // A new weak place comes sealed to the custodians, to be kept once the change applies (R5.4).
    if (needsSeals(meta, proposed.procedure)) proposed.place_seals = checkSeals(input.place_seals);
  }
  let open = 0;
  for (const r of await record.store.requests()) {
    if (r.request.requester === me && !FINAL.includes((await record.stateOf(meta, r)).state)) open++;
  }
  check(open < MAX_OPEN_REQUESTS, 'too_many_requests', `You already have ${open} open requests for this secret; finish or cancel one first`);
  let request = {
    format: 'notjustme-request/1', secret: meta.id, procedure_version: meta.version, kind, purpose: typeof purpose === 'string' ? purpose.trim() : purpose,
    requester: me, requester_device: device, ephemeral_key, opened_at: Math.floor(record.context.now() / SECOND_MS), nonce: bytesToHex(crypto.getRandomValues(new Uint8Array(16))),
    ...(proposed ? { proposal: digestOf(proposed.procedure) } : {}), ...(handoff ? { handoff } : {}),
    ...(['decrypt', 'sign'].includes(kind) ? { target: input.target } : {}), ...(document ? { document: input.document } : {}),
  };
  const problems = validateRequest(request);
  check(!problems.length, 'bad_request', 'The request is not valid', { problems });
  // With a time witness, the witness's clock fixes when the request opened (spec/witness.md §2).
  const { time } = current.procedure;
  let receipt = null;
  if (time) {
    const { opened_at: _ignored, ...partial } = request;
    receipt = await record.context.witness.receipt(time.witness, meta.id, partial, proposed?.procedure);
    request = applyReceipt(request, receipt, time.witness, (await record.context.witness.keys(time.witness)).sign_key);
  }
  const digest = requestDigest(request);
  // Vault attribution stays beside the protocol request and is recorded in its audit entry.
  await record.store.saveRequest(digest, { ...attribution, request, digest, receipt, proposal: proposed, statements: [], releases: {}, released_at: null, cancelled_at: null });
  await record.log(meta, 'request.opened', { ...attribution, digest, requester: me, kind, purpose: request.purpose, version: meta.version, ...(proposed ? { proposal: request.proposal, class: proposed.class, wait_seconds: proposed.wait_seconds, removed: proposed.removed_people } : {}) });
  await record.store.saveMeta(meta);
  return record.requestView(account, digest);
}

export async function loadRequest(record, digest) {
  const r = await record.store.readRequest(digest);
  check(r, 'not_found', 'No such request');
  return r;
}

export async function stateOf(record, meta, r) {
  const v = await record.version(r.request.procedure_version);
  const uses = meta.uses.map((u) => u.at);
  // A check-in, or the secret's creation, is a sign of life (task W3).
  const last_seen = Object.fromEntries(Object.keys(meta.custodians).map((p) => [p, meta.checkins?.[p] || meta.created_at]));
  // The anchor proves presence by releasing its share, or for a change by contributing it (L2).
  const placeHolder = `place:${v.procedure.place?.anchor}`;
  const anchored = Object.values(r.releases).some((x) => x.holder === placeHolder) || v.shares.some((s) => s.holder === placeHolder && r.contributed?.[s.path]);
  const now = Math.floor(record.context.now() / SECOND_MS);
  const judged = judging(v.procedure, r, r.statements.map((s) => s.payload));
  const names = Object.fromEntries(Object.entries(meta.custodians).map(([id, c]) => [id, c.name]));
  const result = requestState({ procedure: judged.procedure, request: r.request, statements: judged.statements, place: { anchor: anchored, ...seenAt(meta, r, now) }, now, uses, released: !!r.released_at, cancelled: !!r.cancelled_at, last_seen, names });
  // A duress answer holds the request and lets the people it alerted stop it (src/vault/duress.js).
  return { ...withDuress(result, r, record.context.now(), names), version: v };
}

/** The secret's requests, newest first, with their states: how approvers find what waits for them. */
export async function listRequests(record, account) {
  const meta = await record.meta();
  const me = record.personOf(meta, account);
  const out = [];
  for (const r of await record.store.requests()) {
    const { state, expires_at } = await record.stateOf(meta, r);
    const mine = r.statements.filter((s) => s.payload.person === me && s.payload.typ === 'notjustme-answer/1').at(-1);
    out.push({ digest: r.digest, requester: r.request.requester, kind: r.request.kind, purpose: r.request.purpose, opened_at: r.request.opened_at, state, expires_at, my_answer: mine?.payload.answer || null });
  }
  return out.sort((a, b) => b.opened_at - a.opened_at);
}

/** What a custodian sees of a request (R3.5): who asks, what for, the answers so far, the state. */
export async function requestView(record, account, digest, auth) {
  const meta = await record.meta();
  const me = record.personOf(meta, account);
  const r = await record.loadRequest(digest);
  const { state, failures, approved, expires_at, version } = await record.stateOf(meta, r);
  const names = Object.fromEntries(Object.entries(meta.custodians).map(([id, c]) => [id, c.name]));
  const own = visibleHolder(meta, me, auth);
  return {
    request: r.request, digest, matching_number: matchingNumber(digest), state, expires_at, approved, witness: r.receipt ? { id: version.procedure.time.witness, opened_at: r.receipt.opened_at } : null,
    ...(r.requested_by ? { requested_by: r.requested_by } : {}), ...gateView(r.gate),
    failures: failures.map(({ requirement, code, message }) => ({ requirement, code, message })),
    answers: r.statements.filter((s) => s.payload.person).map((s) => ({ typ: s.payload.typ, person: s.payload.person, answer: s.payload.answer, at: s.payload.iat, ...(s.payload.typ === 'notjustme-presence/1' ? { anchor: s.payload.anchor, code: s.payload.code, via: s.payload.via || 'typed', jti: s.payload.jti } : {}), ...sensedView(meta, account, s) })),
    released_by: Object.values(r.releases).map((x) => x.holder).filter((h, i, all) => all.indexOf(h) === i),
    ...proofsView(meta, r, version.procedure.place, Math.floor(record.context.now() / SECOND_MS)),
    description: describeProcedure(version.procedure, names),
    proposal: proposalView(r.proposal, names), ...(version.gate ? { procedure_gate: version.gate } : {}),
    commitments: version.commitments || null, fingerprint: version.fingerprint || null, reshare: reshares(version, r), contributed_by: Object.keys(r.contributed || {}), proven: Object.keys(r.proven || {}), drill: r.drill || null,
    signing: signingView(r, own), duress: duressView(r, me), me, my_shares: version.shares.filter((s) => (s.holder === own || (s.holder.startsWith('place:') && meta.anchors?.[s.holder.slice(6)]?.account === account)) && !meta.disabled_keys?.includes(s.key_id)),
  };
}

/** An answer to an anchor's challenge, whole, for the account whose anchor checks it. */
function sensedView(meta, account, { payload, statement: jws }) {
  return payload.typ === SENSED && meta.anchors?.[payload.anchor]?.account === account ? { anchor: payload.anchor, nonce: payload.nonce, jti: payload.jti, jws } : {};
}

/** Statements kept beside the request, not among those that people are judged by. */
const KEPT_APART = ['notjustme-contribution/1', PLACE_PROOF];

/** Whether the caller may use a holder's shares: their own, or those of an anchor on its own device. */
function holds(meta, wanted, { holder, account, device }) {
  const anchor = wanted?.startsWith('place:') ? meta.anchors?.[wanted.slice(6)] : null;
  return wanted === holder || (anchor?.account === account && anchor.device === device);
}

function checkAnswer(payload, { me, holder, requestedBy, device }) {
  check(payload.person === me, 'not_you', 'A statement must be in your own name (R3.2)');
  check(!holder.startsWith('agent:') || !WHEREABOUTS.includes(payload.typ), 'forbidden', 'Only people can confirm presence');
  if (payload.typ === 'notjustme-answer/1') check(device !== requestedBy, 'requester_device', "An answer cannot come from the requester's device (R3.4)");
}

/**
 * Accepts a statement already authenticated by the router: the call's DBA-Statement header signs
 * it (src/auth.js signsStatement). Checks everything else itself (D3).
 * @param {import('./secret.js').SecretRecord} record
 * @param {string} account
 * @param {{device: string, deviceKey: string, credential: string, statement: string}} auth
 * @param {string} digest
 * @param {any} payload
 */
export async function statement(record, account, auth, digest, payload, { duress = false } = {}) {
  const meta = await record.meta();
  const me = actorOf(record, meta, account, auth);
  const holder = holderOf(meta, me);
  const r = await record.loadRequest(digest);
  const { state, version } = await record.stateOf(meta, r);
  check(!FINAL.includes(state), 'request_closed', `The request is ${state}`);
  const seen = new Set([...r.statements.map((s) => s.payload.jti), ...Object.values(r.contributed || {}), ...(r.proofs || []).map((p) => p.payload.jti)]);
  const result = checkStatement(payload, { digest, audience: record.context.audience, now: Math.floor(record.context.now() / SECOND_MS), seen });
  check(result.ok, 'bad_statement', result.reason);
  check(payload.device === auth.device, 'bad_statement', 'The statement names another device');
  if (payload.typ === 'notjustme-release/1') {
    // Shares go to the requester only for a reveal or a decryption; a change is re-shared (L2).
    check(['reveal', 'decrypt'].includes(r.request.kind), 'no_release', `Nothing is released for a ${r.request.kind} request`);
    check(holds(meta, payload.holder, { holder, account, device: auth.device }), 'not_your_share', 'You can release only your own shares');
    const mine = new Set(version.shares.filter((s) => s.holder === payload.holder).map((s) => s.path));
    const paths = Object.keys(payload.wrapped || {});
    check(paths.length && paths.every((p) => mine.has(p) && HEX.test(payload.wrapped[p]) && payload.wrapped[p].length < 512), 'bad_release', 'wrapped must map your leaf paths to hex');
    for (const p of paths) r.releases[p] = { holder: payload.holder, wrapped: payload.wrapped[p] };
  } else if (payload.typ.startsWith('notjustme-sign-')) {
    check(payload.holder === holder, 'not_your_share', 'You can sign only with your own shares');
    record.signStatement(meta, r, version, payload, digest);
  } else if (payload.typ === 'notjustme-possession/1') {
    check(payload.holder === holder, 'not_your_share', 'You can prove only your own shares');
    for (const p of checkPossession({ r, version, holder: payload.holder, payload, digest, group: groupOf(meta) })) (r.proven ||= {})[p] = payload.holder;
    (meta.health ||= {})[payload.holder] = new Date(record.context.now()).toISOString();
  } else if (payload.typ === 'notjustme-contribution/1') {
    // Large, so each is kept on its own, with its evidence; it does not count towards judging.
    check(holds(meta, payload.holder, { holder, account, device: auth.device }), 'not_your_share', 'You can contribute only your own shares');
    for (const c of checkContributions({ r, version, holder: payload.holder, payload, group: groupOf(meta) })) {
      await record.store.saveContribution(digest, c.from, { holder: payload.holder, contribution: c, evidence: { payload, credential: auth.credential, statement: auth.statement } });
      (r.contributed ||= {})[c.from] = payload.jti;
    }
  } else if (payload.typ === PLACE_PROOF) {
    acceptProof({ meta, r, version, account, auth, payload });
  } else {
    checkAnswer(payload, { me, holder, requestedBy: r.request.requester_device, device: auth.device });
    if (duress && payload.typ === 'notjustme-answer/1' && payload.answer === 'approve') await record.markDuress(meta, r, me);
  }
  if (!KEPT_APART.includes(payload.typ)) r.statements.push({ payload, credential: auth.credential, statement: auth.statement });
  // Once approvals and nonce commitments allow it, the vault fixes the signing session (spec/inplace.md §3).
  if (r.request.kind === 'sign') await record.advanceSigning(meta, r, digest);
  await finishStatement(record, { meta, r, digest, payload, me, holder, auth });
  return record.requestView(account, digest, auth);
}

async function finishStatement(record, { meta, r, digest, payload, me, holder, auth }) {
  await record.store.saveRequest(digest, r);
  if (r.gate) await scheduleGate(record, digest);
  await record.log(meta, 'statement.accepted', { digest, typ: payload.typ, person: me, ...(holder.startsWith('agent:') ? { role: 'agent' } : {}), answer: payload.answer ?? null, device: auth.device, jti: payload.jti });
  await record.store.saveMeta(meta);
}

/**
 * Who should hear about a request event, as {person, account, name} (internal: called by the
 * router after the event, not by custodians).
 * @param {import('./secret.js').SecretRecord} record
 * @param {string} digest
 * @param {'opened' | 'ready' | 'closed' | 'released'} event
 */
export async function noticeTargets(record, digest, event) {
  const meta = await record.meta();
  const r = await record.loadRequest(digest);
  const all = Object.entries(meta.custodians).filter(([, c]) => c.account).map(([person, c]) => ({ person, account: c.account }));
  const requester = r.request.requester;
  const targets = event === 'duress' ? all.filter((t) => r.duress?.alert.includes(t.person)) : event === 'ready' || event === 'closed' ? all.filter((t) => t.person === requester) : all.filter((t) => t.person !== requester);
  const { procedure } = await record.version(r.request.procedure_version);
  const who = event === 'duress' ? r.duress.by : requester;
  return { label: meta.label, requester: meta.custodians[who]?.name || who, kind: r.request.kind, targets, watched: procedure.liveness?.person ?? null };
}

/**
 * Records what happened to notices about a request (R10.2): a failed delivery is shown, and never
 * counts as consent or as silence.
 * @param {import('./secret.js').SecretRecord} record
 * @param {string} digest
 * @param {{person: string, event: string, sent: number, failed: number, statuses: number[]}[]} results
 */
export async function recordNotices(record, digest, results) {
  const meta = await record.meta();
  for (const r of results) await record.log(meta, r.sent && !r.failed ? 'notice.delivered' : 'notice.failed', { digest, ...r });
  await record.store.saveMeta(meta);
}

/** The requester cancels an open request. */
export async function cancel(record, account, digest) {
  const meta = await record.meta();
  const me = record.personOf(meta, account);
  const r = await record.loadRequest(digest);
  check(r.request.requester === me, 'requester_only', 'Only the requester can cancel');
  const { state } = await record.stateOf(meta, r);
  check(!FINAL.includes(state), 'request_closed', `The request is ${state}`);
  r.cancelled_at = new Date(record.context.now()).toISOString();
  await record.store.saveRequest(digest, r);
  if (r.gate) await scheduleGate(record, digest);
  await record.log(meta, 'request.cancelled', { digest });
  await record.store.saveMeta(meta);
  return record.requestView(account, digest);
}
