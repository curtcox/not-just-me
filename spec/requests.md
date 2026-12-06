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
