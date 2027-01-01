# Requests and statements

**Draft** (task S6). Implemented by `packages/core/src/statements.js`. Vectors:
`spec/vectors/statements.json`.

## 1. Request

A request asks to use one secret once (R2.9).

```json
{ "format": "notjustme-request/1", "secret": "sec_…", "procedure_version": 3, "kind": "reveal",
  "purpose": "Pay the property tax", "requester": "me", "requester_device": "dev_…",
  "ephemeral_key": "04…", "opened_at": 1796570000, "nonce": "…" }
```

| Member | Meaning |
|--------|---------|
| `kind` | `reveal`, `decrypt`, `sign`, `document` or `drill` (R2.12: checked, never released) |
| `procedure_version` | The version current when the request opened. The request is judged by it to the end (R7.4). |
| `ephemeral_key` | The requester's fresh P-256 HPKE public key `E`, uncompressed, lowercase hex. Released shares are wrapped to it. |
| `opened_at` | Seconds since the epoch, from the time witness's receipt when the procedure has one (spec/witness.md), else from the vault |
| `purpose` | At most 500 characters. Shown to every approver (R3.5). |

All members are required, and unknown members are an error. A procedure-only `gate` request
replaces `ephemeral_key` with `target` (the protected action binding digest) and `gate_expires_at`
(the signed DBA entry deadline in epoch seconds). Both fields are included in the request digest.
See [Procedure-only DBA gates](requests.md#9-procedure-only-dba-gates-k4).

**Digest.** `request digest = base64url(SHA-256(canonical JSON of the request))`, with no padding.
Canonical JSON is defined in `packages/core/src/audit.js`: sorted keys, no whitespace, integers only.
Every statement names the request by this digest.

**Matching number (R3.10).** `((d[0] << 8) | d[1]) mod 100`, as two digits, where `d` is the digest's
bytes. The requester's screen and every approval prompt show it. An approver who sees a different
number from the one the requester read out denies the request.

## 2. Statements

A statement is a payload that a device signs with its DBA device key: a DBA device statement
(`dba-statement+jwt`, DBA's spec/credential.md §10, from the browser SDK's `signStatement` or
`dba statement`), sent as the `DBA-Statement` header of the call that carries the payload. Its signed
payload must be the payload exactly (canonical JSON, §1), and it must be signed by the key of the
call's own credential. Every payload has:

| Member | Meaning |
|--------|---------|
| `typ` | One of the types below |
| `aud` | `notjustme.us` (production) or `staging.notjustme.us` |
| `request` | The request digest |
| `iat` | Seconds since the epoch. The vault accepts a statement at most 300 s old and at most 30 s in the future. |
| `jti` | Random and unique. Each is accepted once. |
| `device` | The DBA device id whose key signed the statement |

| `typ` | Further members | Meaning |
|-------|-----------------|---------|
| `notjustme-answer/1` | `person`, `answer`: `approve` or `deny` | A custodian's answer (R3.1, R3.6) |
| `notjustme-withdraw/1` | `person` | Cancels that person's earlier answers until they answer again (R3.7) |
| `notjustme-veto/1` | `person` | Stops the request during its wait (D10, R2.11) |
| `notjustme-version/1` | `person` | Signs a version document; `request` is its digest, not a request's (spec/witness.md §1) |
| `notjustme-place/1` | `person`, `cell`, `accuracy_m` | Weak place evidence: the name of the cell the person's phone says it is in (32 hex digits, spec/procedure.md §3.1), and its accuracy in whole metres. It counts only if `accuracy_m` is no more than the place's radius. No coordinates (R5.4). Shown as weak: a phone can be made to lie (R5.2) |
| `notjustme-presence/1` | `person`, `anchor`, `code`, optional `via` | The person read this code from an anchor (spec/anchors.md §2) |
| `notjustme-sensed/1` | `person`, `anchor`, `nonce` | The person's phone answers an anchor's challenge (spec/anchors.md §5). The anchor must also see and hear it |
| `notjustme-place-proof/1` | `person`, `anchor`, `method`: `code` or `camera-sound`, `seen` | An anchor without a share observed this person's phone; `seen` is the `jti` of the person's statement (spec/anchors.md §6). Signed by the anchor's device, and kept apart from the people's statements |
| `notjustme-release/1` | `holder`, `wrapped` | A holder's leaf share, re-wrapped to `E` with the digest as AAD (spec/keys.md §3) |

Changes to procedures use the same envelope, with `request` set to the digest of the change
(spec/changes.md).

## 3. Acceptance

The vault, and each witness for the statements it relies on, accepts a statement only if every
check passes. A failed check refuses the statement and records the reason in the audit chain.

1. The signature verifies against the device key in the signer's DBA credential, and the credential
   is unrevoked.
2. `typ` is known, and every member it needs is present.
3. `aud` is this deployment, and `request` is the digest of an open request.
4. `iat` is fresh (§2), and `jti` has not been seen.
5. `device` is one of `person`'s devices bound to the secret (R3.2).
6. An answer does not come from `requester_device`, even when the procedure counts the requester's
   own approval (R3.4: it needs a different factor).

Accepted statements go to the request lifecycle (spec/requests.md). They are evidence, not decisions:
the evaluator decides.
