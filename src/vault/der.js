/**
 * Just enough DER and X.509 to check attestation certificates (STATUS M1, spec/native.md §2): reads
 * tag-length-value nodes, certificates and their extensions, and verifies one certificate's signature
 * with its issuer's key through WebCrypto (ECDSA P-256 and P-384, RSA PKCS#1 v1.5).
 */

/**
 * @typedef {{cls: number, constructed: boolean, tag: number, start: number, body: Uint8Array, bytes: Uint8Array}} Node
 *   cls: 0 universal, 1 application, 2 context-specific, 3 private; bytes is the whole TLV
 */

const fail = (message) => { throw Object.assign(new Error(`bad certificate: ${message}`), { code: 'bad_der' }); };

/**
 * Reads one node at `at`.
 * @param {Uint8Array} buf
 * @param {number} [at]
 * @returns {Node & {end: number}}
 */
export function readNode(buf, at = 0) {
  const start = at;
  if (at >= buf.length) fail('truncated');
  const first = buf[at++];
  const cls = first >> 6;
  const constructed = (first & 0x20) !== 0;
  let tag = first & 0x1f;
  if (tag === 0x1f) {
    tag = 0;
    let b;
    do {
      if (at >= buf.length) fail('truncated tag');
      b = buf[at++];
      tag = tag * 128 + (b & 0x7f);
    } while (b & 0x80);
  }
  if (at >= buf.length) fail('truncated length');
  let length = buf[at++];
  if (length & 0x80) {
    const n = length & 0x7f;
    if (n === 0 || n > 4) fail('unsupported length');
    length = 0;
    for (let i = 0; i < n; i++) length = length * 256 + buf[at++];
  }
  const end = at + length;
  if (end > buf.length) fail('length past end');
  return { cls, constructed, tag, start, body: buf.subarray(at, end), bytes: buf.subarray(start, end), end };
}

/** The children of a constructed node. @param {Uint8Array} body @returns {Node[]} */
export function children(body) {
  const out = [];
  for (let at = 0; at < body.length;) {
    const node = readNode(body, at);
    out.push(node);
    at = node.end;
  }
  return out;
}

/** A node's children, checking it is a universal SEQUENCE (or SET with `tag` 17). */
export function seq(node, tag = 16) {
  if (node.cls !== 0 || node.tag !== tag || !node.constructed) fail(`expected ${tag === 16 ? 'SEQUENCE' : 'SET'}`);
  return children(node.body);
}

/** @param {Uint8Array} body an OBJECT IDENTIFIER's contents @returns {string} */
export function oid(body) {
  const parts = [];
  let value = 0;
  for (const b of body) {
    value = value * 128 + (b & 0x7f);
    if (!(b & 0x80)) { parts.push(value); value = 0; }
  }
  const first = parts.shift() ?? 0;
  return [first < 80 ? Math.floor(first / 40) : 2, first < 80 ? first % 40 : first - 80, ...parts].join('.');
}

/** A non-negative INTEGER or ENUMERATED as a number (attestation fields are small). */
export function int(node) {
  let v = 0;
  for (const b of node.body) v = v * 256 + b;
  return v;
}

/** A BIT STRING's bits (no unused bits allowed). */
export function bits(node) {
  if (node.tag !== 3 || node.body[0] !== 0) fail('expected BIT STRING');
  return node.body.subarray(1);
}

const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

/** UTCTime or GeneralizedTime as milliseconds. */
function time(node) {
  const s = new TextDecoder().decode(node.body);
  const m = node.tag === 23 ? s.match(/^(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)Z$/) : s.match(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)Z$/);
  if (!m) fail('bad time');
  let year = Number(m[1]);
  if (node.tag === 23) year += year < 50 ? 2000 : 1900;
  return Date.UTC(year, Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
}

/**
 * @typedef {object} Certificate
 * @property {Uint8Array} der
 * @property {Uint8Array} tbs the signed bytes
 * @property {string} sigAlg
 * @property {Uint8Array} signature
 * @property {string} serial lowercase hex, without leading zeros
 * @property {Uint8Array} spki the SubjectPublicKeyInfo, whole
 * @property {string} keyAlg
 * @property {string | null} curve
 * @property {Uint8Array} publicKey the key's bits (an uncompressed point for EC keys)
 * @property {number} notBefore
 * @property {number} notAfter
 * @property {Map<string, Uint8Array>} extensions OID → extnValue contents
 */

