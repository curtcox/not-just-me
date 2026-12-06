# Time witness protocol

**Draft** (STATUS S6). Built in phase 3 (W). The witness runs in a separate Cloudflare account (P5),
so one compromised account cannot release two shares.

The witness holds **one share** of each secret whose procedure has a `time` condition. It releases
that share only when its own clock and its own check of the approvals agree. It never sees
ciphertexts or other shares.

## 1. Keys and enrolment

- The witness publishes its keys at `/.well-known/notjustme-witness.json`:
  - `{ id, sign_key, hpke_key, since }`;
  - `sign_key` is an Ed25519 key for its receipts and countersignatures;
  - `hpke_key` is a P-256 key that shares are wrapped to (spec/keys.md).
- When a secret is created, its time share is wrapped to `hpke_key` with the usual AAD and stored by
  the vault. The witness keeps only its private keys and, for each secret, the procedure versions it
  has accepted (§4).

## 2. Opening receipt

When a request opens, the vault asks the witness to timestamp it:

```
POST /v1/receipts   { "request": <request without opened_at> }
→ { "opened_at": 1796570000, "request": "<digest of the request with that opened_at>", "sig": "…" }
```

The witness signs `notjustme-receipt/1 ‖ digest`. Minimum waits and validity periods are measured from
this time, so the vault cannot backdate a request to skip a wait.

## 3. Release

```
POST /v1/release   { "request": <request>, "receipt": …, "statements": [ … ], "wrapped_share": … }
```

The witness:

1. Checks its own receipt, and that `procedure_version` is a version it accepted for the secret.
2. Accepts the statements itself, exactly as the vault does (spec/statements.md §3, D3). It fetches
   credential status from DBA directly.
3. Runs `requestState` (spec/requests.md) with **its own clock** and the people part of the
   procedure. Rate limits and place are the vault's and the anchor's to judge. The time conditions,
   the wait and vetoes are its own.
4. If the state is `ready`, it unwraps its share, re-wraps it to `ephemeral_key` with the digest as
   AAD, and returns a `notjustme-release/1` statement signed by `sign_key`. Otherwise it returns the
   evaluator's failures.
5. It appends the decision to its own log (§5).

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
