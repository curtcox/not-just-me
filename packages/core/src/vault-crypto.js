/**
 * Dealing a secret and recovering it (master plan §3.1, §3.2; spec/keys.md §3–4). The creator's
 * client deals: it encrypts the value under a fresh data key, splits the data key over the
 * procedure's effective tree, and wraps each leaf's share to its holder's keys. The requester's
 * client recovers: holders re-wrap their shares to the request's ephemeral key, and the requester
 * combines them. The vault runs neither; it only checks the shape of what it stores, and unwraps
 * and re-wraps its own one share.
 */
import { gcm } from '@noble/ciphers/aes.js';
import { extract, expand } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { effectiveTree } from './procedure.js';
import { leaves, randomElement, reconstruct, share, toBytes } from './sharing.js';
import { unwrapShare, wrapShare } from './keys.js';

const DATA_INFO = utf8ToBytes('notjustme-data/1');
const dataAad = (secret, version) => utf8ToBytes(JSON.stringify(['notjustme-data/1', secret, version]));
const aesKey = (dataKey) => expand(sha256, extract(sha256, toBytes(dataKey), DATA_INFO), DATA_INFO, 32);

/**
 * Encrypts a value under a data key (a field element), bound to the secret and version.
 * @param {bigint} dataKey
 * @param {Uint8Array} plaintext
 * @param {{secret: string, version: number}} where
 * @returns {{iv: string, ct: string}} hex
 */
export function encryptValue(dataKey, plaintext, { secret, version }) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return { iv: bytesToHex(iv), ct: bytesToHex(gcm(aesKey(dataKey), iv, dataAad(secret, version)).encrypt(plaintext)) };
}

/**
 * Decrypts a value. Throws if the key or the binding is wrong.
 * @param {bigint} dataKey
 * @param {{iv: string, ct: string}} ciphertext
 * @param {{secret: string, version: number}} where
 */
export function decryptValue(dataKey, { iv, ct }, { secret, version }) {
  return gcm(aesKey(dataKey), hexToBytes(iv), dataAad(secret, version)).decrypt(hexToBytes(ct));
}

/** The receiving-key label at which a holder's share is re-wrapped for one request. */
export const releaseKey = (digest) => `request:${digest}`;

/**
 * @typedef {{key_id: string, public_key: string, label?: string}} LeafKey a registered key, hex public key
 * @typedef {{path: string, holder: string, key: string, key_id: string, wrapped: string}} WrappedShare
 */

/**
 * Which registered keys receive a leaf: the vault's key for the vault, every key of the person for
 * `person:x` (any of their authenticators), the key labelled `a` for `person:x#a`, or the time
 * witness's key for `time:w`, or the anchor's key (labelled `anchor-a` on its owner's account) for
 * `place:a`.
 * @param {{holder: string, key: string}} leaf
 * @param {{vault: LeafKey, people: Record<string, LeafKey[]>, witnesses?: Record<string, LeafKey>, anchors?: Record<string, LeafKey>}} keys
 * @returns {LeafKey[]}
 */
export function receiversOf(leaf, keys) {
  if (leaf.holder === 'vault') return [keys.vault];
  if (leaf.holder.startsWith('time:')) {
    const witness = keys.witnesses?.[leaf.holder.slice(5)];
    return witness ? [witness] : [];
  }
  if (leaf.holder.startsWith('place:')) {
    const anchor = keys.anchors?.[leaf.holder.slice(6)];
    return anchor ? [anchor] : [];
  }
  if (!leaf.holder.startsWith('person:')) throw new Error(`${leaf.holder} is not supported yet`);
  // An anchor's key is on its owner's account, but receives only the anchor's own share.
  const own = (keys.people[leaf.holder.slice(7)] || []).filter((k) => !k.label?.startsWith('anchor-'));
  const label = leaf.key.includes('#') ? leaf.key.slice(leaf.key.indexOf('#') + 1) : null;
  return label ? own.filter((k) => k.label === label) : own;
}

/**
 * Deals a value under a procedure.
 * @param {{secret: string, version: number, procedure: any, value: Uint8Array, keys: {vault: LeafKey, people: Record<string, LeafKey[]>, witnesses?: Record<string, LeafKey>, anchors?: Record<string, LeafKey>}, dataKey?: bigint}} input
 * @returns {{ciphertext: {iv: string, ct: string}, shares: WrappedShare[]}}
 */
export function deal({ secret, version, procedure, value, keys, dataKey = randomElement() }) {
  const tree = effectiveTree(procedure);
  const values = share(tree, dataKey);
  const shares = [];
  for (const leaf of leaves(tree)) {
    const receivers = receiversOf(leaf, keys);
    if (!receivers.length) throw new Error(`no registered key for ${leaf.key}`);
    for (const r of receivers) {
      const wrapped = wrapShare(hexToBytes(r.public_key), values.get(leaf.path), { secret, version, path: leaf.path, key: leaf.key });
      shares.push({ path: leaf.path, holder: leaf.holder, key: leaf.key, key_id: r.key_id, wrapped: bytesToHex(wrapped) });
    }
  }
  return { ciphertext: encryptValue(dataKey, value, { secret, version }), shares };
}

/**
 * A holder's step: unwrap its share with its leaf key and re-wrap it to the request's ephemeral key.
 * @param {{secret: string, version: number, share: WrappedShare, secretKey: Uint8Array, ephemeralKey: string, digest: string}} input
 * @returns {string} hex
 */
export function rewrapForRequest({ secret, version, share: s, secretKey, ephemeralKey, digest }) {
  const value = unwrapShare(secretKey, hexToBytes(s.wrapped), { secret, version, path: s.path, key: s.key });
  return bytesToHex(wrapShare(hexToBytes(ephemeralKey), value, { secret, version, path: s.path, key: releaseKey(digest) }));
}

/**
 * The requester's step: open the re-wrapped shares, rebuild the data key and decrypt.
 * @param {{secret: string, version: number, procedure: any, digest: string, releases: {path: string, wrapped: string}[], ephemeralSecretKey: Uint8Array, ciphertext: {iv: string, ct: string}}} input
 * @returns {Uint8Array}
 */
export function recover({ secret, version, procedure, digest, releases, ephemeralSecretKey, ciphertext }) {
  const values = new Map();
  for (const r of releases) values.set(r.path, unwrapShare(ephemeralSecretKey, hexToBytes(r.wrapped), { secret, version, path: r.path, key: releaseKey(digest) }));
  const dataKey = reconstruct(effectiveTree(procedure), values);
  if (dataKey === null) throw new Error('the released shares do not satisfy the procedure');
  return decryptValue(dataKey, ciphertext, { secret, version });
}
