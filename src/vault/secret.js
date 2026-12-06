/**
 * One secret's record (in a SecretDO): its custodians, its immutable versions (procedure, ciphertext,
 * wrapped shares), its requests and its audit chain. Every change goes through here, so the DO's
 * single-threaded execution makes each one atomic. The record holds the vault's one share only
 * wrapped to the vault's key (D2); `release` unwraps it for a request that is ready, and wraps it
 * again to the requester's ephemeral key.
 */
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { appendEntry } from '../../packages/core/src/audit.js';
import { describeProcedure, effectiveTree } from '../../packages/core/src/procedure.js';
import { coefficients, leaves } from '../../packages/core/src/sharing.js';
import { unwrapShare, wrapShare } from '../../packages/core/src/keys.js';
import { releaseKey } from '../../packages/core/src/vault-crypto.js';
import { checkDealing } from './dealing.js';
import { checkStatement, matchingNumber, requestDigest, validateRequest, KINDS } from '../../packages/core/src/statements.js';
import { FINAL, requestState } from '../../packages/core/src/requests.js';
import { check } from './errors.js';
import { pad, people } from './util.js';
import { checkContributions, checkProposal, judging, proposalView, reshares } from './changes.js';
import { applying } from './applying.js';
import { binding, checkFinalLoss, receivingKeys } from './bindings.js';
import { actorOf, ROLES, visibility } from './visibility.js';
import { checkPossession, drillResult, pathHealth } from './health.js';
import { digestOf } from '../../packages/core/src/witness-protocol.js';
import { applyReceipt, checkWitnessRelease, evidenceForWitness, versionEvidence } from './witnessing.js';

const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const HEX = /^[0-9a-f]+$/;
/** Open requests one person may have on one secret at a time (prompt fatigue, R3.10). */
export const MAX_OPEN_REQUESTS = 2;
const sha256Hex = async (text) => bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))));

/**
 * @typedef {{now: () => number, audience: string, vault: {key_id: string, public_key: string, secretKey: Uint8Array}, witness: ReturnType<typeof import('./witness-client.js').witnessClient>}} Context
 *   now in ms; the vault's HPKE key pair (spec/keys.md); the time witnesses it works with
 */

export class SecretRecord {
  /**
   * @param {{get: Function, put: Function, list: Function}} storage
   * @param {Context} context
   */
  constructor(storage, context) {
    this.storage = storage;
    this.context = context;
  }

  // ---- reading -----------------------------------------------------------------------------

  async meta() {
    const meta = await this.storage.get('meta');
    check(meta && !meta.purged_at, 404, 'not_found', 'No such secret');
    // Records end with the retention period after destruction (P8).
    if (meta.delete_after && this.context.now() >= Date.parse(meta.delete_after)) {
      await this.purge(meta);
      check(false, 404, 'not_found', 'No such secret');
    }
    return meta;
  }

  /** The caller's person id in this secret, or a 403/404. */
  personOf(meta, account) {
    const entry = Object.entries(meta.custodians).find(([, c]) => c.account === account);
    // Someone who is not a custodian learns nothing, not even that the secret exists.
    check(entry, 404, 'not_found', 'No such secret');
    return entry[0];
  }

  async version(n) {
    const v = await this.storage.get(`v:${pad(n, 6)}`);
    check(v, 404, 'no_version', `No version ${n}`);
    return v;
  }

  /** What a custodian sees of the secret (R2.7). */
  async view(account) {
    const meta = await this.meta();
    const me = this.personOf(meta, account);
    const current = meta.version ? await this.version(meta.version) : null;
    const names = Object.fromEntries(Object.entries(meta.custodians).map(([id, c]) => [id, c.name]));
    return {
      id: meta.id, label: meta.label, status: meta.status, owner: meta.owner === account, me, version: meta.version, head: meta.head,
      custodians: Object.entries(meta.custodians).map(([id, c]) => ({ id, name: c.name, joined: !!c.account, role: c.role || 'approver' })),
      checked_in_at: meta.checkins?.[me] || null,
      anchors: Object.entries(meta.anchors || {}).map(([id, a]) => ({ id, name: a.name, mine: a.account === account })),
      procedure: current?.procedure || null,
      description: current ? describeProcedure(current.procedure, names) : null,
      my_shares: current ? current.shares.filter((s) => s.holder === `person:${me}` && !meta.disabled_keys?.includes(s.key_id)) : [],
      health: current ? pathHealth(meta, current) : null,
    };
  }

