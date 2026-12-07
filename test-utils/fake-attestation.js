/**
 * Stand-ins for Android key attestation and App Attest (src/vault/attestation.js), for tests: a
 * small DER encoder, certificates signed with WebCrypto, and the structures Google's KeyMint and
 * Apple's App Attest produce, with each field one a test can change.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { appAttestClientData, attestationChallenge } from '../packages/core/src/attest.js';

// --- DER ----------------------------------------------------------------------------------------

const lengthBytes = (n) => (n < 128 ? [n] : (() => { const b = []; while (n) { b.unshift(n & 255); n = Math.floor(n / 256); } return [0x80 | b.length, ...b]; })());
/** A node: class bits and constructed flag in `lead`, then a tag number. */
function tlv(lead, tag, body) {
  const head = tag < 31 ? [lead | tag] : [lead | 31, ...(() => { const b = [tag & 127]; tag = Math.floor(tag / 128); while (tag) { b.unshift(0x80 | (tag & 127)); tag = Math.floor(tag / 128); } return b; })()];
  return concatBytes(Uint8Array.from(head), Uint8Array.from(lengthBytes(body.length)), body);
}
const cat = (...parts) => concatBytes(...parts.filter(Boolean));
export const der = {
  seq: (...items) => tlv(0x20, 16, cat(...items)),
  set: (...items) => tlv(0x20, 17, cat(...items)),
  int: (n) => { const b = []; do { b.unshift(n & 255); n = Math.floor(n / 256); } while (n); if (b[0] & 0x80) b.unshift(0); return tlv(0, 2, Uint8Array.from(b)); },
  intBytes: (bytes) => tlv(0, 2, bytes[0] & 0x80 ? concatBytes(new Uint8Array([0]), bytes) : bytes),
  enumerated: (n) => tlv(0, 10, Uint8Array.from([n])),
  bool: (v) => tlv(0, 1, Uint8Array.from([v ? 0xff : 0])),
  null: () => tlv(0, 5, new Uint8Array()),
  octets: (bytes) => tlv(0, 4, bytes),
  bits: (bytes) => tlv(0, 3, concatBytes(new Uint8Array([0]), bytes)),
  utf8: (text) => tlv(0, 12, utf8ToBytes(text)),
  time: (ms) => tlv(0, 24, utf8ToBytes(new Date(ms).toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z')),
  oid: (text) => {
    const [a, b, ...rest] = text.split('.').map(Number);
    const out = [40 * a + b];
    for (const n of rest) { const b7 = [n & 127]; let v = Math.floor(n / 128); while (v) { b7.unshift(0x80 | (v & 127)); v = Math.floor(v / 128); } out.push(...b7); }
    return tlv(0, 6, Uint8Array.from(out));
  },
  /** [tag] EXPLICIT */
  explicit: (tag, inner) => tlv(0xa0, tag, inner),
};

// --- Certificates -------------------------------------------------------------------------------

const ECDSA_SHA256 = der.seq(der.oid('1.2.840.10045.4.3.2'));
const name = (cn) => der.seq(der.set(der.seq(der.oid('2.5.4.3'), der.utf8(cn))));
const strip = (b) => { let i = 0; while (i < b.length - 1 && b[i] === 0) i++; return b.slice(i); };

/** A P-256 key pair for a fake CA or leaf. */
export async function ecKey() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey));
  return { ...pair, spki, point: spki.slice(-65) };
}

/** The SubjectPublicKeyInfo of a P-256 point given in hex. */
export const spkiOf = (pointHex) => der.seq(der.seq(der.oid('1.2.840.10045.2.1'), der.oid('1.2.840.10045.3.1.7')), der.bits(hexToBytes(pointHex)));

/**
 * A certificate.
 * @param {{subject: string, issuer: string, spki: Uint8Array, signer: CryptoKey, serial?: number, notBefore?: number, notAfter?: number, extensions?: [string, Uint8Array][]}} o
 */
export async function certificate({ subject, issuer, spki, signer, serial = 1, notBefore = Date.UTC(2020, 0, 1), notAfter = Date.UTC(2045, 0, 1), extensions = [] }) {
  const exts = extensions.length ? der.explicit(3, der.seq(...extensions.map(([id, value]) => der.seq(der.oid(id), der.octets(value))))) : null;
  const tbs = der.seq(der.explicit(0, der.int(2)), der.int(serial), ECDSA_SHA256, name(issuer), der.seq(der.time(notBefore), der.time(notAfter)), name(subject), spki, exts);
  const raw = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signer, tbs));
  const signature = der.seq(der.intBytes(strip(raw.slice(0, 32))), der.intBytes(strip(raw.slice(32))));
  return der.seq(tbs, ECDSA_SHA256, der.bits(signature));
}

