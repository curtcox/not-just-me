# Decisions

Stable IDs. **Decided** rows were answered by the owner on 2026-12-06. **Accepted proposals** were
proposed as defaults and accepted by the owner, unchanged, on 2026-12-06. They keep their `P…` IDs. Each row names the question (`Q…`) or tension
(`T…`) it settles in [`docs/requirements.md`](../docs/requirements.md).

## Decided

| ID | Decision | Settles |
|----|----------|---------|
| D1 | Build the vault as **its own app on DBA**: this repository, served at **notjustme.us**. DBA authenticates people; the vault owns secrets, procedures, requests and their history. DBA gains general features (gaps G1–G8) through DBA's own plans, not code in this repo. | §2, Q10 |
| D2 | **Custody option C: split, with witnesses.** The secret's data key is split according to the procedure. Shares are held by approvers' devices and by witnesses (a time witness and, where used, a place anchor). The vault holds at most one share (its *policy share*), DBA holds none, and no other party holds more than one. | Q2, Q9, §4 |
| D3 | **The vault evaluates procedures itself.** Approvals arrive as device-signed statements that it verifies offline against readable DBA credentials. It never trusts a bare "allow" from DBA. | Q11, T12 |
| D4 | **All three kinds of secret are in scope:** short values that are *revealed*, keys that are *used in place* (signing and decryption without reveal), and *documents*. | Q1, R1.2, R1.3 |
| D5 | **Family first, product later.** The app is built for anyone but launches invite-only for the owner's family. Prepaid billing and open signup come before the public launch. | Q10 |
| D6 | **Mobile apps are the web UI in a native shell** (Capacitor), with small native plugins for hardware keys, attestation, push, biometrics and proximity. | — |
| D7 | **Web first.** Every capability that a browser can provide is deployed to notjustme.us production and passes the web gate (master plan §9) before any iOS or Android build is released through an app store. | — |
| D8 | **Final loss is a per-secret choice.** A non-transferable path may be a secret's *only* path, so that losing the device loses the secret, only with explicit, recorded consent from every custodian after a plain warning. Otherwise every secret must also have a slower break-glass procedure. | Q6, T1, R6.8 |
| D9 | **Place strength is chosen per procedure**, and the app always shows it: *weak* (self-reported phone location or network address) or *witnessed* (an anchor device at the place holds a share and releases it only after a proximity proof). | Q4, R5.3, T6 |
| D10 | **Weakening** needs approval under the procedure as it stands, an announcement to every custodian, and a **7-day** wait during which any custodian can veto. **Removing an approver** (death, incapacity, divorce) is approved by the *remaining* custodians without that approver, after a **30-day** announced wait. The approver being removed can contest the removal and is notified, but cannot veto it alone. A secret may fix longer waits for its whole life (R7.5), never shorter ones. | Q7, Q8, T9, T10 |
| D11 | **Stack:** Cloudflare Workers, Durable Objects and R2, with tally for prepaid balance, as in DBA, hashbin and cronly (Stripe directly until 2026-12-15, before anyone was charged). notjustme.us is registered, and its DNS is on Cloudflare. | — |
| D12 | **GitHub Pages hosts build and status information** that does not belong on the production site (master plan §10). | — |
| D13 | **Weak places are salted cells** (decided 2026-12-15). A weak place is kept from the vault as the names of grid cells, keyed hashes under a salt only custodians hold; its definition is sealed to custodians' keys, and phones send their cell's name, never coordinates. The vault still enforces it. Costs accepted: the area is squares, not a circle; a custodian who reveals the salt lets the vault find the place; a change keeps the salt so a smaller area still classifies as strengthening (spec/procedure.md §3.1). | R5.4 |

## Accepted proposals (2026-12-06)

