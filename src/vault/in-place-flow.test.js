// Keys used in place (task U1–U4, spec/inplace.md). Phase 5 exit: a document and a signing key are
// each used under a three-party procedure, and no single component ever logs or holds the whole key.
// The tests instrument everything the vault sees (requests, responses, storage, R2, logs) and look
// for the key there.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ed25519 } from '@noble/curves/ed25519.js';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { openShare } from '../../packages/core/src/keys.js';
import { effectiveTree } from '../../packages/core/src/procedure.js';
import { reconstruct } from '../../packages/core/src/sharing.js';
import { importSeed } from '../../packages/core/src/threshold-sign.js';
import { GROUPS } from '../../packages/core/src/vss.js';
import { placeDefinition, weakPlace } from '../../packages/core/src/place.js';
import { inPlaceClient } from '../../test-utils/in-place-client.js';
import { world } from '../../test-utils/vault-world.js';

const people = (...ids) => ids.map((person) => ({ person }));
const twoOfThree = { format: 'notjustme-procedure/1', id: 'main', require: { threshold: 2, of: people('me', 'wife', 'brother') } };
const others = (w) => ({ wife: w.p.wife, brother: w.p.brother });

let logged = [];
beforeEach(() => {
  logged = [];
  for (const level of ['log', 'info', 'warn', 'error']) vi.spyOn(console, level).mockImplementation((...args) => logged.push(args.map(String).join(' ')));
});
afterEach(() => vi.restoreAllMocks());

/** Rebuilds a key from every holder's share: only a test, holding every leaf key, can do this. */
async function wholeKey(w, id, group) {
  const store = w.stores.get(`s:${id}`);
  const meta = await store.get('meta');
  const version = await store.get(`v:${String(meta.version).padStart(6, '0')}`);
  const shares = new Map();
  for (const s of version.shares) {
    const secretKey = s.holder === 'vault' ? w.deps.vault.secretKey : w.p[s.holder.slice(7)].leaf.secretKey;
    shares.set(s.path, openShare(secretKey, s, { secret: id, version: version.version, order: GROUPS[group].ORDER }));
  }
  return reconstruct(effectiveTree(version.procedure), shares, GROUPS[group].ORDER);
}

/** Every form the vault could have seen a value in, and everything it saw. */
function seenByVault(w) {
  const stored = [...w.stores.values()].flatMap((s) => [...s.data.entries()].map(([k, v]) => `${k} ${JSON.stringify(v)}`));
  const objects = [...w.deps.documents.objects.values()].map((bytes) => bytesToHex(bytes));
  return [...w.traffic, ...stored, ...objects, ...logged].join('\n');
}
const forms = (n) => {
  const hex = n.toString(16).padStart(64, '0');
  const le = hex.match(/../g).reverse().join('');
  return [hex, le, n.toString(10), btoa(String.fromCharCode(...hex.match(/../g).map((b) => parseInt(b, 16))))];
};

