/**
 * A small CBOR decoder (RFC 8949) for App Attest's attestation object (src/vault/attestation.js):
 * unsigned and negative integers, byte and text strings, arrays, maps, and the simple values. No
 * indefinite lengths, tags or floats, which the attestation object does not use.
 */

const fail = (message) => { throw Object.assign(new Error(`bad CBOR: ${message}`), { code: 'bad_cbor' }); };

/**
 * @param {Uint8Array} bytes
 * @returns {any} byte strings as Uint8Array, maps as plain objects (keys as strings)
 */
export function decodeCbor(bytes) {
  let at = 0;
  const need = (n) => { if (at + n > bytes.length) fail('truncated'); };
  const length = (info) => {
    if (info < 24) return info;
    const size = { 24: 1, 25: 2, 26: 4, 27: 8 }[info];
    if (!size) fail('indefinite or reserved length');
    need(size);
    let v = 0;
    for (let i = 0; i < size; i++) v = v * 256 + bytes[at++];
    if (v > Number.MAX_SAFE_INTEGER) fail('too large');
    return v;
  };
  const item = (depth) => {
    if (depth > 16) fail('too deep');
    need(1);
    const first = bytes[at++];
    const major = first >> 5;
    const info = first & 31;
    if (major === 7) return { 20: false, 21: true, 22: null }[info] ?? fail('unsupported simple value');
    const n = length(info);
    switch (major) {
      case 0: return n;
      case 1: return -1 - n;
      case 2: need(n); at += n; return bytes.slice(at - n, at);
      case 3: need(n); at += n; return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(at - n, at));
      case 4: return Array.from({ length: n }, () => item(depth + 1));
      case 5: {
        const out = {};
        for (let i = 0; i < n; i++) {
          const key = item(depth + 1);
          out[String(key)] = item(depth + 1);
        }
        return out;
      }
      default: return fail('tags are not supported');
    }
  };
  const value = item(0);
  if (at !== bytes.length) fail('trailing bytes');
  return value;
}