| ID | Decision | Settles |
|----|----------|---------|
| P1 | When a procedure passes, the **requester** receives the secret (reveal) or the operation's result (use in place). Whether the requester's own approval counts is set per procedure. It is off by default. When it is on, the approval needs a factor different from the one that made the request. | Q3, R3.4 |
| P2 | By default a time window applies to **every approval and to the release of the time witness's share**. A procedure may narrow this to the release only. | Q5, R4.3 |
| P3 | **An approver's gates on their own approval belong to every custodian.** Adding one is immediate. Removing one is a weakening (D10). | T3, R3.8, R3.9 |
| P4 | **A custodian may strengthen only their own part of a procedure on their own.** A strengthening that touches other people's parts needs approval under the current procedure, with no wait. The vault refuses any change that would leave no path that can be satisfied. | T4, R7.9 |
| P5 | **The time witness runs in a separate Cloudflare account** with its own deploy credentials and its own signing and encryption keys. Custodians pin it by key, not by DNS name. Later, anyone can run a witness, and a procedure can name which witness it uses. | T6, R8.2 |
| P6 | **Duress signals (R3.12) and role hand-off (R3.11) come after the family launch.** A duress answer will look like an ordinary approval to the coercer and alert only the custodians chosen for it. | T8, T15 |
| P7 | **A lack of funds never destroys a secret or lets a request through.** When the balance is empty, paid notices stop and are shown as undelivered, and approvals can still be given in the app. The family phase runs on an owner-funded account. | T14, R10.7 |
| P8 | **Records are kept for 2 years after a secret is destroyed**, then deleted. The audit hash chain keeps only digests after deletion. | R10.5 |
| P9 | **Mobile development** starts with a feasibility spike in phase 1. Builds go no further than internal testers until the web gate passes. TestFlight external testing, Play closed testing and store release all come after it. | D7 |

## Accepted proposals (phase 7, 2026-12-15)

| ID | Decision | Settles |
|----|----------|---------|
| P10 | **Prices are generated from costs** (`pricing/costs.yaml`, `npm run pricing`): twice what each thing costs to run plus a small floor, at a margin between 15% and 50% of kept revenue. Curt approved the method on 2026-12-31. The provisional rates are **$0.17 for one secret for a year**, about **$0.00002 per browser notice**, and about **$0.0008 per MB of document storage per year** (`pricing/generated/report.md`). Curt reviews an updated table before public billing (`^public-price-review`). Whoever creates a secret pays for it; whoever adds a document pays for it. | R10.7, T14 |
| P11 | **Duress answers** (spec/requests.md §8): two approval PINs per person; the duress PIN's approval looks ordinary, holds the request for **24 hours**, alerts the custodians the person chose (by default everyone but them and the requester), and any of those can stop it. Nothing enters the audit chain. | R3.12, T8 |
| P12 | **Role hand-off** (spec/changes.md §5) is a change replacing the proposer with an unnamed custodian for 1–180 days: weakening, so announced, vetoable, and **7 days** (not the 30 of a removal, since the person removed consents). It ends when the role is handed back. | R3.11, T15 |
| P13 | **Storage is paid a year ahead and renewed when the year ends**, for secrets and documents. If the allowance is short, everything is kept (P7) and notices stop; a new year starts when it is next paid, with no back-charges. | R10.7 |
| P14 | **Fixed costs are published, and margin covers them.** tally adds card costs at cost, and this service adds no top-up fee. The owner absorbs the shortfall until usage covers it. | T14 |
| P15 | **Heavy use is paid for** (2026-12-15, `src/vault/use.js`). A secret's paid year covers 3,000 changes or 60,000 reads. Past that its owner's balance pays **$0.17 a block**, at most one a day; if it cannot, new requests are refused until it can, or for at most a year. Any custodian may pay for that block from their own balance instead (2026-12-16, `POST /api/v1/secrets/:id/use`); it gives them no more say and nothing more to see, and the payment is in the audit chain. Approvals, vetoes and open requests always work. Anchors rest until touched, since checking every 3 seconds all year would cost about $15. One person may make 300 reads and 60 changes a minute. | R10.7, T14 |

## Web gate sign-off

The last item of the web gate (master plan §9). When every other item on the status site's web gate
is met, the owner replaces this paragraph with the line `Signed off for the app stores by the owner
on YYYY-MM-DD.` and marks PL8 done.

Not signed off yet.
