# Procedure format

**Draft** (task S6). Implemented by `packages/core/src/procedure.js` with validation rules in
`packages/core/src/procedure-schema.js`. Vectors:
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
| `{ "agent": id }` | The approval of an explicitly enrolled software agent | Requires `format: "notjustme-procedure/2"`. The vault wraps the share only to the receiving key on the DBA device the owner confirmed. |

Limits: depth at most 8, and at most 64 holder leaves after the conditions add theirs. Ids match
`^[a-z0-9][a-z0-9_-]{0,63}$`.

**One holder counts once (R3.3).** For every `all` node and every `threshold` node with `k ≥ 2`,
the sets of holders under different children must be disjoint. Otherwise one person could satisfy
two children. `any` nodes may repeat holders across children. `all(any(me, wife), any(me, brother))`
is refused; write `any(all(me, brother), all(wife, me), all(wife, brother))` or
`threshold(2, me, wife, brother)` instead.

**Software agents.** Each sufficient approval set contains at least one `person` leaf. The same
ID cannot occur as both a person and an agent. An agent cannot open a request, act as a human
custodian in a role hand-off or satisfy a check-in or presence requirement. Co-presence checks
apply to the people involved. Older format-1 verifiers reject format 2.

The owner creates an invitation for a software agent on a draft secret. The agent uses its own
DBA device credential to register a dedicated non-backed-up receiving key in `POST /api/v1/me/keys`
and sends `agent_key_id` alongside the invitation code to `POST /api/v1/invites/accept`. Acceptance
returns pending. The owner checks the presented DBA account, device ID, `deviceKey` thumbprint and
`key_id` of the receiving key against the expected agent, then confirms that exact tuple through the app or
`POST /api/v1/secrets/:id/custodians/:person/confirm-agent`. Only then may the agent be named in a
procedure or receive requests and shares. Protect the receiving private key on the agent's device.

Statements still use the `person` field for the custodian ID. The agent uses `agent:<id>` wherever
a statement names its share holder. Its confirmed DBA device signs each answer and share statement
over the same request digest as a person's device. A witness checks the agent device against the
version document's signed `agents` map. If a required agent key is lost, use an alternative approved
path if one exists. Final-loss consent still applies when no transferable path exists.

## 3. Conditions

The conditions table is checked against the procedure schema.

| Member | Values | Enforced by |
|--------|--------|-------------|
| `time.witness` | A witness id. Adds a `time-witness` holder. | Time witness |
| `time.tz` | An IANA zone | |
| `time.windows` | 1–14 of `{ days: ["mon"…"sun"], from: "HH:MM", to: "HH:MM" }`. `to` > `from`; no overnight windows (use two). | |
| `time.exceptions` | Up to 64 of `{ date: "YYYY-MM-DD", closed: true }` | |
| `time.applies_to` | `approvals_and_release` (default, P2) or `release` | |
| `time.not_before`, `time.not_after` | ISO 8601 instants (validity period) | |
| `place.strength` | `sensed` (spec/anchors.md §5) or `witnessed` (each adds a `place-anchor` holder named by `place.anchor`), or `weak` | Anchor or vault |
| `place.who` | `requester`, `each_approver` or `everyone` (co-presence, flagged by T11 warnings) | |
| `place.weak` | For `weak`: `{ radius_m, cells }`: a radius of 50–5000 m and 1–512 sorted, distinct cell names (§3.1). No coordinates (R5.4). | Vault |
| `wait.min_seconds` | 0 – 31,536,000 (one year). Measured from the time witness's timestamp of the request when there is one. | Witness, else vault |
| `wait.veto` | `any_custodian` (default) or `none` | Vault |
| `rate` | `{ max: 1–100, per_days: 1–3650 }` | Vault |
| `liveness` | `{ person: id, after_days: 1–3650 }`: a dead man's switch. Usable only if that custodian has not checked in for `after_days` (R2.6). The secret's creation counts as a check-in; with no record at all it denies (R2.10). A check-in during a request stops it. The watched person is reminded by push a week and a day before it fires (`src/vault/reminders.js`, an hourly Cron Trigger). | Vault |
| `purpose` | `required` (default) or `optional` | Vault |
| `self_approval` | `false` (default, P1) or `true` | Vault |

### 3.1 Private weak places (R5.4, D13)

A weak place's definition is private to the custodians: the vault checks it without learning where
it is. `packages/core/src/place.js` implements this section.

- **Definition** `{ v: 1, lat_e6, lon_e6, radius_m, salt, lat_step, lon_step }`: the centre in
  microdegrees, the radius, a random 32-byte salt (hex), and a grid of cells `lat_step` by
  `lon_step` microdegrees. A new grid's cells are about a quarter of the radius across (`lon_step`
  is widened by the centre's latitude so cells are roughly square).
- **Cells.** Cell `(i, j)` holds the points with `floor(lat_e6 / lat_step) = i` and
  `floor(lon_e6 / lon_step) = j`. Its **name** is the first 16 bytes, in hex, of
  HMAC-SHA256(salt, `notjustme-place-cell/1|<lat_step>|<lon_step>|<i>|<j>`). The procedure lists the
  names of the cells whose centres lie within the radius of the centre, and of the centre's own cell,
  sorted. The area is therefore the circle to within a cell, as squares.
- **Sealed copies.** Whoever sets the place seals the definition's canonical JSON with HPKE
  (spec/keys.md) to each custodian key, with info `notjustme-place/1` and aad
  `<secret id>|<place digest>`, where the place digest is SHA-256 of the canonical JSON of
  `{ radius_m, cells }`. They travel as `place_seals` (key id to hex) with the first version, a
  generated key's `POST …/generate`, a change proposal, or a dealing. The vault keeps them per secret
  under the place digest, keeps them while versions keep the place, replaces them all when the place
  changes, and drops them when it is removed. It shows every copy to every custodian (each opens only
  with its key) as `place: { digest, seals }`.
- **Opening.** A custodian's device opens its own copy and recomputes the cells. It refuses a copy
  whose cells or radius differ from the procedure's, so nobody can pass off another place. It may keep
  the definition on the device.
- **Keys that join later.** Any custodian whose device holds the definition seals it to keys with no
  copy (`POST /secrets/:id/place-seals { digest, seals }`). The vault never replaces a copy. A key's
  holder may drop copies sealed to their own keys (`drop: [key_id]`) so they can be sealed again.
- **Evidence.** A phone sends `notjustme-place/1` with the name of the cell it is in and its
  accuracy (spec/statements.md). The vault counts a person as there when their latest statement
  whose accuracy is no worse than the radius names one of the procedure's cells.
- **Changes.** A change made from a place the proposer has opened keeps its salt and grid (unless the
  new area would need more than 512 cells), so a smaller area is a subset of the old cells and
  classifies as strengthening (spec/changes.md). Under a new salt no names are shared, so any change
  reads as weakening, the safe direction.

**What the vault still learns.** The radius; how many cells; whether two statements name the same
cell, so it can link visits to the same square; and, with the help of any custodian who reveals the
salt or a definition, the place itself. A phone that lies about its location defeats a weak place
as before (D9).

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
