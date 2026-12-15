# Leaf keys and wrapped shares

**Draft** (task S6). Implemented by `packages/core/src/hpke.js` and `packages/core/src/keys.js`.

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

## 4. Released shares

To release its share for a request, a holder unwraps it and wraps the same value to the request's
ephemeral key `E` (spec/statements.md §1), with the receiving-key label `request:<digest>`:

```
HPKE.Seal(E, info = "notjustme-share/1",
          aad = UTF-8(JSON ["notjustme-share/1", i, v, p, "request:" ‖ digest]),
          pt = I2OSP(s, 32))
```

A released share therefore opens only with the requester's ephemeral private key, and only for that
request. The vault releases its own share the same way (spec/requests.md §4).

## 5. The value

The value is encrypted with AES-256-GCM under a key derived from the data key `K` (the field element
that the tree shares):

- `key = HKDF-SHA256(salt = "notjustme-data/1", ikm = I2OSP(K, 32), info = "notjustme-data/1", L = 32)`;
- a random 96-bit IV;
- `aad = UTF-8(JSON ["notjustme-data/1", i, v])`;
- plaintext `F ‖ value`, where `F` is the 32-byte **fingerprint key** (§6).

Implemented by `packages/core/src/vault-crypto.js`.

## 6. Verifiable dealing

Without these checks a dealer, and above all a requester re-keying after a reveal, could deal bad
shares or a different value and nobody would notice until the secret was needed (task L1). The
dealer cannot be trusted to deal correctly, but every dealing can be checked.

**Commitments.** The dealer shares `K` with `dealVerifiable` (`packages/core/src/vss.js`) and
publishes Feldman commitments on P-256: for each inner node at path `p` with polynomial coefficients
`a₀ … aₖ₋₁`, the points `Aⱼ = aⱼ·G`. They travel as JSON, `{ "<path>": ["<compressed point hex>", …] }`
(`"00"` for the point at infinity), and are stored with the version.

- The **vault** checks that the commitments describe one consistent dealing over the procedure's
  effective tree (each child node's `A₀` is its parent's polynomial at the child's index) and that
  its own share `s` satisfies `s·G = Σ Aⱼ·xʲ` (`bad_commitments`, `bad_vault_share`).
- A **holder** checks its own share in the same way before releasing it, and refuses a share that
  does not match.
- The **requester** checks every released share and names the bad ones instead of recovering a
  wrong key.

The commitments reveal `K·G`, never `K`.

**Fingerprint.** The value carries `fingerprint = HMAC-SHA256(F, "notjustme-fingerprint/1" ‖ value)`
in hex, stored with the version and included in its version document (spec/witness.md §1). `F` is
random at the first version and travels sealed with the value, so whoever recovers the value also
recovers `F`, and a re-key or change deals the same `F` again. The vault and the time witness refuse a
version whose fingerprint differs from the version before (`fingerprint_changed`). A requester
checks the value against it on every recovery. A dealer who swaps the value would need a key `F'`
with `HMAC(F', value') = fingerprint`, which they cannot find. A swap is therefore detected at the
next recovery at the latest; the earlier version's ciphertext and shares remain stored. Since `F`
is random and secret, the fingerprint says nothing about a short value such as a PIN.

## 7. Bindings (task L3, R6, D8)

Implemented by `src/vault/bindings.js`.

- A **person-level leaf** (`person:x`) is wrapped to every enabled key of the person, so it is
  **transferable**: a key added later receives shares from the next version. A secret announces each
  new key of its custodians in its audit chain (`custodian.key_added`, with `receives_from`), and the
  key receives shares only `TRANSFER_DELAY_MS` (7 days) after that, unless its owner holds no share
  yet (R6.5). The vault serves `/keys` for a secret with that rule applied, and checks dealings
  against it.
- A **label-bound leaf** (`person:x#label`) goes only to the key with that label. Labels are never
  reused, even after a key is disabled, so if the key is device-bound (`backup_eligible` false) the
  binding is **non-transferable** (R6.3).
- **Disabling** a key (`POST /me/keys/:key/disable`) takes effect at once on every secret of its owner
  (`custodian.key_disabled`): the vault stops serving shares wrapped to it and leaves it out of new
  versions (R6.7).
- **Final loss (D8).** If only non-transferable leaves can satisfy a procedure, a version under it is
  refused (`final_loss_consent`) until every person it names has consented to that procedure's digest
  (`POST /secrets/:id/consent { procedure }`, `custodian.consented_final_loss`). The vault keeps the
  last four procedures someone consented to, and the secret's view lists those not in force as
  `final_loss: [{digest, procedure, consented, missing}]`, so each person named can read what they
  are agreeing to and agree from their own device.
- **In the app.** The builder lets the owner choose, per person, any of their keys, only the key with
  one label (marked when it stays on its device), or all of their labelled keys together. When the
  vault answers `final_loss_consent`, the app asks the person here to agree, records it, and names
  who else must agree; the value stays in the form until the version is locked.