  async audit(account, { after = -1 } = {}) {
    this.personOf(await this.meta(), account);
    return [...(await this.storage.list({ prefix: 'a:' })).values()].filter((e) => e.seq > after);
  }

  // ---- writing -----------------------------------------------------------------------------

  async log(meta, kind, body) {
    const entry = appendEntry(meta.head, { at: new Date(this.context.now()).toISOString(), kind, body });
    await this.storage.put(`a:${pad(entry.seq, 9)}`, entry);
    meta.head = { seq: entry.seq, hash: entry.hash };
  }

  /**
   * Creates the secret, with its creator as the first custodian.
   * @param {{id: string, account: string, person: string, name: string, label: string}} input
   */
  async create({ id, account, person, name, label }) {
    check(!(await this.storage.get('meta')), 409, 'exists', 'That secret already exists');
    check(ID.test(person || ''), 400, 'bad_person', 'Your id in this secret must be a lowercase id such as "me"');
    check(typeof label === 'string' && label.trim() && label.length <= 120, 400, 'bad_label', 'A label is 1–120 characters');
    const meta = { id, label: label.trim(), owner: account, status: 'draft', version: 0, head: null, created_at: new Date(this.context.now()).toISOString(), custodians: { [person]: { account, name, invite: null } }, uses: [] };
    await this.log(meta, 'secret.created', { label: meta.label, owner: person });
    await this.storage.put('meta', meta);
    return this.view(account);
  }

  /**
   * Invites a custodian. Returns the one-time code the owner passes on in person (no cold alerts).
   * @param {string} account the owner
   * @param {{person: string, name: string}} input
   */
  async invite(account, { person, name, role = 'approver' }) {
    const meta = await this.meta();
    check(meta.owner === account, 403, 'owner_only', 'Only the owner invites custodians');
    check(ROLES.includes(role), 400, 'bad_role', `role is one of ${ROLES.join(', ')}`);
    // Observers can join at any time: seeing is not a procedure change (R10.3).
    check(meta.status === 'draft' || role === 'observer', 409, 'not_draft', 'Approvers are added before the first version; afterwards, invite an observer');
    check(ID.test(person || '') && !meta.custodians[person], 400, 'bad_person', 'Choose a new lowercase id such as "wife"');
    check(typeof name === 'string' && name.trim() && name.length <= 80, 400, 'bad_name', 'A name is 1–80 characters');
    const code = bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
    meta.custodians[person] = { account: null, name: name.trim(), role, invite: await sha256Hex(code) };
    await this.log(meta, 'custodian.invited', { person, name: name.trim(), role });
    await this.storage.put('meta', meta);
    return { person, code };
  }

  /**
   * Accepts an invitation with its code: the account consents to be a custodian.
   * @param {string} account
   * @param {{code: string}} input
   */
  async accept(account, { code }) {
    const meta = await this.meta();
    check(!Object.values(meta.custodians).some((c) => c.account === account), 409, 'already_custodian', 'You are already a custodian of this secret');
    const hash = await sha256Hex(String(code || ''));
    const entry = Object.entries(meta.custodians).find(([, c]) => c.invite && c.invite === hash);
    check(entry, 404, 'not_found', 'That invitation is not valid');
    entry[1].account = account;
    entry[1].invite = null;
    await this.log(meta, 'custodian.joined', { person: entry[0] });
    await this.storage.put('meta', meta);
    return this.view(account);
  }

  /** The accounts of joined custodians, for collecting their keys before dealing. */
  async accounts(account) {
    const meta = await this.meta();
    this.personOf(meta, account);
    return Object.fromEntries(Object.entries(meta.custodians).filter(([, c]) => c.account).map(([id, c]) => [id, c.account]));
  }

