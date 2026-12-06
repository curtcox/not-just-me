# Procedure format (`notjustme-procedure/1`)

**Draft** (STATUS S6). Implemented by `packages/core/src/procedure.js`. Vectors:
`spec/vectors/procedure.json`.

A **procedure** says what it takes to use a secret. It has two parts:

- `require`: a tree of **holders** whose shares are needed. This part is enforced by cryptography
  (master plan §3.1).
- **Conditions** (`time`, `place`, `wait`, `rate`, `purpose`, `self_approval`): enforced by the
  holder of the matching share, which refuses to release it.

## 1. Document

```json
{
  "format": "notjustme-procedure/1",
  "id": "everyday",
  "label": "Everyday use",
  "require": { "all": [ { "person": "me" }, { "person": "wife" }, { "person": "brother" } ] },
  "time": { "witness": "chicago-clock", "tz": "America/Chicago",
            "windows": [ { "days": ["mon", "tue", "wed", "thu", "fri"], "from": "09:00", "to": "17:00" } ],
            "applies_to": "approvals_and_release" },
  "place": { "strength": "witnessed", "anchor": "parents-house", "who": "requester" },
  "wait": { "min_seconds": 0, "veto": "any_custodian" },
  "rate": { "max": 1, "per_days": 30 },
  "purpose": "required",
  "self_approval": false
}
```

Unknown members are an error, so a later version cannot be misread as this one.

## 2. The `require` tree

A node is exactly one of:

| Node | Meaning | Members |
|------|---------|---------|
| `{ "all": [n, …] }` | Every child (AND) | 1–16 children |
| `{ "any": [n, …] }` | At least one child (OR) | 1–16 children |
| `{ "threshold": k, "of": [n, …] }` | At least `k` children | 1 ≤ k ≤ children ≤ 16 |
| `{ "person": id, "factors"?: f }` | That custodian's approval | `factors`: an optional tree of `{ "authenticator": id }` leaves using the same three node types. It defaults to "any of the person's enrolled authenticators". |

Limits: depth at most 8, and at most 64 holder leaves after the conditions add theirs. Ids match
`^[a-z0-9][a-z0-9_-]{0,63}$`.

**One holder counts once (R3.3).** For every `all` node and every `threshold` node with `k ≥ 2`,
the sets of holders under different children must be disjoint. Otherwise one person could satisfy
two children. `any` nodes may repeat holders across children. `all(any(me, wife), any(me, brother))`
is refused; write `any(all(me, brother), all(wife, me), all(wife, brother))` or
`threshold(2, me, wife, brother)` instead.

## 3. Conditions

| Member | Values | Enforced by |
|--------|--------|-------------|
| `time.witness` | A witness id. Adds a `time-witness` holder. | Time witness |
| `time.tz` | An IANA zone | |
| `time.windows` | 1–14 of `{ days: ["mon"…"sun"], from: "HH:MM", to: "HH:MM" }`. `to` > `from`; no overnight windows (use two). | |
| `time.exceptions` | Up to 64 of `{ date: "YYYY-MM-DD", closed: true }` | |
| `time.applies_to` | `approvals_and_release` (default, P2) or `release` | |
| `time.not_before`, `time.not_after` | ISO 8601 instants (validity period) | |
| `place.strength` | `witnessed` (adds a `place-anchor` holder named by `place.anchor`) or `weak` | Anchor or vault |
| `place.who` | `requester`, `each_approver` or `everyone` (co-presence, flagged by T11 warnings) | |
| `place.weak` | For `weak`: `{ lat_e6, lon_e6, radius_m }`: the centre in microdegrees (canonical JSON has only integers) and a radius of 50–5000 m, stored encrypted to custodians (R5.4) | Vault |
| `wait.min_seconds` | 0 – 31,536,000 (one year). Measured from the time witness's timestamp of the request when there is one. | Witness, else vault |
| `wait.veto` | `any_custodian` (default) or `none` | Vault |
| `rate` | `{ max: 1–100, per_days: 1–3650 }` | Vault |
| `liveness` | `{ person, after_days: 1–3650 }`: a dead man's switch. Usable only if that custodian has not checked in for `after_days` (R2.6). The secret's creation counts as a check-in; with no record at all it denies (R2.10). A check-in during a request stops it. | Vault |
| `purpose` | `required` (default) or `optional` | Vault |
| `self_approval` | `false` (default, P1) or `true` | Vault |

## 4. Effective holders

Compiling a procedure first builds its **effective tree**:

```
all( vault-policy, [time-witness(time.witness)], [place-anchor(place.anchor)], require )
```

The `vault-policy` holder is always present, exactly once (D2). The bracketed holders are present only
when their condition is. The effective tree is what the secret-sharing compiler splits
(`spec/sharing.md`).

## 5. Plain language (R2.7)

Every procedure renders to one sentence per requirement, in a fixed order: people, time, place,
wait, rate, then purpose. For example: "Me, Wife and Brother must all approve. Only Monday to Friday,
9:00–17:00 (America/Chicago), checked by chicago-clock, for each approval and for the release.
The requester must be at parents-house, as witnessed by a device kept there. At most once every
30 days. A purpose must be given." Display names come from the caller; ids are used when a name is
missing.
