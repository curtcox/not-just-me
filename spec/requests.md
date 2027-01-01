# Request lifecycle

**Draft** (task S6). Implemented by `packages/core/src/requests.js`, which calls the evaluator
(`packages/core/src/evaluate.js`). Vectors: `spec/vectors/requests.json`.

A request's state is a **pure function** of four inputs:

- the request;
- the procedure version it was opened under;
- the statements accepted for it;
- the time.

The vault, the time witness and every custodian's client therefore derive the same state from the
same audit chain (R2.8).

## 1. States

```
            ┌──────────── veto ───────────► vetoed
            │
 opened ─► open ◄──── withdraw ────┐
            │                      │
            ├── enough approvals ─► ready ─── vault releases ──► released (drill: rehearsed)
            │
            ├── the rest can no longer satisfy it ──► denied
            ├── requester cancels ──► cancelled
            └── expires_at passes ──► expired
```

They are evaluated in this order; the first that applies wins.

| State | When |
|-------|------|
| `released` / `rehearsed` | The vault recorded the release. A drill is checked and signed but releases nothing (R2.12). |
| `cancelled` | The requester cancelled it. |
| `vetoed` | Any custodian vetoed during the request, and the procedure allows vetoes (`wait.veto`). |
| `denied` | Some people denied, and the people who have not denied cannot satisfy `require`. The requester counts only when `self_approval` is on. |
| `expired` | `now ≥ expires_at`. |
| `ready` | The evaluator says every requirement holds. |
| `open` | Otherwise. The evaluator's failures say what is missing (R2.8). |

`ready` is not final. A withdrawal, a veto or time passing (a window closing) can move it back to
`open`. The vault re-evaluates at the moment of release, and so does each witness before releasing
its own share.

## 2. Lifetime

`expires_at = opened_at + wait.min_seconds + ttl`. The default `ttl` is 72 hours, and a secret may set
a shorter one. Answers carry the request digest, so an approval cannot outlive its request (R3.7,
R2.9).

When the opening DBA device credential carries a valid signed `requested_by` origin, the vault
records that origin on the request view and its `request.opened` audit entry. Approvers see it
beside the requester and purpose. This metadata sits outside the protocol request and its digest.
It grants no authority. Requests without that claim omit the field.

## 3. Answers

- Each person's **latest** answer counts, ordered by `iat`. A withdrawal removes that person's answer.
- A **denial** counts as "not approving". It ends the request only when the procedure can no longer be
  satisfied. A per-procedure option to let one denial end any request (R3.6) is left for phase 4.
- A **veto** ends the request. A request whose procedure has no wait can still be vetoed until it is
  released.

## 4. Release

When a request is `ready`:

1. The requester asks each holder for its share.
2. Each holder re-evaluates the request, then sends a `notjustme-release/1` statement whose share is
   wrapped to `E`.
3. The vault releases its own policy share last.
4. It records `released`, and the requester's client reconstructs the value (master plan §3.2).

Each share is bound to this request's digest, so a share released for one request cannot be used
for another.

## 5. Drills and path health (R9.8, task L4)

A drill is judged like a use but reveals nothing. Instead of releasing shares, each holder sends a
`notjustme-possession/1` statement `{ holder, proofs: { "<leaf path>": { r, z } } }`: a Schnorr proof
that it knows the share whose value commitment the version publishes (spec/keys.md §6), bound to the
request's digest and the leaf path (`packages/core/src/possession.js`). The vault checks every proof
(`bad_proof`) and records when each person last proved one.

When the requester finishes a ready drill, the vault counts proven shares in place of released
ones, and the drill ends `rehearsed` with what it found: the people involved who proved they can
open their shares, those who did not, and whether the proven ones could open the secret together.
A holder who lost the key their share is wrapped to cannot prove it, so the drill finds a dead path
before the secret is needed.

The secret's view carries its **health**: when each person last proved their share, whether the
people proven so far could open it (the vault, the time witness and anchors counted as working),
and **depends_on**, the people without whom nobody could open it (T5).

## 6. Rotation, destruction and retention (R1.6, R1.7, P8, task L4)

- **Rotate** (`kind: "rotate"`) is judged as a use. Nothing is released for it (`no_release`,
  `not_a_use`). Once it is ready, its requester deals a new value under the same procedure as the next
  version (`POST …/rotate`), with a new fingerprint key; this is the one version whose fingerprint may
  differ from the one before (spec/keys.md §6).