  /**
   * Pairs an anchor: a device the owner keeps at a place (STATUS W2). The device signs in as the
   * owner, registers a key labelled `anchor-<id>`, and names itself here. It then receives the
   * place's share, and only it can release it.
   * @param {string} account the owner
   * @param {string} device the anchor's DBA device
   * @param {{anchor: string, name: string, key_id: string}} input
   * @param {any[]} ownKeys the owner's registered keys
   */
  async addAnchor(account, device, { anchor, name, key_id }, ownKeys) {
    const meta = await this.meta();
    check(meta.owner === account, 403, 'owner_only', 'Only the owner pairs an anchor');
    check(meta.status === 'draft', 409, 'not_draft', 'Anchors are paired before the first version; later, adding one is a procedure change (phase 4)');
    check(ID.test(anchor || '') && !meta.anchors?.[anchor], 400, 'bad_anchor', 'Choose a new lowercase id such as "parents"');
    check(typeof name === 'string' && name.trim() && name.length <= 80, 400, 'bad_name', 'A name is 1–80 characters');
    const key = ownKeys.find((k) => k.key_id === key_id);
    check(key && key.label === `anchor-${anchor}` && key.device === device, 400, 'bad_key', `Register a key labelled anchor-${anchor} from this device first`);
    meta.anchors = { ...meta.anchors, [anchor]: { name: name.trim(), account, device, key_id, public_key: key.public_key } };
    await this.log(meta, 'anchor.paired', { anchor, name: name.trim(), device });
    await this.storage.put('meta', meta);
    return this.view(account);
  }

  /**
   * A custodian says they are alive and well (STATUS W3). It resets any dead man's switch that
   * watches them, including for requests already open.
   * @param {string} account
   */
  async checkIn(account) {
    const meta = await this.meta();
    const me = actorOf(this, meta, account);
    meta.checkins = { ...meta.checkins, [me]: new Date(this.context.now()).toISOString() };
    await this.log(meta, 'custodian.checked_in', { person: me });
    await this.storage.put('meta', meta);
    return this.view(account);
  }

  /** The anchors' public keys, for dealing. */
  async anchorKeys(account) {
    const meta = await this.meta();
    this.personOf(meta, account);
    return Object.fromEntries(Object.entries(meta.anchors || {}).map(([id, a]) => [id, { key_id: a.key_id, public_key: a.public_key, label: `anchor-${id}` }]));
  }

  /** Checks a dealing (src/vault/dealing.js) against this secret and its previous version. */
  async checkDealing(meta, version, dealing, peopleKeys, rotation = false) {
    const { procedure } = dealing;
    const witnesses = procedure?.time?.witness ? { [procedure.time.witness]: await this.context.witness.keys(procedure.time.witness) } : {};
    const previous = version > 1 ? await this.version(version - 1) : null;
    const receiving = receivingKeys(peopleKeys, previous, this.context.now(), meta.key_announced);
    const keys = { vault: this.context.vault, people: receiving, witnesses, anchors: await this.anchorKeys(meta.owner) };
    const shares = checkDealing({ meta, version, dealing, keys, previous, people, rotation });
    checkFinalLoss(meta, procedure, receiving);
    return shares;
  }

  /**
   * Stores the first version of a draft secret, which makes it active.
   * @param {string} account the owner
   * @param {{procedure: any, ciphertext: {iv: string, ct: string}, shares: any[]}} dealing
   * @param {Record<string, any[]>} peopleKeys each joined custodian's registered keys
   * @param {{device: string, credential: string, proof_jws: string, url: string}} [auth] the call's DBA proof, for the version statement
   */
  async commitFirst(account, dealing, peopleKeys, auth) {
    const meta = await this.meta();
    check(meta.owner === account, 403, 'owner_only', 'Only the owner sets the first version');
    check(meta.status === 'draft', 409, 'not_draft', 'Procedure changes arrive in phase 4');
    return this.commit(meta, 1, dealing, peopleKeys, account, 'first', auth);
  }

  async commit(meta, version, dealing, peopleKeys, account, reason, auth, { rotation = false } = {}) {
    const shares = await this.checkDealing(meta, version, dealing, peopleKeys, rotation);
    const by = this.personOf(meta, account);
    const signed = versionEvidence({ meta, version, procedure: dealing.procedure, fingerprint: dealing.fingerprint, statement: dealing.statement, by, auth, audience: this.context.audience, now: Math.floor(this.context.now() / 1000) });
    // The witness must hold the version before it exists here, or its share could never be used.
    if (dealing.procedure.time) await this.context.witness.acceptVersion(dealing.procedure.time.witness, meta.id, signed);
    await this.storage.put(`v:${pad(version, 6)}`, { version, procedure: dealing.procedure, ciphertext: dealing.ciphertext, shares, commitments: dealing.commitments, fingerprint: dealing.fingerprint, statement: signed?.evidence || null, created_at: new Date(this.context.now()).toISOString(), created_by: by, reason });
    meta.version = version;
    meta.status = 'active';
    await this.log(meta, 'version.committed', { version, by, reason, people: people(dealing.procedure) });
    await this.storage.put('meta', meta);
    return this.view(account);
  }

