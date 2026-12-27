/**
 * Keys used in place (task U1–U4, spec/inplace.md): generating a key together, documents kept
 * under a decryption key, and signing with a signing key. Nobody's browser ever holds the whole key.
 */
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { gcm } from '@noble/ciphers/aes.js';
import { generateKeyPair } from '/lib/packages/core/hpke.js';
import { openShare } from '/lib/packages/core/keys.js';
import { generatePart } from '/lib/packages/core/reshare.js';
import { encryptTo, thresholdDecrypt, unwrapPartial, wrapPartial } from '/lib/packages/core/threshold-decrypt.js';
import { roundOne, roundTwo } from '/lib/packages/core/threshold-sign.js';
import { PROCEDURE_ONLY } from '/lib/packages/core/gates.js';
import { GROUPS } from '/lib/packages/core/vss.js';
import { h } from './dom.js';
import { api, sendStatement } from './session.js';
import { forget, unlockLeafKey } from './leaf.js';
import { deleteRequestKey, loadRequestKey, saveRequestKey } from './store.js';
import { act, route } from './main.js';
import { sealsFor } from './place.js';

const MAX_DOCUMENT = 8 * 1024 * 1024 - 28;
const groupOf = (type) => (type === 'signing-key' ? 'ed25519' : 'p256');
const b64 = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

/** What each type is called. */
export const TYPE_NAMES = { value: 'A secret value', 'decryption-key': 'A document safe', 'signing-key': 'A signing key', [PROCEDURE_ONLY]: 'An approval gate' };

// ---- making the key -------------------------------------------------------------------------

/** While a key is being generated: who still has to add their part, and this person's button. */
export function generationBlock(secret) {
  const g = secret.generating;
  const names = Object.fromEntries(secret.custodians.map((c) => [c.id, c.name]));
  return h('section#generation', null, h('h2', null, 'Making the key together'),
    h('p', null, 'Each person adds a random part from their own device. The key is the sum of the parts, so no device, server or person ever holds it.'),
    g.waiting_for.length ? h('p', null, `Waiting for: ${g.waiting_for.map((p) => names[p] || p).join(', ')}.`) : null,
    g.waiting_for.includes(secret.me) ? h('button.primary#add-part', { onclick: async () => {
      await act('Adding your part', () => {
        const part = generatePart({ secret: secret.id, from: `gen:${secret.me}`, procedure: g.procedure, keys: g.keys, group: groupOf(secret.type) });
        return api('POST', `/secrets/${secret.id}/generate/parts`, { body: { part } });
      });
      route();
    } }, 'Add my part') : null);
}

/** The owner's last step for a key: generate it together (or, for a signing key, import one). */
export function keyBuilder(secret, form) {
  const seed = h('input#seed', { pattern: '[0-9a-fA-F]{64}', autocomplete: 'off', spellcheck: 'false', placeholder: '64 hex digits' });
  const generate = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    await act('Starting', async () => {
      const definition = form.placeDefinition();
      const seals = definition ? { place_seals: await sealsFor(secret.id, definition) } : {};
      return api('POST', `/secrets/${secret.id}/generate`, { body: { procedure: form.current(), ...seals } });
    });
    route();
  } }, form.nodes, h('p.small', null, 'Everyone the procedure names then adds a part from their own device.'), h('button.primary', { type: 'submit' }, 'Make the key together'));
  if (secret.type !== 'signing-key') return generate;
  const importing = h('details', null, h('summary', null, 'Import an existing Ed25519 key instead'),
    h('form', { onsubmit: async (e) => {
      e.preventDefault();
      await act('Importing', async () => {
        const [{ importSeed }, { deal }] = await Promise.all([import('/lib/packages/core/threshold-sign.js'), import('/lib/packages/core/vault-crypto.js')]);
        const bytes = hexToBytes(seed.value.toLowerCase());
        seed.value = '';
        const { scalar } = importSeed(bytes);
        bytes.fill(0);
        const keys = await api('GET', `/secrets/${secret.id}/keys`);
        const dealt = deal({ secret: secret.id, version: 1, procedure: form.current(), value: new Uint8Array(0), keys, group: 'ed25519', dataKey: scalar });
        const definition = form.placeDefinition();
        const seals = definition ? { place_seals: await sealsFor(secret.id, definition) } : {};
        await api('POST', `/secrets/${secret.id}/versions`, { body: { procedure: form.current(), ...dealt, ...seals } });
      });
      route();
    } },
    h('label', { for: 'seed' }, 'The key’s seed (it is split in this browser, then forgotten)'), seed,
    h('p.small', null, 'Signatures will verify under the key’s existing public key. Anyone who held the key before may still have it.'),
    h('button', { type: 'submit' }, 'Import')));
  return h('div', null, generate, importing);
}