- **Destroy** (`kind: "destroy"`) is announced to everyone and waits at least 7 days (or the
  procedure's wait if longer), during which any custodian can veto. The proposer's request counts as
  their approval. Once it is ready, `POST …/destroy` deletes every version's ciphertext, shares and
  commitments and all re-sharing contributions. The secret's status becomes `destroyed`, no request
  can open, and the audit chain records `secret.destroyed` with the versions deleted.
- **Retention (P8).** Two years after destruction (`delete_after`), the vault deletes the secret's
  requests, versions and custodians at its next access. Its audit chain keeps only each entry's
  `seq`, `prev` and `hash`.

Rotating or destroying a secret kept by a time witness is refused for now (`witness_unsupported`).

**Succession** (R9.5, R9.6) is set in advance with the pieces above. Inheritance is an alternative path
such as `any: [usual rule, all(successor, liveness of the owner after N days)]` (a dead man's
switch, task W3). A substitute after a wait is a removal change: 30 days, decided by the others
(spec/changes.md §2).

## 7. Who can see a secret (R10.3, R10.4, task L5)

Seeing a secret is separate from approving. A custodian has a `role`:

- **approver** (the default): may be named in the procedure, ask, answer and veto. Approvers are
  invited before the first version; later ones join through a change (spec/changes.md §2).
- **observer**: sees the procedure, requests, their state and the audit chain, and receives
  notices, but cannot ask, answer, veto, contribute or prove (`observer`, 403). An observer holds no
  share and cannot be named in a procedure. The owner may invite one at any time.

The owner stops someone seeing the secret at once with `POST /secrets/:id/custodians/:person/remove`
(audited as `custodian.removed`). This applies to observers, and to anyone the procedure in force no
longer names; removing someone it names is a removal change first (`named_in_procedure`). The owner
cannot remove themselves. Retention after destruction is §6.

## 8. Duress answers (R3.12, P6, T8, task PL3)

Implemented in `src/vault/duress.js`; tested in `src/vault/duress-flow.test.js` and
`frontend/tests/roles.spec.js`.

**PINs.** A person may set two approval PINs of 4 to 8 digits: an ordinary one and a duress one.
They must differ. The vault keeps them as PBKDF2-SHA-256 hashes (100,000 iterations, a random salt)
in the person's own record, apart from their profile, which only says whether PINs are set. Changing
them needs the current ordinary PIN. Once set, every approval sends one in the `X-NJM-PIN` header of
the statement call. The PIN is not part of the signed statement, so it never enters evidence or the
audit chain. A missing PIN is refused (401 `pin_required`), a wrong one too (403 `wrong_pin`), and
five wrong PINs in a row lock approvals for 15 minutes (429 `pin_locked`). A denial needs no PIN.

**A duress answer** is an approval made with the duress PIN. The statement is stored and shown
exactly like any approval, and the audit chain records the same `statement.accepted` entry. In
addition, the request records, apart from its statements:

- who answered under duress, and when;
- the **hold**: the request cannot be `ready` until 24 hours after the duress answer. Until then its
  failures include `{requirement: "wait", code: "waiting"}`, worded like a procedure's wait;
- the **alerted** custodians: those the person chose for this secret (`PUT /secrets/:id/duress`),
  or, if they chose nobody, every joined approver but them. Never the requester.

The alerted custodians get a Web Push notice at once, free of charge and not recorded in the audit
chain. Their view of the request has `duress: {person, at, hold_until}`; everyone else's has `null`.
A veto from any of them, sent after the duress answer, ends the request (`vetoed`), whether or not
the procedure allows vetoes. If nobody stops it, the request continues as usual after the hold.

**What a coercer can still notice:** a wait that the procedure does not have, and, if it is stopped,
which custodian stopped it. The app does not explain the hold. A coercer who knows the procedure well
may suspect it; they cannot tell it apart from the hold an operator might add, and they cannot get
the secret any sooner.

## 9. Procedure-only DBA gates (K4)

Create a `procedure-only` secret, invite its custodians, and read its webhook URL and public
P-256 JWK from the draft screen. The API returns the JWK to the owner through
`GET /api/v1/secrets/:id/gate`. Register the exact URL and JWK as a webhook gate in the owner's
DBA account. Use `on_timeout: deny` on its grant and have the protected service supply the method,
URL and `body_sha256` to DBA's online authorization API. The setup screen locks the chosen
procedure and registered gate ID with a signed version statement. The private callback key stays
in the vault. The version holds neither a value nor any shares.

DBA posts its signed `gate.request` to `POST /api/v1/secrets/:id/gate/events`. The vault checks
the issuer, audience, deadline, owner, gate ID, fail-closed timeout policy, and callback origin.
It requires the signed HTTP action binding. The request's `target` hashes the canonical event
binding (issuer, webhook audience, account, gate ID, request ID, entry, deadline, device ID,
action, service audience, resource, method, URL and body SHA-256). Approvals sign the request
digest that includes this target. The approval screen shows the DBA matching number and the
action fingerprint. The full protected URL is used for hashing and stays out of the stored
request. A repeated delivery can reopen no request and cannot change the action it names.

Custodians answer with their own signed statements through the regular request flow. A time
witness, when configured, independently timestamps and judges the same request digest. It signs
a release with no wrapped share. When a request is ready, the requester can release the approval
for that action. The vault queues a signed `allow` callback only after recording the release.
Denial, veto, cancellation and vault expiry queue `deny`. At the DBA deadline, any unsent answer
is dropped and the DBA grant's `deny` timeout applies. The vault retries transient delivery
failures with bounded backoff and sends its decision only to the signed callback on the DBA issuer.
The protected service still has to obtain DBA's approval for that exact action.

Procedure changes use the existing strengthening and weakening classifier, waits, and vetoes.
The gate ID and secret kind are fixed for the lifetime of the secret. A different gate requires
its own new procedure-only secret and DBA registration. Time witnesses and weak places work
without shares. So do places with an anchor, which then says whom it saw instead of releasing a share,
and the service gets that as signed evidence (spec/anchors.md §6).