  // ---- requests ----------------------------------------------------------------------------

  /**
   * Opens a request (spec/statements.md §1).
   * @param {string} account
   * @param {string} device the requesting DBA device
   * @param {{kind: string, purpose: string, ephemeral_key: string, proposal?: any}} input proposal: the procedure a change proposes
   */
  async open(account, device, { kind, purpose, ephemeral_key, proposal }) {
    const meta = await this.meta();
    const me = actorOf(this, meta, account);
    check(meta.status === 'active', 409, 'not_active', 'The secret has no version yet');
    check(KINDS.includes(kind) && ['reveal', 'drill', 'change', 'rotate', 'destroy'].includes(kind), 400, 'bad_kind', 'Requests may reveal, drill, change the procedure, rotate or destroy');
    const current = await this.version(meta.version);
    check(!['rotate', 'destroy'].includes(kind) || !current.procedure.time, 409, 'witness_unsupported', 'Rotating or destroying a secret kept by a time witness arrives later');
    let proposed = null;
    if (kind === 'change') {
      // One change at a time, so concurrent changes cannot combine into something nobody approved (R7.8).
      for (const r of (await this.storage.list({ prefix: 'r:' })).values()) {
        if (r.request.kind === 'change' && !FINAL.includes((await this.stateOf(meta, r)).state)) check(false, 409, 'change_pending', 'Another change is pending; it must end first');
      }
      proposed = checkProposal({ meta, current: current.procedure, proposed: proposal, witnesses: this.context.witness.list().map((w) => w.id) });
    }
    let open = 0;
    for (const r of (await this.storage.list({ prefix: 'r:' })).values()) {
      if (r.request.requester === me && !FINAL.includes((await this.stateOf(meta, r)).state)) open++;
    }
    check(open < MAX_OPEN_REQUESTS, 429, 'too_many_requests', `You already have ${open} open requests for this secret; finish or cancel one first`);
    let request = {
      format: 'notjustme-request/1', secret: meta.id, procedure_version: meta.version, kind, purpose: typeof purpose === 'string' ? purpose.trim() : purpose,
      requester: me, requester_device: device, ephemeral_key, opened_at: Math.floor(this.context.now() / 1000), nonce: bytesToHex(crypto.getRandomValues(new Uint8Array(16))),
      ...(proposed ? { proposal: digestOf(proposed.procedure) } : {}),
    };
    const problems = validateRequest(request);
    check(!problems.length, 400, 'bad_request', 'The request is not valid', { problems });
    // With a time witness, the witness's clock fixes when the request opened (spec/witness.md §2).
    const { time } = current.procedure;
    let receipt = null;
    if (time) {
      const { opened_at: _ignored, ...partial } = request;
      receipt = await this.context.witness.receipt(time.witness, meta.id, partial, proposed?.procedure);
      request = applyReceipt(request, receipt, time.witness, (await this.context.witness.keys(time.witness)).sign_key);
    }
    const digest = requestDigest(request);
    await this.storage.put(`r:${digest}`, { request, digest, receipt, proposal: proposed, statements: [], releases: {}, released_at: null, cancelled_at: null });
    await this.log(meta, 'request.opened', { digest, requester: me, kind, purpose: request.purpose, version: meta.version, ...(proposed ? { proposal: request.proposal, class: proposed.class, wait_seconds: proposed.wait_seconds, removed: proposed.removed_people } : {}) });
    await this.storage.put('meta', meta);
    return this.requestView(account, digest);
  }

  async loadRequest(digest) {
    const r = await this.storage.get(`r:${digest}`);
    check(r, 404, 'not_found', 'No such request');
    return r;
  }