/** A root and an intermediate below it. */
export async function fakeCa(label) {
  const root = await ecKey();
  const mid = await ecKey();
  const rootCert = await certificate({ subject: `${label} root`, issuer: `${label} root`, spki: root.spki, signer: root.privateKey });
  const midCert = await certificate({ subject: `${label} intermediate`, issuer: `${label} root`, spki: mid.spki, signer: root.privateKey, serial: 2 });
  return { root, mid, rootCert, midCert };
}

const b64 = (bytes) => btoa(String.fromCharCode(...bytes));

// --- Android key attestation --------------------------------------------------------------------

/**
 * An AndroidKeyStore certificate chain for a leaf key.
 * @param {Awaited<ReturnType<typeof fakeCa>>} ca
 * @param {{account: string, credential_id: string, public_key: string}} key
 * @param {object} [o] fields to change: level, challenge, purposes, noAuth, origin, locked, boot, pkg, digest, serial
 */
export async function androidChain(ca, key, o = {}) {
  const level = o.level ?? 2;
  const tagged = (tag, inner) => der.explicit(tag, inner);
  const appId = der.seq(der.set(der.seq(der.octets(utf8ToBytes(o.pkg ?? 'us.notjustme.app')), der.int(1))), der.set(der.octets(o.digest ?? new Uint8Array(32).fill(0xab))));
  const soft = der.seq(tagged(709, der.octets(appId)));
  const hard = der.seq(
    tagged(1, der.set(...(o.purposes ?? [6]).map(der.int))),
    tagged(2, der.int(3)),
    tagged(10, der.int(1)),
    o.noAuth ? tagged(503, der.null()) : null,
    tagged(702, der.int(o.origin ?? 0)),
    tagged(704, der.seq(der.octets(new Uint8Array(32)), der.bool(o.locked ?? true), der.enumerated(o.boot ?? 0), der.octets(new Uint8Array(32)))),
  );
  const description = der.seq(der.int(300), der.enumerated(level), der.int(300), der.enumerated(level), der.octets(o.challenge ?? attestationChallenge(key.account, key.credential_id)), der.octets(new Uint8Array()), soft, hard);
  const leaf = await certificate({ subject: 'Android Keystore Key', issuer: 'Android intermediate', spki: spkiOf(key.public_key), signer: ca.mid.privateKey, serial: o.serial ?? 7, extensions: [['1.3.6.1.4.1.11129.2.1.17', description]] });
  return { format: 'android-key', chain: [leaf, ca.midCert, ca.rootCert].map(b64) };
}

// --- App Attest -----------------------------------------------------------------------------------

function cbor(value) {
  const head = (major, n) => (n < 24 ? [major << 5 | n] : n < 256 ? [major << 5 | 24, n] : [major << 5 | 25, n >> 8, n & 255]);
  if (value instanceof Uint8Array) return concatBytes(Uint8Array.from(head(2, value.length)), value);
  if (typeof value === 'string') { const b = utf8ToBytes(value); return concatBytes(Uint8Array.from(head(3, b.length)), b); }
  if (Array.isArray(value)) return concatBytes(Uint8Array.from(head(4, value.length)), ...value.map(cbor));
  const entries = Object.entries(value);
  return concatBytes(Uint8Array.from(head(5, entries.length)), ...entries.flatMap(([k, v]) => [cbor(k), cbor(v)]));
}

/**
 * App Attest's attestation of an App Attest key, vouching for a leaf key.
 * @param {Awaited<ReturnType<typeof fakeCa>>} ca
 * @param {{account: string, credential_id: string, public_key: string}} key
 * @param {object} [o] fields to change: appId, aaguid, counter, clientData
 */
export async function appAttestation(ca, key, o = {}) {
  const attestKey = await ecKey();
  const keyId = sha256(attestKey.point);
  const authData = concatBytes(
    sha256(utf8ToBytes(o.appId ?? 'TEAM123456.us.notjustme.app')), Uint8Array.from([0x40]),
    Uint8Array.from([0, 0, 0, o.counter ?? 0]), utf8ToBytes((o.aaguid ?? 'appattest').padEnd(16, '\0')),
    Uint8Array.from([0, keyId.length]), keyId, new Uint8Array(10),
  );
  const clientData = o.clientData ?? appAttestClientData(attestationChallenge(key.account, key.credential_id), key.public_key);
  const nonce = sha256(concatBytes(authData, clientData));
  const cred = await certificate({ subject: 'App Attest key', issuer: 'Apple intermediate', spki: attestKey.spki, signer: ca.mid.privateKey, serial: 9, extensions: [['1.2.840.113635.100.8.2', der.seq(der.explicit(1, der.octets(nonce)))]] });
  const object = cbor({ fmt: 'apple-appattest', attStmt: { x5c: [cred, ca.midCert], receipt: new Uint8Array(4) }, authData });
  return { format: 'apple-appattest', key_id: b64(keyId), object: b64(object) };
}

/** The roots as the vault takes them (base64 DER). */
export const rootsOf = (ca) => [b64(ca.rootCert)];
