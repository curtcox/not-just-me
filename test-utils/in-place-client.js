/**
 * Scripted steps for keys used in place (spec/inplace.md), on top of test-utils/vault-client.js: create
 * a key by dealing, importing or generating it, decrypt with partial decryptions, sign in two rounds,
 * and add and open documents. The web app performs the same steps.
 */
import { sealPlaceTo } from '../packages/core/src/place.js';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { gcm } from '@noble/ciphers/aes.js';
import { generateKeyPair } from '../packages/core/src/hpke.js';
import { openShare } from '../packages/core/src/keys.js';
import { generatePart } from '../packages/core/src/reshare.js';
import { deal } from '../packages/core/src/vault-crypto.js';
import { encryptTo, thresholdDecrypt, unwrapPartial, wrapPartial } from '../packages/core/src/threshold-decrypt.js';
import { roundOne, roundTwo } from '../packages/core/src/threshold-sign.js';
import { GROUPS } from '../packages/core/src/vss.js';

const groupOf = (type) => (type === 'signing-key' ? 'ed25519' : 'p256');
const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
const fromB64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/** @param {ReturnType<typeof import('./vault-client.js').vaultClient>} c */
export function inPlaceClient(c) {
  const get = async (who, path) => (await who.call('GET', path)).body;

  /**
   * Creates a key: the owner invites the others, then deals it (`mode: 'deal'`, or `'import'` with
   * `scalar` to import) or everyone generates it together (`'generate'`).
   * @param {any} owner
   * @param {Record<string, any>} others id -> person
   * @param {{type: string, procedure: any, mode?: string, scalar?: bigint, label?: string}} options
   */
  async function createKey(owner, others, { type, procedure, mode = 'generate', scalar, label = 'Family key', place }) {
    const created = await owner.call('POST', '/api/v1/secrets', { body: { label, person: 'me', type } });
    if (created.status !== 200) throw new Error(JSON.stringify(created.body));
    const { id } = created.body;
    for (const [personId, who] of Object.entries(others)) {
      const invite = await owner.call('POST', `/api/v1/secrets/${id}/invites`, { body: { person: personId, name: personId } });
      await who.call('POST', '/api/v1/invites/accept', { body: { secret: id, code: invite.body.code } });
    }
    if (mode !== 'generate') {
      const keys = await get(owner, `/api/v1/secrets/${id}/keys`);
      const dealt = deal({ secret: id, version: 1, procedure, value: new Uint8Array(0), keys, group: groupOf(type), ...(scalar ? { dataKey: scalar } : {}) });
      return { id, committed: await owner.call('POST', `/api/v1/secrets/${id}/versions`, { body: { procedure, ...dealt } }) };
    }
    const seals = place ? { place_seals: sealPlaceTo((await get(owner, `/api/v1/secrets/${id}/keys`)).people, place, { secret: id }) } : {};
    const started = await owner.call('POST', `/api/v1/secrets/${id}/generate`, { body: { procedure, ...seals } });
    if (started.status !== 200) return { id, committed: started };
    let last = started;
    for (const [personId, who] of [['me', owner], ...Object.entries(others)]) {
      const { generating } = await get(who, `/api/v1/secrets/${id}`);
      if (!generating?.waiting_for.includes(personId)) continue;
      const part = generatePart({ secret: id, from: `gen:${personId}`, procedure: generating.procedure, keys: generating.keys, group: groupOf(type) });
      last = await who.call('POST', `/api/v1/secrets/${id}/generate/parts`, { body: { part } });
      if (last.status !== 200) return { id, committed: last };
    }
    return { id, committed: last };
  }

  /** An approver's step for a decrypt request: approve and send partial decryptions. */
  async function approveDecrypt(who, id, digest, { answer = true } = {}) {
    const view = await get(who, `/api/v1/secrets/${id}/requests/${digest}`);
    if (answer) await c.statement(who, id, digest, { typ: 'notjustme-answer/1', person: view.me, answer: 'approve' });
    const version = view.request.procedure_version;
    const wrapped = Object.fromEntries(view.my_shares.map((s) => [s.path, wrapPartial({ secret: id, version, path: s.path, share: openShare(who.leaf.secretKey, s, { secret: id, version }), commitments: view.commitments, target: view.request.target, digest, ephemeralKey: view.request.ephemeral_key })]));
    return c.statement(who, id, digest, { typ: 'notjustme-release/1', holder: `person:${view.me}`, wrapped });
  }

  /**
   * Opens a decrypt request for a ciphertext (or a document's content key).
   * @param {any} who
   * @param {string} id
   * @param {{target: string, document?: string, purpose?: string}} what
   */
  async function openDecrypt(who, id, { target, document, purpose = 'Read it' }) {
    const eph = generateKeyPair();
    const opened = await who.call('POST', `/api/v1/secrets/${id}/requests`, { body: { kind: 'decrypt', purpose, ephemeral_key: bytesToHex(eph.publicKey), target, ...(document ? { document } : {}) } });
    return { ...opened, eph };
  }

  /** The requester's last step: their own partials, the release, and the plaintext. */
  async function finishDecrypt(who, id, opened, ciphertext, aad) {
    const { digest } = opened.body;
    await approveDecrypt(who, id, digest, { answer: false });
    const released = await who.call('POST', `/api/v1/secrets/${id}/requests/${digest}/release`);
    if (released.status !== 200) return { released };
    const r = released.body;
    const partials = r.releases.map((x) => ({ path: x.path, partial: unwrapPartial(opened.eph.secretKey, x.wrapped, { secret: id, version: r.version, path: x.path, digest }) }));
    return { released, plaintext: thresholdDecrypt({ procedure: r.procedure, commitments: r.commitments, digest, partials, ciphertext, aad }) };
  }

  /** A signer's round one: approve (unless the requester) and commit nonces for each leaf. */
  async function commitToSign(who, id, digest, { answer = true } = {}) {
    const view = await get(who, `/api/v1/secrets/${id}/requests/${digest}`);
    if (answer) await c.statement(who, id, digest, { typ: 'notjustme-answer/1', person: view.me, answer: 'approve' });
    const version = view.request.procedure_version;
    const commitments = Object.fromEntries(view.my_shares.map((s) => [s.path, { ...roundOne({ secret: id, digest, path: s.path, share: openShare(who.leaf.secretKey, s, { secret: id, version, order: GROUPS.ed25519.ORDER }), publicKey: bytesToHex(who.leaf.publicKey) }), key_id: s.key_id }]));
    return c.statement(who, id, digest, { typ: 'notjustme-sign-commit/1', holder: `person:${view.me}`, commitments });
  }

  /** A signer's round two, once the session is fixed. */
  async function signShares(who, id, digest) {
    const view = await get(who, `/api/v1/secrets/${id}/requests/${digest}`);
    const { session, mine } = view.signing;
    if (!session) return { status: 409, body: { code: 'no_session' } };
    const version = view.request.procedure_version;
    const shares = {};
    for (const s of view.my_shares) {
      if (!session.members.some((m) => m.path === s.path) || !mine[s.path]) continue;
      shares[s.path] = roundTwo({ secret: id, digest, fixed: session, commitments: view.commitments, path: s.path, share: openShare(who.leaf.secretKey, s, { secret: id, version, order: GROUPS.ed25519.ORDER }), sealed: mine[s.path].sealed, secretKey: who.leaf.secretKey, message: hexToBytes(view.request.target) });
    }
    if (!Object.keys(shares).length) return { status: 200, body: view };
    return c.statement(who, id, digest, { typ: 'notjustme-sign-share/1', holder: `person:${view.me}`, session: session.id, shares });
  }

  /** Encrypts a file to a decryption key and adds it as a document. */
  async function addDocument(who, id, { name, content }) {
    const { public_key: publicKey } = await get(who, `/api/v1/secrets/${id}`);
    const doc = `doc_${bytesToHex(crypto.getRandomValues(new Uint8Array(8)))}`;
    const contentKey = crypto.getRandomValues(new Uint8Array(32));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = new Uint8Array([...iv, ...gcm(contentKey, iv, utf8ToBytes(doc)).encrypt(content)]);
    const key = encryptTo(publicKey, contentKey, utf8ToBytes(doc));
    const added = await who.call('POST', `/api/v1/secrets/${id}/documents`, { body: { id: doc, name, size: sealed.length, key, content: b64(sealed) } });
    return { ...added, contentKey };
  }

  /** Opens a document's content with the content key a decrypt request recovered. */
  async function readDocument(who, id, doc, contentKey) {
    const got = await get(who, `/api/v1/secrets/${id}/documents/${doc}`);
    const bytes = fromB64(got.content);
    return gcm(contentKey, bytes.slice(0, 12), utf8ToBytes(doc)).decrypt(bytes.slice(12));
  }

  return { createKey, openDecrypt, approveDecrypt, finishDecrypt, commitToSign, signShares, addDocument, readDocument };
}