  async stateOf(meta, r) {
    const v = await this.version(r.request.procedure_version);
    const uses = meta.uses.map((u) => u.at);
    // A check-in, or the secret's creation, is a sign of life (STATUS W3).
    const last_seen = Object.fromEntries(Object.keys(meta.custodians).map((p) => [p, meta.checkins?.[p] || meta.created_at]));
    const anchored = Object.values(r.releases).some((x) => x.holder === `place:${v.procedure.place?.anchor}`);
    const judged = judging(v.procedure, r, r.statements.map((s) => s.payload));
    const result = requestState({ procedure: judged.procedure, request: r.request, statements: judged.statements, place: { anchor: anchored }, now: Math.floor(this.context.now() / 1000), uses, released: !!r.released_at, cancelled: !!r.cancelled_at, last_seen, names: Object.fromEntries(Object.entries(meta.custodians).map(([id, c]) => [id, c.name])) });
    return { ...result, version: v };
  }

  /** The secret's requests, newest first, with their states: how approvers find what waits for them. */
  async listRequests(account) {
    const meta = await this.meta();
    const me = this.personOf(meta, account);
    const out = [];
    for (const r of (await this.storage.list({ prefix: 'r:' })).values()) {
      const { state, expires_at } = await this.stateOf(meta, r);
      const mine = r.statements.filter((s) => s.payload.person === me && s.payload.typ === 'notjustme-answer/1').at(-1);
      out.push({ digest: r.digest, requester: r.request.requester, kind: r.request.kind, purpose: r.request.purpose, opened_at: r.request.opened_at, state, expires_at, my_answer: mine?.payload.answer || null });
    }
    return out.sort((a, b) => b.opened_at - a.opened_at);
  }

  /** What a custodian sees of a request (R3.5): who asks, what for, the answers so far, the state. */
  async requestView(account, digest) {
    const meta = await this.meta();
    const me = this.personOf(meta, account);
    const r = await this.loadRequest(digest);
    const { state, failures, approved, expires_at, version } = await this.stateOf(meta, r);
    const names = Object.fromEntries(Object.entries(meta.custodians).map(([id, c]) => [id, c.name]));
    return {
      request: r.request, digest, matching_number: matchingNumber(digest), state, expires_at, approved, witness: r.receipt ? { id: version.procedure.time.witness, opened_at: r.receipt.opened_at } : null,
      failures: failures.map(({ requirement, code, message }) => ({ requirement, code, message })),
      answers: r.statements.filter((s) => s.payload.typ !== 'notjustme-release/1').map((s) => ({ typ: s.payload.typ, person: s.payload.person, answer: s.payload.answer, at: s.payload.iat, ...(s.payload.typ === 'notjustme-presence/1' ? { anchor: s.payload.anchor, code: s.payload.code, jti: s.payload.jti } : {}) })),
      released_by: Object.values(r.releases).map((x) => x.holder).filter((h, i, all) => all.indexOf(h) === i),
      description: describeProcedure(version.procedure, names),
      proposal: proposalView(r.proposal, names),
      commitments: version.commitments || null, reshare: reshares(version, r), contributed_by: Object.keys(r.contributed || {}), proven: Object.keys(r.proven || {}), drill: r.drill || null,
      me, my_shares: version.shares.filter((s) => (s.holder === `person:${me}` || meta.anchors?.[s.holder.slice(6)]?.account === account) && !meta.disabled_keys?.includes(s.key_id)),
    };
  }