// ---- using the key: on the secret's page -----------------------------------------------------

/** Opens a decrypt or sign request and keeps its ephemeral key in this browser. */
async function ask(secret, body) {
  const eph = generateKeyPair();
  const opened = await api('POST', `/secrets/${secret.id}/requests`, { body: { ...body, ephemeral_key: bytesToHex(eph.publicKey) } });
  await saveRequestKey(opened.digest, eph.secretKey);
  location.hash = `#/s/${secret.id}/r/${opened.digest}`;
}

function documentsBlock(secret, documents) {
  const file = h('input#document-file', { type: 'file', required: true });
  return h('section#documents', null, h('h2', null, 'Documents'),
    documents.length ? h('ul.cards', null, documents.map((d) => h('li', null, `${d.name} (${Math.ceil(d.size / 1024)} KB) `,
      h('button', { 'aria-label': `Ask to open ${d.name}`, onclick: async () => {
        const purpose = prompt(`Why do you need ${d.name}? Everyone who approves sees this.`);
        if (purpose) await act('Asking', () => ask(secret, { kind: 'decrypt', purpose, target: d.key.e, document: d.id }));
      } }, 'Ask to open')))) : h('p', null, 'No documents yet.'),
    h('form', { onsubmit: async (e) => {
      e.preventDefault();
      const chosen = file.files[0];
      if (!chosen) return;
      await act('Encrypting and adding', async () => {
        const content = new Uint8Array(await chosen.arrayBuffer());
        if (content.length > MAX_DOCUMENT) throw new Error('A document is at most 8 MB');
        const id = `doc_${bytesToHex(crypto.getRandomValues(new Uint8Array(8)))}`;
        const contentKey = crypto.getRandomValues(new Uint8Array(32));
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const sealed = new Uint8Array([...iv, ...gcm(contentKey, iv, utf8ToBytes(id)).encrypt(content)]);
        const key = encryptTo(secret.public_key, contentKey, utf8ToBytes(id));
        contentKey.fill(0);
        await api('POST', `/secrets/${secret.id}/documents`, { body: { id, name: chosen.name, size: sealed.length, key, content: b64(sealed) } });
      });
      route();
    } }, h('label', { for: 'document-file' }, 'Add a document'), file,
    h('p.small', null, 'It is encrypted in this browser to the safe’s public key. Opening it takes the approvals the procedure names.'),
    h('button', { type: 'submit' }, 'Add')));
}

function signBlock(secret) {
  const message = h('textarea#sign-message', { required: true, rows: 4, maxlength: 4096 });
  const purpose = h('input#sign-purpose', { required: true, maxlength: 500, placeholder: 'Sign the boat title' });
  return h('form#sign-form', { onsubmit: async (e) => {
    e.preventDefault();
    const bytes = utf8ToBytes(message.value);
    if (bytes.length > 4096) return alert('A message is at most 4 KB');
    await act('Asking', () => ask(secret, { kind: 'sign', purpose: purpose.value, target: bytesToHex(bytes) }));
  } },
  h('h3', null, 'Sign a message'),
  h('label', { for: 'sign-message' }, 'The message to sign (everyone approving sees it exactly)'), message,
  h('label', { for: 'sign-purpose' }, 'Why sign it? Everyone approving sees this.'), purpose,
  h('button.primary', { type: 'submit' }, 'Ask to sign'));
}

