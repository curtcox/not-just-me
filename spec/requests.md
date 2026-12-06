# Request lifecycle

**Draft** (STATUS S6). Implemented by `packages/core/src/requests.js`, which calls the evaluator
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

## 5. Drills and path health (R9.8, STATUS L4)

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

## 6. Rotation, destruction and retention (R1.6, R1.7, P8, STATUS L4)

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
switch, STATUS W3). A substitute after a wait is a removal change: 30 days, decided by the others
(spec/changes.md §2).

## 7. Who can see a secret (R10.3, R10.4, STATUS L5)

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
