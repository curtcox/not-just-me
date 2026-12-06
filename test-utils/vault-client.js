/**
 * A scripted vault client for tests and the local smoke run: each person has a DBA device (from
 * test-utils/fake-dba.js) and a leaf key, and performs the same steps as the web app, through any
 * transport that turns a Request into a Response (the router directly, or HTTP to wrangler dev).
 */
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { generateKeyPair } from '../packages/core/src/hpke.js';
import { deal, recover, rewrapForRequest } from '../packages/core/src/vault-crypto.js';
import { statementDigest } from '../src/auth.js';
import { digestOf, versionDocument } from '../packages/core/src/witness-protocol.js';

/**
 * @param {{dba: any, origin: string, transport: (request: Request) => Promise<Response>, audience: string, now?: () => number}} options now in seconds
 */
export function vaultClient({ dba, origin, transport, audience, now = () => Math.floor(Date.now() / 1000) }) {
  const call = async (device, method, path, { body, nonce } = {}) => {
    const response = await transport(await device.request(method, `${origin}${path}`, { body, nonce }));
    return { status: response.status, body: await response.json() };
  };

  /** Signs in a new person: a DBA device, a display name and one leaf key labelled "phone". */
  async function person(account, name) {
    const device = await dba.device(account);
    const leaf = generateKeyPair();
    const p = { account, device, leaf, call: (...args) => call(device, ...args) };
    const named = await p.call('PUT', '/api/v1/me', { body: { name } });
    if (named.status !== 200) throw new Error(`naming ${account}: ${JSON.stringify(named.body)}`);
    const key = await p.call('POST', '/api/v1/me/keys', { body: { public_key: bytesToHex(leaf.publicKey), label: 'phone', backup_eligible: true, backup_state: true } });
    if (key.status !== 200) throw new Error(`key for ${account}: ${JSON.stringify(key.body)}`);
    return p;
  }

  /** The owner creates a secret, invites the others (who accept), and deals the first version. */
  async function createSecret(owner, others, { procedure, value, label = 'Bank PIN', ownerId = 'me' }) {
    const created = await owner.call('POST', '/api/v1/secrets', { body: { label, person: ownerId } });
    if (created.status !== 200) throw new Error(JSON.stringify(created.body));
    const id = created.body.id;
    for (const [personId, who] of Object.entries(others)) {
      const invite = await owner.call('POST', `/api/v1/secrets/${id}/invites`, { body: { person: personId, name: personId } });
      const accepted = await who.call('POST', '/api/v1/invites/accept', { body: { secret: id, code: invite.body.code } });
      if (accepted.status !== 200) throw new Error(JSON.stringify(accepted.body));
    }
    const committed = await commitVersion(owner, ownerId, `/api/v1/secrets/${id}/versions`, { id, version: 1, procedure, value: utf8ToBytes(value) });
    return { id, committed };
  }

  /** Deals a version and signs its version document (spec/witness.md §1) on the same call. */
  async function commitVersion(who, personId, path, { id, version, procedure, value }) {
    const keys = (await who.call('GET', `/api/v1/secrets/${id}/keys`)).body;
    const doc = versionDocument({ secret: id, version, procedure, custodians: keys.custodians });
    const statement = { typ: 'notjustme-version/1', aud: audience, request: digestOf(doc), iat: now(), jti: crypto.randomUUID(), device: who.device.id, person: personId };
    return who.call('POST', path, { body: { procedure, ...deal({ secret: id, version, procedure, value, keys }), statement }, nonce: statementDigest(statement) });
  }

  /** Opens a request with a fresh ephemeral key, which the caller keeps for recovery. */
  async function openRequest(who, id, { kind = 'reveal', purpose = 'A test' } = {}) {
    const eph = generateKeyPair();
    const opened = await who.call('POST', `/api/v1/secrets/${id}/requests`, { body: { kind, purpose, ephemeral_key: bytesToHex(eph.publicKey) } });
    return { ...opened, eph };
  }

  /** Signs and sends one statement for a request. */
  async function statement(who, id, digest, payload) {
    const full = { aud: audience, request: digest, iat: now(), jti: crypto.randomUUID(), device: who.device.id, ...payload };
    return who.call('POST', `/api/v1/secrets/${id}/requests/${digest}/statements`, { body: full, nonce: statementDigest(full) });
  }

  /** An approver's whole step: read the request, answer, and release their shares if approving. */
  async function approve(who, id, digest, { answer = 'approve' } = {}) {
    const view = (await who.call('GET', `/api/v1/secrets/${id}/requests/${digest}`)).body;
    const answered = await statement(who, id, digest, { typ: 'notjustme-answer/1', person: view.me, answer });
    if (answered.status !== 200 || answer !== 'approve') return answered;
    const wrapped = Object.fromEntries(view.my_shares.map((s) => [s.path, rewrapForRequest({ secret: id, version: view.request.procedure_version, share: s, secretKey: who.leaf.secretKey, ephemeralKey: view.request.ephemeral_key, digest })]));
    return statement(who, id, digest, { typ: 'notjustme-release/1', holder: `person:${view.me}`, wrapped });
  }

  /** The requester's last step: take the release and decrypt. Returns the value as text. */
  async function reveal(who, id, opened) {
    const released = await who.call('POST', `/api/v1/secrets/${id}/requests/${opened.body.digest}/release`);
    if (released.status !== 200 || released.body.kind === 'drill') return { released };
    const r = released.body;
    const value = recover({ secret: id, version: r.version, procedure: r.procedure, digest: r.digest, releases: r.releases, ephemeralSecretKey: opened.eph.secretKey, ciphertext: r.ciphertext });
    return { released, value: new TextDecoder().decode(value), bytes: value };
  }

  /** Re-keys after a reveal: the same value and procedure under a new data key, as the next version. */
  async function rekey(who, id, digest, { procedure, value, version }) {
    const me = (await who.call('GET', `/api/v1/secrets/${id}`)).body.me;
    return commitVersion(who, me, `/api/v1/secrets/${id}/requests/${digest}/rekey`, { id, version, procedure, value });
  }

  return { call, person, createSecret, commitVersion, openRequest, statement, approve, reveal, rekey };
}