describe('keys used in place', () => {
  it('keeps a document under a generated decryption key that only two of three can open (U1, U3, U4)', async () => {
    const w = await world();
    const k = inPlaceClient(w);
    const { id, committed } = await k.createKey(w.p.me, others(w), { type: 'decryption-key', procedure: twoOfThree });
    expect(committed.status, JSON.stringify(committed.body)).toBe(200);
    const secret = (await w.p.wife.call('GET', `/api/v1/secrets/${id}`)).body;
    expect(secret).toMatchObject({ type: 'decryption-key', status: 'active', public_key: expect.stringMatching(/^0[23][0-9a-f]{64}$/), generating: null });

    // Wife adds a document; anyone can encrypt to the key, no approval needed.
    const text = 'Deed to 12 Elm Street, signed 1987';
    const added = await k.addDocument(w.p.wife, id, { name: 'deed.txt', content: utf8ToBytes(text) });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    const doc = added.body;
    expect((await w.p.brother.call('GET', `/api/v1/secrets/${id}/documents`)).body.documents.map((d) => d.name)).toEqual(['deed.txt']);

    // Me asks to read it; Wife and Brother approve with partial decryptions.
    const opened = await k.openDecrypt(w.p.me, id, { target: doc.key.e, document: doc.id, purpose: 'Closing on the sale' });
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    expect(opened.body.request).toMatchObject({ kind: 'decrypt', target: doc.key.e, document: doc.id });
    for (const who of ['wife', 'brother']) expect((await k.approveDecrypt(w.p[who], id, opened.body.digest)).status).toBe(200);
    const { released, plaintext: contentKey } = await k.finishDecrypt(w.p.me, id, opened, doc.key, utf8ToBytes(doc.id));
    expect(released.status, JSON.stringify(released.body)).toBe(200);
    expect(released.body.ciphertext).toBeNull();
    expect(new TextDecoder().decode(await k.readDocument(w.p.me, id, doc.id, contentKey))).toBe(text);

    // Nothing the vault saw, stored or logged holds the key, the content key or the text.
    const seen = seenByVault(w);
    for (const form of forms(await wholeKey(w, id, 'p256'))) expect(seen).not.toContain(form);
    expect(seen).not.toContain(bytesToHex(contentKey));
    expect(seen).not.toContain(text);
    const audit = (await w.p.brother.call('GET', `/api/v1/secrets/${id}/audit`)).body.entries.map((e) => e.kind);
    expect(audit).toEqual(expect.arrayContaining(['key.generation_started', 'key.part_added', 'version.committed', 'document.added', 'request.released']));
  });

  it('generates a key under a private weak place, keeping its sealed copies (R5.4)', async () => {
    const w = await world();
    const k = inPlaceClient(w);
    const place = placeDefinition({ lat_e6: 41878100, lon_e6: -87629800, radius_m: 250 });
    const procedure = { ...twoOfThree, place: { strength: 'weak', who: 'requester', weak: weakPlace(place) } };
    expect((await k.createKey(w.p.me, others(w), { type: 'signing-key', procedure })).committed.body.code).toBe('bad_place_seals');
    const { id, committed } = await k.createKey(w.p.me, others(w), { type: 'signing-key', procedure, place, label: 'Placed key' });
    expect(committed.status, JSON.stringify(committed.body)).toBe(200);
    const view = (await w.p.wife.call('GET', `/api/v1/secrets/${id}`)).body;
    expect(view.status).toBe('active');
    expect(Object.keys(view.place.seals)).toContain(w.p.wife.keyId);
  });

  it('signs with a generated Ed25519 key in two rounds, coordinated by the vault (U2, U3)', async () => {
    const w = await world();
    const k = inPlaceClient(w);
    const { id, committed } = await k.createKey(w.p.me, others(w), { type: 'signing-key', procedure: twoOfThree });
    expect(committed.status, JSON.stringify(committed.body)).toBe(200);
    const { public_key: publicKey } = (await w.p.me.call('GET', `/api/v1/secrets/${id}`)).body;
    const message = utf8ToBytes('I, the family, transfer the boat to Hana.');
    const opened = await w.p.me.call('POST', `/api/v1/secrets/${id}/requests`, { body: { kind: 'sign', purpose: 'Boat title', ephemeral_key: `04${'ab'.repeat(64)}`, target: bytesToHex(message) } });
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    const { digest } = opened.body;
    // Round one: Me commits nonces as the requester; Wife and Brother approve and commit. Once the
    // request is ready, the vault fixes the session and signs for its own leaf. Nonces are sealed to
    // each signer's own key, so each signs whenever they next visit.
    await k.commitToSign(w.p.me, id, digest, { answer: false });
    expect((await k.commitToSign(w.p.wife, id, digest)).body.signing.session).toBeNull();
    // Brother's approval makes it ready, and Me and Wife have committed, so the session is fixed
    // without him: his nonces come too late, and nonces for a fixed session cannot be replaced.
    expect((await k.commitToSign(w.p.brother, id, digest)).body.code).toBe('session_fixed');
    const { session } = (await w.p.me.call('GET', `/api/v1/secrets/${id}/requests/${digest}`)).body.signing;
    expect(session.members.map((m) => m.path)).toHaveLength(3);
    expect((await k.commitToSign(w.p.me, id, digest, { answer: false })).body.code).toBe('session_fixed');
    // Round two.
    let last;
    for (const who of ['brother', 'wife', 'me']) last = await k.signShares(w.p[who], id, digest);
    const view = (await w.p.brother.call('GET', `/api/v1/secrets/${id}/requests/${digest}`)).body;
    expect(view.state, JSON.stringify(last.body)).toBe('released');
    expect(ed25519.verify(hexToBytes(view.signing.signature), message, hexToBytes(publicKey))).toBe(true);
    expect((await w.p.wife.call('GET', `/api/v1/secrets/${id}/requests/${digest}`)).body.signing.mine).toEqual({});

    const seen = seenByVault(w);
    for (const form of forms(await wholeKey(w, id, 'ed25519'))) expect(seen).not.toContain(form);
  });

  it('imports an existing Ed25519 key; its signatures verify under the old public key', async () => {
    const w = await world();
    const k = inPlaceClient(w);
    const seed = ed25519.utils.randomSecretKey();
    const { scalar } = importSeed(seed);
    const { id, committed } = await k.createKey(w.p.me, others(w), { type: 'signing-key', procedure: twoOfThree, mode: 'import', scalar });
    expect(committed.status, JSON.stringify(committed.body)).toBe(200);
    expect((await w.p.me.call('GET', `/api/v1/secrets/${id}`)).body.public_key).toBe(bytesToHex(ed25519.getPublicKey(seed)));
    const message = utf8ToBytes('release 2.0.1');
    const opened = await w.p.wife.call('POST', `/api/v1/secrets/${id}/requests`, { body: { kind: 'sign', purpose: 'Release', ephemeral_key: `04${'ab'.repeat(64)}`, target: bytesToHex(message) } });
    await k.commitToSign(w.p.wife, id, opened.body.digest, { answer: false });
    await k.commitToSign(w.p.me, id, opened.body.digest);
    await k.commitToSign(w.p.brother, id, opened.body.digest);
    for (const who of ['me', 'wife', 'brother']) await k.signShares(w.p[who], id, opened.body.digest);
    const { signing } = (await w.p.me.call('GET', `/api/v1/secrets/${id}/requests/${opened.body.digest}`)).body;
    expect(ed25519.verify(hexToBytes(signing.signature), message, ed25519.getPublicKey(seed))).toBe(true);
  });

  it('changes the procedure of a signing key by re-sharing, keeping its public key', async () => {
    const w = await world();
    const k = inPlaceClient(w);
    const { id } = await k.createKey(w.p.me, others(w), { type: 'signing-key', procedure: twoOfThree });
    const before = (await w.p.me.call('GET', `/api/v1/secrets/${id}`)).body.public_key;
    // A drill works on the key's Ed25519 shares too.
    const drill = await w.openRequest(w.p.wife, id, { kind: 'drill' });
    for (const who of ['me', 'brother']) expect((await w.approve(w.p[who], id, drill.body.digest)).status).toBe(200);
    const rehearsed = (await w.reveal(w.p.wife, id, drill)).released.body;
    expect(rehearsed.drill, JSON.stringify(rehearsed)).toMatchObject({ proven: ['me', 'brother'] });

    const stricter = { ...twoOfThree, require: { all: people('me', 'wife', 'brother') } };
    const change = await w.proposeChange(w.p.me, id, stricter);
    expect(change.status, JSON.stringify(change.body)).toBe(200);
    for (const who of ['wife', 'brother']) await w.approve(w.p[who], id, change.body.digest);
    const applied = await w.reshare(w.p.me, id, change);
    expect(applied.status, JSON.stringify(applied.body)).toBe(200);
    expect(applied.body).toMatchObject({ version: 2, procedure: stricter, public_key: before });
  });

  it('refuses what a key used in place must not do', async () => {
    const w = await world();
    const k = inPlaceClient(w);
    const { id } = await k.createKey(w.p.me, others(w), { type: 'decryption-key', procedure: twoOfThree, mode: 'deal' });
    const ask = (kind, extra = {}) => w.p.me.call('POST', `/api/v1/secrets/${id}/requests`, { body: { kind, purpose: 'x', ephemeral_key: `04${'ab'.repeat(64)}`, ...extra } });
    expect((await ask('reveal')).body.code).toBe('bad_kind');
    expect((await ask('rotate')).body.code).toBe('bad_kind');
    expect((await ask('sign', { target: 'ab' })).body.code).toBe('bad_kind');
    expect((await ask('decrypt', { target: `02${'11'.repeat(32)}`, document: 'doc_0000000000000000' })).body.code).toBe('no_document');
    expect((await ask('decrypt', { target: 'nope' })).body.code).toBe('bad_request');
    // A key cannot be kept by the time witness yet.
    const timed = { ...twoOfThree, time: { witness: 'clock', tz: 'America/Chicago', windows: [{ days: ['mon'], from: '09:00', to: '17:00' }] } };
    expect((await k.createKey(w.p.me, others(w), { type: 'signing-key', procedure: timed })).committed.body.code).toBe('witness_unsupported');
    // Documents belong to decryption keys.
    const signing = await k.createKey(w.p.me, others(w), { type: 'signing-key', procedure: twoOfThree });
    const fake = { id: 'doc_0123456789abcdef', name: 'x', size: 1, key: { e: `02${'11'.repeat(32)}`, iv: '00'.repeat(12), ct: '00'.repeat(32) }, content: 'AA==' };
    expect((await w.p.me.call('POST', `/api/v1/secrets/${signing.id}/documents`, { body: fake })).body.code).toBe('not_a_document_key');
    // A value cannot be generated.
    const value = (await w.p.me.call('POST', `/api/v1/secrets/${w.id}/generate`, { body: { procedure: twoOfThree } })).body;
    expect(value.code).toBe('not_draft');
  });
});
