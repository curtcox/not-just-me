# Leaf keys and wrapped shares

**Draft** (STATUS S6). Implemented by `packages/core/src/hpke.js` and `packages/core/src/keys.js`.

## 1. HPKE suite

Every wrapped value uses HPKE (RFC 9180) base mode, single-shot, with:

| Part | Choice | Id |
|------|--------|----|
| KEM | DHKEM(P-256, HKDF-SHA256) | 0x0010 |
| KDF | HKDF-SHA256 | 0x0001 |
| AEAD | AES-256-GCM | 0x0002 |

The wire form is `enc` (the 65-byte uncompressed ephemeral public key) followed by the AEAD
ciphertext. P-256 is chosen because it is the curve the Secure Enclave, StrongBox and WebCrypto
all support. The implementation is checked against hpke-js in both directions.

## 2. Leaf keys

A leaf key is a P-256 key pair belonging to one holder's authenticator.

- **Web (WebAuthn PRF):** the client asks the authenticator for `prf.eval.first =
  SHA-256("notjustme-leaf-key/1 prf input")`, receives 32 bytes, and derives:
  `okm = HKDF-SHA256(salt = "notjustme-leaf-key/1", ikm = prf, info = context, L = 48)` and
  `sk = (OS2IP(okm) mod (n − 1)) + 1`. The default context is `leaf`. The private key exists only in
  memory while it is in use.
- **Native (phase 8):** the key is generated inside the Secure Enclave or StrongBox, and HPKE's DH
  step is done there.
- The **public key** is registered with the vault once, together with the authenticator's backup
  flags (BE and BS), which decide whether a binding can be non-transferable (master plan §3.4).

## 3. Wrapped shares

A share s at leaf path p, for receiving key k, of secret id i at procedure version v, is wrapped as:

```
HPKE.Seal(pk_k, info = "notjustme-share/1",
          aad = UTF-8(JSON ["notjustme-share/1", i, v, p, k]),
          pt = I2OSP(s, 32))
```

Because the associated data names the secret, the version, the path and the key, a wrapped share
copied to any other position fails to open. The vault stores wrapped shares, but holds none of the
private keys that open them.