/** The parts of an active key's page. */
export async function keySections(secret) {
  const shown = h('p', null, 'Public key: ', h('code#public-key', null, secret.public_key));
  if (secret.type === 'signing-key') return [shown, signBlock(secret)];
  const { documents } = await api('GET', `/secrets/${secret.id}/documents`);
  return [shown, documentsBlock(secret, documents)];
}

// ---- using the key: on a request's page ------------------------------------------------------

/** For a decrypt request: this person's partial decryptions, wrapped to the requester (spec/inplace.md §2). */
export async function partialsMine(secret, view, me) {
  const wrapped = {};
  const version = view.request.procedure_version;
  for (const share of view.my_shares.filter((s) => s.holder === `person:${view.me}`)) {
    const key = me.keys.find((k) => k.key_id === share.key_id);
    if (!key || wrapped[share.path]) continue;
    const secretKey = await unlockLeafKey(key, share);
    wrapped[share.path] = wrapPartial({ secret, version, path: share.path, share: openShare(secretKey, share, { secret, version }), commitments: view.commitments, target: view.request.target, digest: view.digest, ephemeralKey: view.request.ephemeral_key });
    forget(secretKey);
  }
  if (Object.keys(wrapped).length) await sendStatement(secret, view.digest, { typ: 'notjustme-release/1', holder: `person:${view.me}`, wrapped });
}

/** For a sign request: round one, nonce commitments sealed to this person's own keys (spec/inplace.md §3). */
export async function commitMine(secret, view, me) {
  const commitments = {};
  for (const share of view.my_shares.filter((s) => s.holder === `person:${view.me}`)) {
    const key = me.keys.find((k) => k.key_id === share.key_id);
    if (!key || commitments[share.path]) continue;
    commitments[share.path] = { ...roundOne({ secret, digest: view.digest, path: share.path, publicKey: key.public_key }), key_id: key.key_id };
  }
  if (Object.keys(commitments).length) await sendStatement(secret, view.digest, { typ: 'notjustme-sign-commit/1', holder: `person:${view.me}`, commitments });
}

/** Round two: sign with each share in the session, once per sealed nonce pair. */
async function signMine(secret, view, me) {
  const { session, mine } = view.signing;
  const version = view.request.procedure_version;
  const shares = {};
  for (const share of view.my_shares.filter((s) => s.holder === `person:${view.me}` && mine[s.path])) {
    const used = `njm-signed:${view.digest}:${share.path}`;
    // A vault that kept a sealed copy must not get a second signature from the same nonces.
    if (localStorage.getItem(used) || !session.members.some((m) => m.path === share.path)) continue;
    const key = me.keys.find((k) => k.key_id === mine[share.path].key_id);
    if (!key) continue;
    const secretKey = await unlockLeafKey(key, share, { also: [mine[share.path].sealed] });
    localStorage.setItem(used, session.id);
    shares[share.path] = roundTwo({ secret, digest: view.digest, fixed: session, commitments: view.commitments, path: share.path, share: openShare(secretKey, share, { secret, version, order: GROUPS.ed25519.ORDER }), sealed: mine[share.path].sealed, secretKey, message: hexToBytes(view.request.target) });
    forget(secretKey);
  }
  if (Object.keys(shares).length) await sendStatement(secret, view.digest, { typ: 'notjustme-sign-share/1', holder: `person:${view.me}`, session: session.id, shares });
}