  /**
   * Accepts a statement already authenticated by the router: the DPoP proof on the call carries the
   * statement's digest (src/auth.js signsStatement). Checks everything else itself (D3).
   * @param {string} account
   * @param {{device: string, credential: string, proof: any, proof_jws: string, url: string}} auth
   * @param {string} digest
   * @param {any} payload
   */
  async statement(account, auth, digest, payload) {
    const meta = await this.meta();
    const me = actorOf(this, meta, account);
    const r = await this.loadRequest(digest);
    const { state, version } = await this.stateOf(meta, r);
    check(!FINAL.includes(state), 409, 'request_closed', `The request is ${state}`);
    const seen = new Set([...r.statements.map((s) => s.payload.jti), ...Object.values(r.contributed || {})]);
    const result = checkStatement(payload, { digest, audience: this.context.audience, now: Math.floor(this.context.now() / 1000), seen });
    check(result.ok, 400, 'bad_statement', result.reason);
    check(payload.device === auth.device, 400, 'bad_statement', 'The statement names another device');
    if (payload.typ === 'notjustme-release/1') {
      // Shares go to the requester only when they need them: a reveal, or a change recovered (L1).
      check(r.request.kind === 'reveal' || (r.request.kind === 'change' && !reshares(version, r)), 409, 'no_release', `Nothing is released for a ${r.request.kind} request`);
      const anchor = payload.holder?.startsWith('place:') ? meta.anchors?.[payload.holder.slice(6)] : null;
      check(payload.holder === `person:${me}` || (anchor?.account === account && anchor.device === auth.device), 403, 'not_your_share', 'You can release only your own shares');
      const mine = new Set(version.shares.filter((s) => s.holder === payload.holder).map((s) => s.path));
      const paths = Object.keys(payload.wrapped || {});
      check(paths.length && paths.every((p) => mine.has(p) && HEX.test(payload.wrapped[p]) && payload.wrapped[p].length < 512), 400, 'bad_release', 'wrapped must map your leaf paths to hex');
      for (const p of paths) r.releases[p] = { holder: payload.holder, wrapped: payload.wrapped[p] };
    } else if (payload.typ === 'notjustme-possession/1') {
      check(payload.holder === `person:${me}`, 403, 'not_your_share', 'You can prove only your own shares');
      for (const p of checkPossession({ r, version, holder: payload.holder, payload, digest })) (r.proven ||= {})[p] = payload.holder;
      (meta.health ||= {})[payload.holder] = new Date(this.context.now()).toISOString();
    } else if (payload.typ === 'notjustme-contribution/1') {
      // Large, so each is kept on its own, with its evidence; it does not count towards judging.
      check(payload.holder === `person:${me}`, 403, 'not_your_share', 'You can contribute only your own shares');
      for (const c of checkContributions({ r, version, holder: payload.holder, payload })) {
        await this.storage.put(`c:${digest}:${c.from}`, { holder: payload.holder, contribution: c, evidence: { payload, credential: auth.credential, proof_jws: auth.proof_jws, url: auth.url } });
        (r.contributed ||= {})[c.from] = payload.jti;
      }
    } else {
      check(payload.person === me, 403, 'not_you', 'A statement must be in your own name (R3.2)');
      if (payload.typ === 'notjustme-answer/1') check(auth.device !== r.request.requester_device, 403, 'requester_device', "An answer cannot come from the requester's device (R3.4)");
    }
    if (payload.typ !== 'notjustme-contribution/1') r.statements.push({ payload, credential: auth.credential, proof_jws: auth.proof_jws, url: auth.url });
    await this.storage.put(`r:${digest}`, r);
    await this.log(meta, 'statement.accepted', { digest, typ: payload.typ, person: me, answer: payload.answer ?? null, device: auth.device, jti: payload.jti });
    await this.storage.put('meta', meta);
    return this.requestView(account, digest);
  }

  /**
   * Who should hear about a request event, as {person, account, name} (internal: called by the
   * router after the event, not by custodians).
   * @param {string} digest
   * @param {'opened' | 'ready' | 'closed' | 'released'} event
   */
  async noticeTargets(digest, event) {
    const meta = await this.meta();
    const r = await this.loadRequest(digest);
    const all = Object.entries(meta.custodians).filter(([, c]) => c.account).map(([person, c]) => ({ person, account: c.account }));
    const requester = r.request.requester;
    const targets = event === 'ready' || event === 'closed' ? all.filter((t) => t.person === requester) : all.filter((t) => t.person !== requester);
    const { procedure } = await this.version(r.request.procedure_version);
    return { label: meta.label, requester: meta.custodians[requester]?.name || requester, kind: r.request.kind, targets, watched: procedure.liveness?.person ?? null };
  }

  /**
   * Records what happened to notices about a request (R10.2): a failed delivery is shown, and never
   * counts as consent or as silence.
   * @param {string} digest
   * @param {{person: string, event: string, sent: number, failed: number, statuses: number[]}[]} results
   */
  async recordNotices(digest, results) {
    const meta = await this.meta();
    for (const r of results) await this.log(meta, r.sent && !r.failed ? 'notice.delivered' : 'notice.failed', { digest, ...r });
    await this.storage.put('meta', meta);
  }

