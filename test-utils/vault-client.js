/**
 * A scripted vault client for tests and the local smoke run: each person has a DBA device (from
 * test-utils/fake-dba.js) and a leaf key, and performs the same steps as the web app, through any
 * transport that turns a Request into a Response (the router directly, or HTTP to wrangler dev).
 */
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { generateKeyPair } from '../packages/core/src/hpke.js';
import { deal, recover, rewrapForRequest } from '../packages/core/src/vault-crypto.js';
import { contribute } from '../packages/core/src/reshare.js';
import { openShare } from '../packages/core/src/keys.js';
import { sealPlaceTo } from '../packages/core/src/place.js';
import { proveShare } from '../packages/core/src/possession.js';
import { GROUPS } from '../packages/core/src/vss.js';
import { digestOf, versionDocument } from '../packages/core/src/witness-protocol.js';

/**
 * @param {{dba: any, origin: string, transport: (request: Request) => Promise<Response>, audience: string, now?: () => number}} options now in seconds
 */
export function vaultClient({ dba, origin, transport, audience, now = () => Math.floor(Date.now() / 1000) }) {
  const call = async (device, method, path, { body, nonce, statement, headers } = {}) => {
    let request = await device.request(method, `${origin}${path}`, { body, nonce, statement });
    if (headers) {
      const merged = new Headers(request.headers);
      for (const [k, v] of Object.entries(headers)) merged.set(k, v);
      request = new Request(request, { headers: merged });
    }
    const response = await transport(request);
    return { status: response.status, body: await response.json() };
  };
  /** Each secret's fingerprint key, as the clients that dealt or recovered it know it (spec/keys.md §6). */
  const fingerprintKeys = new Map();

  /** Signs in a new person: a DBA device, a display name and one leaf key labelled "phone". */
  async function person(account, name) {
    const device = await dba.device(account);
    const leaf = generateKeyPair();
    const p = { account, device, leaf, call: (...args) => call(device, ...args) };
    const named = await p.call('PUT', '/api/v1/me', { body: { name } });
    if (named.status !== 200) throw new Error(`naming ${account}: ${JSON.stringify(named.body)}`);
    const key = await p.call('POST', '/api/v1/me/keys', { body: { public_key: bytesToHex(leaf.publicKey), label: 'phone', backup_eligible: true, backup_state: true } });
    if (key.status !== 200) throw new Error(`key for ${account}: ${JSON.stringify(key.body)}`);
    p.keyId = key.body.key_id;
    return p;
  }

  /** The owner creates a secret, invites the others (who accept), and deals the first version. */
  async function createSecret(owner, others, { procedure, value, label = 'Bank PIN', ownerId = 'me', place }) {
    const created = await owner.call('POST', '/api/v1/secrets', { body: { label, person: ownerId } });
    if (created.status !== 200) throw new Error(JSON.stringify(created.body));
    const id = created.body.id;
    for (const [personId, who] of Object.entries(others)) {
      const invite = await owner.call('POST', `/api/v1/secrets/${id}/invites`, { body: { person: personId, name: personId } });
      const accepted = await who.call('POST', '/api/v1/invites/accept', { body: { secret: id, code: invite.body.code } });
      if (accepted.status !== 200) throw new Error(JSON.stringify(accepted.body));
    }
    const committed = await commitVersion(owner, ownerId, `/api/v1/secrets/${id}/versions`, { id, version: 1, procedure, value: utf8ToBytes(value), place });
    return { id, committed };
  }

  /**
   * Deals a version and signs its version document (spec/witness.md §1) on the same call. The
   * fingerprint key is the one this client knows for the secret, unless one is given. `place` is a
   * weak place's definition, sealed to every custodian key (spec/procedure.md §3.1).
   */
  async function commitVersion(who, personId, path, { id, version, procedure, value, fingerprintKey, place }) {
    const keys = (await who.call('GET', `/api/v1/secrets/${id}/keys`)).body;
    const key = fingerprintKey || fingerprintKeys.get(id) || crypto.getRandomValues(new Uint8Array(32));
    if (!fingerprintKeys.has(id)) fingerprintKeys.set(id, key);
    const dealt = deal({ secret: id, version, procedure, value, keys, fingerprintKey: key });
    const doc = versionDocument({ secret: id, version, procedure, custodians: keys.custodians, fingerprint: dealt.fingerprint });
    const statement = { typ: 'notjustme-version/1', aud: audience, request: digestOf(doc), iat: now(), jti: crypto.randomUUID(), device: who.device.id, person: personId };
    return who.call('POST', path, { body: { procedure, ...dealt, statement, ...(place ? { place_seals: sealPlaceTo(keys.people, place, { secret: id }) } : {}) }, statement });
  }

  /** Opens a request with a fresh ephemeral key, which the caller keeps for recovery. */
  async function openRequest(who, id, { kind = 'reveal', purpose = 'A test' } = {}) {
    const eph = generateKeyPair();
    const opened = await who.call('POST', `/api/v1/secrets/${id}/requests`, { body: { kind, purpose, ephemeral_key: bytesToHex(eph.publicKey) } });
    return { ...opened, eph };
  }

  /** Proposes a procedure change (spec/changes.md §2); `place` seals a new weak place to the custodians. */
  async function proposeChange(who, id, procedure, { purpose = 'A change', handoff, place } = {}) {
    const eph = generateKeyPair();
    const seals = place ? { place_seals: sealPlaceTo((await who.call('GET', `/api/v1/secrets/${id}/keys`)).body.people, place, { secret: id }) } : {};
    const opened = await who.call('POST', `/api/v1/secrets/${id}/requests`, { body: { kind: 'change', purpose, ephemeral_key: bytesToHex(eph.publicKey), proposal: procedure, ...(handoff ? { handoff } : {}), ...seals } });
    return { ...opened, eph, procedure };
  }

  /** The proposer's last step: take the release, open the value, and deal the new version. */
  async function applyChange(who, id, opened) {
    // The proposer adds their own shares, which the remaining holders may need.
    const view = (await who.call('GET', `/api/v1/secrets/${id}/requests/${opened.body.digest}`)).body;
    const mine = view.my_shares.filter((s) => s.holder === `person:${view.me}`);
    if (mine.length && !view.released_by.includes(`person:${view.me}`)) {
      const wrapped = Object.fromEntries(mine.map((s) => [s.path, rewrapForRequest({ secret: id, version: view.request.procedure_version, share: s, secretKey: who.leaf.secretKey, ephemeralKey: view.request.ephemeral_key, digest: opened.body.digest, commitments: view.commitments })]));
      await statement(who, id, opened.body.digest, { typ: 'notjustme-release/1', holder: `person:${view.me}`, wrapped });
    }
    const { released, bytes } = await reveal(who, id, opened);
    if (released.status !== 200) return released;
    const me = (await who.call('GET', `/api/v1/secrets/${id}`)).body.me;
    return commitVersion(who, me, `/api/v1/secrets/${id}/requests/${opened.body.digest}/change`, { id, version: released.body.version + 1, procedure: opened.procedure, value: bytes });
  }

  /** Signs and sends one statement for a request. */
  async function statement(who, id, digest, payload, { pin } = {}) {
    const full = { aud: audience, request: digest, iat: now(), jti: crypto.randomUUID(), device: who.device.id, ...payload };
    return who.call('POST', `/api/v1/secrets/${id}/requests/${digest}/statements`, { body: full, statement: full, headers: pin ? { 'x-njm-pin': pin } : undefined });
  }

  /**
   * A holder's contribution to a re-shared change: each of their shares dealt over the proposal
   * (spec/sharing.md §6).
   */
  async function contributeTo(who, id, digest, view) {
    const keys = (await who.call('GET', `/api/v1/secrets/${id}/keys`)).body;
    const version = view.request.procedure_version;
    const mine = view.my_shares.filter((s) => s.holder === `person:${view.me}`);
    const group = (await who.call('GET', `/api/v1/secrets/${id}`)).body.type === 'signing-key' ? 'ed25519' : 'p256';
    const contributions = mine.map((s) => contribute({ secret: id, version: version + 1, from: s.path, share: openShare(who.leaf.secretKey, s, { secret: id, version, order: GROUPS[group].ORDER }), procedure: view.proposal.procedure, keys, group }));
    return statement(who, id, digest, { typ: 'notjustme-contribution/1', holder: `person:${view.me}`, contributions });
  }

  /** In a drill, a holder proves it can open each of its shares (task L4). */
  async function prove(who, id, digest, view, { secretKey = who.leaf.secretKey } = {}) {
    const mine = view.my_shares.filter((s) => s.holder === `person:${view.me}`);
    const group = (await who.call('GET', `/api/v1/secrets/${id}`)).body.type === 'signing-key' ? 'ed25519' : 'p256';
    const proofs = Object.fromEntries(mine.map((s) => [s.path, proveShare({ commitments: view.commitments, path: s.path, share: openShare(secretKey, s, { secret: id, version: view.request.procedure_version, order: GROUPS[group].ORDER }), digest, group })]));
    return statement(who, id, digest, { typ: 'notjustme-possession/1', holder: `person:${view.me}`, proofs });
  }

  /** The proposer applies a re-shared change: their own contribution, then the new version. */
  async function reshare(who, id, opened) {
    const { digest } = opened.body;
    const view = (await who.call('GET', `/api/v1/secrets/${id}/requests/${digest}`)).body;
    if (!view.my_shares.filter((s) => s.holder === `person:${view.me}`).every((s) => view.contributed_by.includes(s.path))) await contributeTo(who, id, digest, view);
    return who.call('POST', `/api/v1/secrets/${id}/requests/${digest}/reshare`);
  }

  /**
   * An approver's whole step: read the request, answer, and release their shares if approving, or,
   * for a re-shared change, contribute them.
   */
  async function approve(who, id, digest, { answer = 'approve', pin } = {}) {
    const view = (await who.call('GET', `/api/v1/secrets/${id}/requests/${digest}`)).body;
    const answered = await statement(who, id, digest, { typ: 'notjustme-answer/1', person: view.me, answer }, { pin });
    if (answered.status !== 200 || answer !== 'approve') return answered;
    if (view.reshare) return contributeTo(who, id, digest, view);
    if (view.request.kind === 'drill') return prove(who, id, digest, view);
    if (!['reveal', 'change'].includes(view.request.kind)) return answered;
    const wrapped = Object.fromEntries(view.my_shares.map((s) => [s.path, rewrapForRequest({ secret: id, version: view.request.procedure_version, share: s, secretKey: who.leaf.secretKey, ephemeralKey: view.request.ephemeral_key, digest, commitments: view.commitments })]));
    return statement(who, id, digest, { typ: 'notjustme-release/1', holder: `person:${view.me}`, wrapped });
  }

  /** The requester's last step: take the release and decrypt. Returns the value as text. */
  async function reveal(who, id, opened) {
    const released = await who.call('POST', `/api/v1/secrets/${id}/requests/${opened.body.digest}/release`);
    if (released.status !== 200 || released.body.kind === 'drill') return { released };
    const r = released.body;
    const { value, fingerprintKey } = recover({ secret: id, version: r.version, procedure: r.procedure, digest: r.digest, releases: r.releases, ephemeralSecretKey: opened.eph.secretKey, ciphertext: r.ciphertext, commitments: r.commitments, fingerprint: r.fingerprint, value_version: r.value_version });
    fingerprintKeys.set(id, fingerprintKey);
    return { released, value: new TextDecoder().decode(value), bytes: value, fingerprintKey };
  }

  /** Rotates the value once a rotate request is ready: a new value, a new fingerprint key (R1.6). */
  async function rotate(who, id, opened, value) {
    const me = (await who.call('GET', `/api/v1/secrets/${id}`)).body.me;
    const procedure = (await who.call('GET', `/api/v1/secrets/${id}`)).body.procedure;
    const fingerprintKey = crypto.getRandomValues(new Uint8Array(32));
    const out = await commitVersion(who, me, `/api/v1/secrets/${id}/requests/${opened.body.digest}/rotate`, { id, version: opened.body.request.procedure_version + 1, procedure, value: utf8ToBytes(value), fingerprintKey });
    if (out.status === 200) fingerprintKeys.set(id, fingerprintKey);
    return out;
  }

  /** Re-keys after a reveal: the same value and procedure under a new data key, as the next version. */
  async function rekey(who, id, digest, { procedure, value, version, fingerprintKey }) {
    const me = (await who.call('GET', `/api/v1/secrets/${id}`)).body.me;
    return commitVersion(who, me, `/api/v1/secrets/${id}/requests/${digest}/rekey`, { id, version, procedure, value, fingerprintKey });
  }

  return { call, person, createSecret, commitVersion, openRequest, proposeChange, applyChange, reshare, contributeTo, prove, rotate, statement, approve, reveal, rekey };
}