/** The requester opens the document once the request is approved. */
async function openDocument(secret, view, me, out) {
  const ephemeral = await loadRequestKey(view.digest);
  if (!ephemeral) return out.replaceChildren(h('p.warn', null, 'This request was opened in another browser. Open it there.'));
  const link = await act('Opening', async () => {
    if (!view.released_by.includes(`person:${view.me}`)) await partialsMine(secret, view, me);
    const r = await api('POST', `/secrets/${secret}/requests/${view.digest}/release`);
    const doc = await api('GET', `/secrets/${secret}/documents/${r.document}`);
    const partials = r.releases.map((x) => ({ path: x.path, partial: unwrapPartial(ephemeral, x.wrapped, { secret, version: r.version, path: x.path, digest: view.digest }) }));
    const contentKey = thresholdDecrypt({ procedure: r.procedure, commitments: r.commitments, digest: view.digest, partials, ciphertext: doc.key, aad: utf8ToBytes(doc.id) });
    const bytes = Uint8Array.from(atob(doc.content), (c) => c.charCodeAt(0));
    const plain = gcm(contentKey, bytes.slice(0, 12), utf8ToBytes(doc.id)).decrypt(bytes.slice(12));
    contentKey.fill(0);
    return h('a.button#download', { href: URL.createObjectURL(new Blob([plain])), download: doc.name }, `Save ${doc.name}`);
  });
  await deleteRequestKey(view.digest);
  out.replaceChildren(h('h2', null, 'The document'), link, h('p.small', null, 'It was decrypted in this browser only.'));
}

/** What a decrypt or sign request page adds: the message, the signing session and the requester's steps. */
export function keyRequestBlock(secret, view, me, names, out) {
  const mine = view.request.requester === view.me;
  if (view.request.kind === 'sign') {
    const s = view.signing;
    // A message that is not text is shown as hex, so approvers never see a softened rendering (review N4).
    let message;
    let binary;
    try {
      message = new TextDecoder('utf-8', { fatal: true }).decode(hexToBytes(view.request.target));
      binary = [...message].some((ch) => { const c = ch.codePointAt(0); return (c < 32 && c !== 9 && c !== 10) || c === 127 || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069); });
    } catch {
      binary = true;
    }
    if (binary) message = view.request.target;
    const needsNonces = ['open', 'ready'].includes(view.state) && !s.session && !s.committed.some((c) => c.holder === `person:${view.me}`);
    const canSign = s.session && Object.keys(s.mine).some((p) => s.session.members.some((m) => m.path === p)) && view.state === 'ready';
    return h('section#signing', null, h('h2', null, 'The message'), binary ? h('p.warn', null, 'This message is not plain text, so it is shown as hex. Approve only if you know what these bytes are.') : null, h('pre#sign-target', null, message),
      s.signature ? [h('h2', null, 'The signature'), h('code#signature', null, s.signature), h('p.small', null, 'A standard Ed25519 signature, valid under the key’s public key.')] : null,
      s.session && !s.signature ? h('p', null, `Signing: ${s.session.signed.length} of ${s.session.members.length} have signed.`) : null,
      mine && needsNonces ? h('button#commit-sign', { onclick: async () => { await act('Getting ready to sign', () => commitMine(secret, view, me)); route(); } }, 'Take part in signing') : null,
      canSign ? h('button.primary.big#sign-now', { onclick: async () => { await act('Signing', () => signMine(secret, view, me)); route(); } }, 'Sign now') : null);
  }
  if (view.request.kind === 'decrypt') {
    return h('section#decrypt', null,
      view.request.document ? h('p', null, 'This opens one document. Nothing else is decrypted, and the key stays split.')
        : h('p.warn', null, 'This decrypts something that is not one of the documents kept here. Approve only if you know what the requester is opening (review N3).'),
      mine && view.state === 'ready' ? h('button.primary.big#open-document', { onclick: () => openDocument(secret, view, me, out) }, 'Open the document') : null);
  }
  return null;
}
