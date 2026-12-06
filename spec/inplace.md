# Keys used in place

**Draft** (STATUS U1–U4). A key that is *used in place* (D4) is never revealed: it decrypts or signs
under its procedure, and nobody (no person, device, server or company) ever holds the whole key.

Implemented by:

- `packages/core/src/threshold-decrypt.js` (decryption);
- `packages/core/src/threshold-sign.js` (signing, from spike S3);
- `packages/core/src/reshare.js` (generation);
- `src/vault/in-place.js` and `src/vault/releasing.js` (the vault's part).

Tests: `src/vault/in-place-flow.test.js`.

## 1. Types

A secret's `type` is fixed when it is created:

| Type | Group | Requests | Used how |
|------|-------|----------|----------|
| `value` | P-256 | reveal, drill, change, rotate, destroy | Revealed to the requester (spec/requests.md) |
| `decryption-key` | P-256 | decrypt, drill, change, destroy | Decrypts one ciphertext per request |
| `signing-key` | Ed25519 | sign, drill, change, destroy | Signs one message per request |

**The key is the data key.** A key's shares are dealt verifiably (spec/keys.md §6) in its group. The
root commitment s·B is its **public key** (`public_key` in the secret's view). Because re-sharing
(spec/sharing.md §6) keeps the data key, a procedure change keeps the public key.

A key cannot be revealed, re-keyed or rotated, and a change to it is always re-shared. The time
witness and anchors do not take part in keys yet, so a key's procedure may have neither
(`witness_unsupported`).

A request names what it uses the key on, in its `target`, so approvers approve exactly that:

| Request | `target` |
|---------|----------|
| `decrypt` | The ciphertext's ephemeral point E (compressed hex) |
| `sign` | The message (hex, at most 4 KiB) |

A decrypt request may also name a `document` (§5). The request's digest covers both fields.

## 2. Threshold decryption (U1)

**Encryption** is ECIES to the public key P, and anyone can do it:

1. Pick a fresh e.
2. Compute E = e·G and Z = e·P.
3. The content key is HKDF-SHA-256 over Z, with E as salt and `notjustme-ecies/1` as info.
4. Encrypt with AES-256-GCM, with optional associated data (for a document, its id).

**Decryption.** A holder of leaf l, once it approves, sends Dₗ = sₗ·E with a Chaum–Pedersen proof:

- c = H(`notjustme-partial/1|digest|path|`, Cₗ, E, Dₗ, k·G, k·E);
- z = k + c·sₗ.

Cₗ is the leaf's commitment. The holder wraps (Dₗ, c, z) to the request's ephemeral key with HPKE
(info `notjustme-partial/1`), and sends it as a `notjustme-release/1` statement. The vault adds its
own partial at release.

The requester:

1. checks every proof (a bad one is named, `BadPartialError`);
2. combines Z = Σ wₗ·Dₗ over a qualifying set;
3. decrypts.

Z opens that one ciphertext and nothing else. The vault never holds Z, because every partial but its
own is wrapped to the requester (D2).

## 3. Threshold signing (U2)

FROST (RFC 9591) over a qualifying set, with each signer's session share s′ₗ = wₗ·sₗ·λₗ⁻¹
(done/spike-s3-threshold-signing.md). Signatures are standard Ed25519. The vault coordinates:

1. **Round one.** Each signer (approvers, and the requester) sends `notjustme-sign-commit/1` with
   nonce commitments for each of its leaves, at any time while the request is open. Its nonces are
   sealed with HPKE (info `notjustme-nonces/1`) to the signer's own leaf key and kept with the
   request, so the signer can finish on a later visit.
2. **The session.** Once the request is ready, the vault takes the committed leaves of people who
   count (approvers and the requester), adds its own fresh commitment, and fixes the session if they
   satisfy the procedure. The session holds its members, their FROST identifiers and factors, and the
   commitment list. The vault signs for its own leaf at once; its nonces never leave memory. After
   that, commitments are refused (`session_fixed`).
3. **Round two.** Each member sends `notjustme-sign-share/1` with the session id and its signature
   share. The vault checks each share against verifying shares from the key's commitments, never
   from the signer. It then deletes that signer's sealed nonces, so it can never hand them out again.
4. **The signature.** With every member's share, the vault aggregates, checks the result with the
   public key, and records `request.signed`. The signature is in the request's view. The request is
   then `released` and counts as a use.

**Nonce reuse.** A signer's nonces are used once:

- noble's `signShare` zeroes them;
- the vault deletes the sealed copy;
- clients also refuse to sign twice with one sealed copy.

A vault that kept a sealed copy could ask a signer to sign again with the same nonces. A client that
remembers what it signed refuses that. This risk is named for the external review (PL5).

If a member never returns, the request expires, and a new request starts a new session.

## 4. Making a key (U3)

- **Dealt.** The owner's client deals a random key like a value, with an empty value
  (`deal({group})`). That client held the key for a moment.
- **Imported.** The client deals an existing key, for example an Ed25519 seed's scalar
  (`importSeed`). Signatures then verify under the key's old public key. Whoever held the key before
  may still hold it.
- **Generated** (distributed key generation). No device ever holds the key:
  1. The owner calls `POST /secrets/:id/generate` with the procedure. The vault fixes the receiving
     keys and lists who must contribute: every person the procedure names.
  2. Each of them deals a random value over the procedure (`generatePart`). Their part goes to
     `POST /secrets/:id/generate/parts`, wrapped with `partKey(key, "gen:<person>")`.
  3. The vault checks each part's commitments and its own piece.
  4. When the last part arrives, the vault adds a part of its own and sums them all (weight one). The
     result is version 1, and the public key is the summed root commitment.

  Only all the contributors together, with the vault, could rebuild the key outside the procedure.
  A contributor who sees the others' commitments first can bias the public key, but cannot choose
  it, which is acceptable for Schnorr and ECIES keys (Gennaro et al., 2007).

## 5. Documents (U4)

A **document** is a file kept under a decryption key:

1. The client encrypts the file with a random content key K, using AES-256-GCM with the document's id
   as associated data.
2. It encrypts K to the key's public key (§2, with the id as associated data).
3. It sends `POST /secrets/:id/documents` with `{id, name, size, key: {e, iv, ct}, content}`, where
   the content is base64, at most 8 MiB.

The vault records who added what (`document.added`) and puts the ciphertext in R2 at
`docs/<secret>/<document>`. Any approver may add a document, because encrypting needs no approval.

To read a document, a custodian opens a decrypt request with `target` set to the document's E and
`document` set to its id. Once released, the custodian recovers K, fetches the ciphertext
(`GET /secrets/:id/documents/:doc`) and decrypts it locally.

Destroying the key deletes every document's content and record (R1.7).

## 6. What no component holds

The phase 5 exit asks that no single component ever logs or holds the whole key. The instrumented
tests check this. They run each flow and search for the key, the content key and the document's text
in:

- every request and response body;
- every stored record, including the audit chain;
- every R2 object;
- every log line.

They search for the key as hex in both byte orders, as decimal and as base64. The key itself is
rebuilt only by the test, from every leaf key.