/** @param {Uint8Array} der @returns {Certificate} */
export function parseCertificate(der) {
  const [tbsNode, algNode, sigNode] = seq(readNode(der));
  const tbs = seq(tbsNode);
  let i = 0;
  if (tbs[0].cls === 2 && tbs[0].tag === 0) i++;
  const serial = hex(tbs[i].body).replace(/^0+(?=.)/, '');
  const validity = seq(tbs[i + 3]);
  const spkiNode = tbs[i + 5];
  const [keyAlgNode, keyBits] = seq(spkiNode);
  const keyAlgParts = seq(keyAlgNode);
  const extensions = new Map();
  for (const node of tbs.slice(i + 6)) {
    if (node.cls !== 2 || node.tag !== 3) continue;
    for (const ext of seq(children(node.body)[0])) {
      const parts = seq(ext);
      extensions.set(oid(parts[0].body), parts[parts.length - 1].body);
    }
  }
  return {
    der, tbs: tbsNode.bytes, sigAlg: oid(seq(algNode)[0].body), signature: bits(sigNode), serial,
    spki: spkiNode.bytes, keyAlg: oid(keyAlgParts[0].body), curve: keyAlgParts[1]?.tag === 6 ? oid(keyAlgParts[1].body) : null,
    publicKey: bits(keyBits), notBefore: time(validity[0]), notAfter: time(validity[1]), extensions,
  };
}

const EC = '1.2.840.10045.2.1';
const RSA = '1.2.840.113549.1.1.1';
const CURVES = { '1.2.840.10045.3.1.7': { name: 'P-256', size: 32 }, '1.3.132.0.34': { name: 'P-384', size: 48 } };
const SIGS = {
  '1.2.840.10045.4.3.2': { kind: 'ecdsa', hash: 'SHA-256' },
  '1.2.840.10045.4.3.3': { kind: 'ecdsa', hash: 'SHA-384' },
  '1.2.840.113549.1.1.11': { kind: 'rsa', hash: 'SHA-256' },
  '1.2.840.113549.1.1.12': { kind: 'rsa', hash: 'SHA-384' },
  '1.2.840.113549.1.1.13': { kind: 'rsa', hash: 'SHA-512' },
};

/** An ECDSA signature from DER (r, s) to the fixed-width form WebCrypto takes. */
function rawSignature(der, size) {
  const [r, s] = seq(readNode(der)).map((n) => {
    const v = n.body[0] === 0 ? n.body.subarray(1) : n.body;
    if (v.length > size) fail('bad signature');
    const out = new Uint8Array(size);
    out.set(v, size - v.length);
    return out;
  });
  const out = new Uint8Array(size * 2);
  out.set(r);
  out.set(s, size);
  return out;
}

/**
 * Whether `cert` is signed by `issuer`'s key.
 * @param {Certificate} cert
 * @param {Certificate} issuer
 */
export async function signedBy(cert, issuer) {
  const sig = SIGS[cert.sigAlg];
  if (!sig) fail(`unsupported signature ${cert.sigAlg}`);
  if (sig.kind === 'ecdsa') {
    const curve = issuer.keyAlg === EC && CURVES[issuer.curve];
    if (!curve) return false;
    const key = await crypto.subtle.importKey('spki', issuer.spki, { name: 'ECDSA', namedCurve: curve.name }, false, ['verify']);
    return crypto.subtle.verify({ name: 'ECDSA', hash: sig.hash }, key, rawSignature(cert.signature, curve.size), cert.tbs);
  }
  if (issuer.keyAlg !== RSA) return false;
  const key = await crypto.subtle.importKey('spki', issuer.spki, { name: 'RSASSA-PKCS1-v1_5', hash: sig.hash }, false, ['verify']);
  return crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, cert.signature, cert.tbs);
}

/**
 * Checks a chain, leaf first, up to one of `roots` (DER). The last certificate must be, or be signed
 * by, a root; each other must be signed by the next. Validity is checked for all but the leaf, whose
 * dates the device's key store sets.
 * @param {Uint8Array[]} chain
 * @param {Uint8Array[]} roots
 * @param {number} now
 * @returns {Promise<Certificate[]>}
 */
export async function verifyChain(chain, roots, now) {
  if (!chain.length || chain.length > 10) fail('chain length');
  const certs = chain.map(parseCertificate);
  for (let i = 0; i < certs.length - 1; i++) {
    if (!(await signedBy(certs[i], certs[i + 1]))) fail(`certificate ${i} is not signed by the next`);
  }
  for (const c of certs.slice(1)) if (now < c.notBefore || now > c.notAfter) fail('certificate expired or not yet valid');
  const top = certs[certs.length - 1];
  const rootCerts = roots.map(parseCertificate);
  const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
  const anchored = rootCerts.some((r) => same(r.spki, top.spki)) || (await Promise.all(rootCerts.map((r) => signedBy(top, r).catch(() => false)))).some(Boolean);
  if (!anchored) fail('chain does not reach a trusted root');
  return certs;
}
