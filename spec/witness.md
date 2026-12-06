# Time witness protocol

**Draft** (STATUS S6). §1–3 and §6 are built (STATUS W1); §4 arrives with phase 4 and §5 later. The witness runs in a separate Cloudflare account (P5),
so one compromised account cannot release two shares.

The witness holds **one share** of each secret whose procedure has a `time` condition. It releases
that share only when its own clock and its own check of the approvals agree. It never sees
ciphertexts or other shares.

## 1. Keys and versions

- The witness publishes its keys at `GET /.well-known/notjustme-witness.json`:
  - `{ id, sign_key, hpke_key }`;
  - `sign_key` is an Ed25519 public key (hex) for its receipts and releases;
  - `hpke_key` is a P-256 public key (hex, uncompressed) that its shares are wrapped to
    (spec/keys.md), with key label `time:<id>`.
- Both come from one Worker secret, `WITNESS_SECRET`, by HKDF (`witness/src/keys.js`).
- Witness signatures are Ed25519 over the canonical JSON of the payload
  (`packages/core/src/witness-protocol.js`).

A version of a secret whose procedure names the witness reaches it before the vault stores it:

```
POST /v1/secrets/:secret/versions   { "doc": <version document>, "evidence": <evidence> }
→ { "accepted": 1, "digest": "…" }
```

- The **version document** is `{ format: "notjustme-version/1", secret, version, procedure,
  custodians }`, where `custodians` maps each joined person id to their DBA account.
- The committing custodian's device signs it: a `notjustme-version/1` statement
  (spec/statements.md) whose `request` is the document's digest and whose `person` is the signer's
  own id. The statement travels in the body of the dealing call (`statement`), and that call's DPoP
  proof carries its digest as the nonce.
- **Evidence** is what the vault stores for every statement: `{ payload, credential, proof_jws, url }`.
  Anyone can check it again later: the credential and the proof as of `payload.iat`, the proof's
  nonce against the payload's digest, and the credential's revocation status now
  (`src/evidence.js`).
- The witness accepts a version only if the signer is one of its custodians and the procedure names
  this witness. Until phase 4, a later version must keep the procedure and the custodians (a re-key);
  the version statement may then be sent with the re-key call instead.

## 2. Opening receipt

When a request opens, the vault asks the witness to timestamp it:

```
POST /v1/secrets/:secret/receipts   { "request": <request without opened_at> }
→ { "opened_at": 1796570000, "digest": "<digest of the request with that opened_at>", "signature": "…" }
```

The witness signs `{ typ: "notjustme-receipt/1", witness, request: digest, opened_at }` and keeps the
request. Minimum waits and validity periods are measured from this time, so the vault cannot backdate
a request to skip a wait. The vault checks the signature and uses the witness's `opened_at`.

## 3. Release

```
POST /v1/secrets/:secret/requests/:digest/release   { "statements": [<evidence>, …], "wrapped": "<its share, as dealt>" }
→ { typ: "notjustme-witness-release/1", witness, request, path, wrapped, signature }
```

The witness:

1. Finds its own receipt for the request and the version it accepted.
2. Checks every statement's evidence itself (D3): a custodian of that version, the statement sent to
   the vault's or the witness's own statement URL, and no answer from the requester's device.
3. Runs `requestState` (spec/requests.md) with **its own clock**, its own record of uses for rate
   limits, and the procedure without its place condition (the anchor's to judge). Time windows,
   exceptions, validity, the wait, vetoes and approvals are judged here too.
4. If the state is `ready`, it unwraps its share, re-wraps it to the request's `ephemeral_key` with key
   label `request:<digest>` (spec/keys.md §4), and signs the release. For a drill, `wrapped` is null.
   Otherwise it answers `409 not_ready` with the evaluator's failures, which the vault passes on, so
   the refusal names the failed requirement (R2.8).
5. Asking again returns the same release.

Custodians may also send answers, withdrawals and vetoes straight to the witness, so a vault cannot
hide them:

```
POST /v1/secrets/:secret/requests/:digest/statements   { "evidence": <evidence> }
```

## 4. Configuration changes

The witness accepts a new procedure version for a secret only with:

- the change document;
- the approval statements the change needs under the **current** version;
- for a weakening change (D10), proof that the announcement went out at least 7 days earlier (30
  days when a person is removed), in the form of its own earlier receipt of the announcement.

It runs the change classifier itself (spec/changes.md). It refuses any change that it classifies
differently from the vault.

## 5. Countersigned heads

Every hour, and after each release, the vault sends the witness each changed audit-chain head
`{ secret, seq, head }`. The witness checks that the head extends the last head it signed for that
secret, then returns a signature over `notjustme-head/1 ‖ canonical JSON`. Custodians' clients check
witness signatures on the heads they see. A rewritten history therefore needs both the vault and the
witness (R8.4).

## 6. Failure

The witness fails closed (R2.10). If it is unreachable, secrets that need its share cannot be used.
Path-health drills ping it (R9.8), and procedures may put it under an `any` with another path
(T5).