  /** The requester cancels an open request. */
  async cancel(account, digest) {
    const meta = await this.meta();
    const me = this.personOf(meta, account);
    const r = await this.loadRequest(digest);
    check(r.request.requester === me, 403, 'requester_only', 'Only the requester can cancel');
    const { state } = await this.stateOf(meta, r);
    check(!FINAL.includes(state), 409, 'request_closed', `The request is ${state}`);
    r.cancelled_at = new Date(this.context.now()).toISOString();
    await this.storage.put(`r:${digest}`, r);
    await this.log(meta, 'request.cancelled', { digest });
    await this.storage.put('meta', meta);
    return this.requestView(account, digest);
  }

  /**
   * Releases a ready request to its requester: the released shares of approving holders, plus the
   * vault's own share re-wrapped to the ephemeral key, once they satisfy the procedure. A drill is
   * checked the same way and releases nothing (R2.12).
   */
  async release(account, digest) {
    const meta = await this.meta();
    const me = this.personOf(meta, account);
    const r = await this.loadRequest(digest);
    check(r.request.requester === me, 403, 'requester_only', 'Only the requester receives the release');
    const { state, failures, approved, version } = await this.stateOf(meta, r);
    check(state === 'ready', 409, 'not_ready', `The request is ${state}`, { failures });
    check(!['rotate', 'destroy'].includes(r.request.kind), 409, 'not_a_use', `A ${r.request.kind} request is applied with its own call, not released`);
    check(!reshares(version, r), 409, 'reshare_instead', 'This change is applied by re-sharing, so nobody needs to see the value');
    const tree = effectiveTree(version.procedure);
    const vaultLeaf = leaves(tree).find((l) => l.holder === 'vault');
    // A change's proposer may add their own shares: the remaining holders may need them (spec/changes.md §2).
    const own = r.request.kind === 'change' ? `person:${r.request.requester}` : null;
    const counted = Object.entries(r.releases).filter(([, x]) => approved.includes(x.holder.slice(7)) || x.holder === own || x.holder === `place:${version.procedure.place?.anchor}`);
    const time = version.procedure.time;
    const timeLeaf = time && leaves(tree).find((l) => l.holder === `time:${time.witness}`);
    // A drill counts proven shares instead of released ones, and finishes either way with what it found.
    const drill = r.request.kind === 'drill';
    const proven = drill ? leaves(tree).filter((l) => l.holder.startsWith('place:') || (r.proven?.[l.path] && [...approved, r.request.requester].includes(l.holder.slice(7)))).map((l) => l.path) : [];
    const weights = coefficients(tree, [vaultLeaf.path, ...(timeLeaf ? [timeLeaf.path] : []), ...counted.map(([p]) => p), ...proven]);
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
    if (r.request.kind !== 'drill') {
      const own = version.shares.find((s) => s.holder === 'vault');
      const where = { secret: meta.id, version: version.version, path: own.path };
      const value = unwrapShare(this.context.vault.secretKey, hexToBytes(own.wrapped), { ...where, key: own.key });
      const mine = bytesToHex(wrapShare(hexToBytes(r.request.ephemeral_key), value, { ...where, key: releaseKey(digest) }));
      releases = [{ path: own.path, holder: 'vault', wrapped: mine }, ...(witnessed ? [{ path: witnessed.path, holder: timeLeaf.holder, wrapped: witnessed.wrapped }] : []), ...counted.filter(([p]) => weights.has(p)).map(([path, x]) => ({ path, holder: x.holder, wrapped: x.wrapped }))];
      // A change is not a use of the secret for rate limits, though its proposer sees the value.
      if (r.request.kind !== 'change') meta.uses.push({ at: r.released_at, digest });
    }
    // A drill says which of the people involved proved they can still open their shares (R9.8).
    if (drill) r.drill = { ...drillResult(version, r, approved), would_open: !!weights };
    await this.storage.put(`r:${digest}`, r);
    await this.log(meta, r.request.kind === 'drill' ? 'request.rehearsed' : 'request.released', { digest, holders: releases.map((x) => x.holder), ...(r.drill ? { drill: r.drill } : {}) });
    await this.storage.put('meta', meta);
    return { digest, kind: r.request.kind, version: version.version, procedure: version.procedure, ciphertext: r.request.kind === 'drill' ? null : version.ciphertext, commitments: version.commitments, fingerprint: version.fingerprint, value_version: version.value_version || version.version, releases, drill: r.drill || null };
  }
}

// Re-keying and applying changes (src/vault/applying.js) make the next version.
Object.assign(SecretRecord.prototype, applying, binding, visibility);
