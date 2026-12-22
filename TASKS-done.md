# Not Just Me: work: archive

Finished tasks moved from [TASKS.md](TASKS.md) by `tasklines archive`. Their names are not reused there.

## Phase 0: foundations

- [x] Repository conventions: AGENTS.md, lint, Vitest, Playwright, file-size check, pre-push hook ^F1
- [x] CI workflow (`ci.yml`): file sizes, lint, unit tests, audit, browser tests, Worker build ^F2
- [x] GitHub Pages status site, first version (plan, STATUS, decisions, CI results) ^F3 done:2026-12-06
  Published by `pages.yml` from `main` (deploy job green since 2026-12-06)

## Phase 1: spec, threat model, crypto core, spikes

- [x] Spike: re-sharing without reconstruction ^S2
  GO: verifiable re-sharing with nested Feldman commitments ([write-up](done/spike-s2-resharing.md))
- [x] Spike: threshold signing over general access structures ^S3
  GO for Ed25519 (standard signatures, any structure); ECDSA no-go for now ([write-up](done/spike-s3-threshold-signing.md))
- [x] Spike: Capacitor shell plus Secure Enclave and StrongBox leaf key (no store release) ^S4 who:claude done:2026-12-15
  GO: done/spike-s4-native-keys.md. A real Secure Enclave (M1 Pro) opens a share sealed by packages/core (scripts/enclave/check.mjs); real phones stay with M1
- [x] Spike: anchor-mode proximity by QR code and Web Bluetooth ^S5
  GO for rotating, request-bound QR codes ("seen at the place"); Bluetooth deferred to phase 3 ([write-up](done/spike-s5-anchor-proximity.md))
- [x] `packages/core` with property tests and vectors ^S8
  procedure validation, effective tree, plain language; nested Shamir with correctness and exhaustive secrecy tests; HPKE (interop-tested), PRF leaf keys, bound share wrapping; audit chain; change classifier; evaluator (DST-aware windows, named failures); conformance vectors for all six

## Phase 3: witnesses, time and place

- [x] Place: weak evidence with strength shown; anchor mode ^W2 done:2026-12-15
  **Weak places**: "where I am now" and a radius; people share their phone's location as a signed `notjustme-place/1` statement; a fix blurrier than the radius proves nothing; shown as weak.
  The vault never sees the place or a phone's position: places are salted cells sealed to custodians (D13, spec/procedure.md §3.1).
  **Anchors** ([spec/anchors.md](spec/anchors.md)): a device paired at the place holds the place share, shows rotating codes, and releases its share when the right people type a fresh code on their own phones.
  Tested in Vitest (`src/vault/flow.test.js`) and the browser (`frontend/tests/app.spec.js`).
  Nearby: every anchor shows a QR code of its link, which a phone's camera opens; the apps also serve it by NFC and Bluetooth, read by the apps or Web Bluetooth (M1).
  - [x] QR code on the anchor screen: a camera scan opens the nearby link (via qr) ^w2-qr who:claude done:2026-12-15
    packages/core/src/qr.js (byte mode, all versions; 96 codes and the rendered anchor screen read back by OpenCV); the anchor shows the nearby link as a QR code, via qr; spec/anchors.md §2. vitest 363, e2e 26
  - [x] Keep weak-place coordinates encrypted to custodians, not readable by the vault (R5.4) ^w2-private who:claude done:2026-12-15
    Salted cells (D13, spec/procedure.md §3.1): packages/core/src/place.js; procedure weak = {radius_m, cells}; phones send their cell; definition sealed to custodian keys (src/vault/places.js, POST place-seals); classifier by cell subsets; vectors and Python updated. vitest 371, e2e 26, smoke ok
  Weak places private to custodians (D13), anchors with codes, QR, NFC and Bluetooth
- [x] Liveness (dead-man) rules ^W3 done:2026-12-17
  `liveness: { person, after_days }` in procedures ([spec/procedure.md](spec/procedure.md) §3): the vault releases only after that custodian's silence, and a check-in (`POST /api/v1/secrets/:id/checkin`, or "I'm well" in the app) stops it, also for open requests.
  The watched person's push notice of a new request is the check-in link.
  The change classifier and plain-language description know it.
  Check-in reminders by push a week and a day before the switch fires: an hourly Cron Trigger over one `ReminderDO` registry that the router refreshes after every change to a secret (`src/vault/reminders.js`, migration v2).
  Reminders and check-in links go by email too, to those who confirmed an address.
  - [x] Email check-in reminders and links after:V3-provider done:2026-12-17
    Reminders and the watched person's check-in notice go by email too (reminders.js via notices.js deliver); reminders.test.js. Sends once ^V3-ses is done
  Every part done: check-ins, reminders by push and email, check-in links; email sends once ^V3-ses is done

## Phase 4: lifecycle and changes

- [x] Versions, classifier, pending changes, 7-day and 30-day paths, satisfiability check. Includes verifiable dealing ^L1
  Feldman commitments from S2) for first versions and re-keys Changes are requests of kind `change` judged by `changeRules` in both the vault and the witness (spec/changes.md §2, spec/witness.md §4): strengthening with no wait, weakening 7 days with vetoes, removal 30 days decided by the others, one at a time, refused when it could never apply.
  In the app: propose from the builder, apply from the request.
  Dealing is verifiable (spec/keys.md §6): Feldman commitments checked by the vault, each holder and the requester; a fingerprint pinned at version 1 catches a re-key or change that deals a different value.
  Changes with a time witness or an anchor still show the value to the proposer (L2)
- [x] Re-sharing for structural changes ^L2 done:2026-12-15
  Changes without a time witness or an anchor are re-shared (spec/sharing.md §6): approvers contribute their shares dealt over the proposal as they approve, the vault combines a qualifying set, keeps the ciphertext, and retires earlier versions' shares, so nobody sees the value.
  Left: contributions from the time witness and anchors, so those changes need not be recovered
  Every change is re-shared: the time witness contributes via /contribute after judging the change, anchors contribute from their device, proposers sign the version a new witness holds (change-flow, flow, app and changes.spec tests)
- [x] Bindings: transferable and non-transferable, transfer, final-loss consent, device disable ^L3 done:2026-12-15
  spec/keys.md §7: disabling a key is instant on every secret; a new key receives shares 7 days after it is announced; label-bound leaves on device-bound keys cannot move; procedures only device-bound keys can open need everyone's consent (D8).
  Removing a person is now always weakening (D10), which the classifier missed when the rest got stricter.
  Left: building label-bound (factor) leaves and consenting in the app
  Builder chooses each person's keys (any, one label, all); the app asks for final-loss consent and lists procedures awaiting it (native.spec.js L3 test, bindings-flow test)
- [x] Rotation, destruction, succession, drills, path health, dependency warnings ^L4
  Drills, path health and dependency warnings (spec/requests.md §5): holders prove they can open their shares with Schnorr proofs against the commitments; a drill reports who proved it and whether they could open the secret.
  Rotation, destruction (7 announced days with vetoes, then everything deleted) and retention (records purged 2 years later, digests kept) in spec/requests.md §6, in the app too.
  Succession uses dead man's switches and removal changes.
  Rotation and destruction with a time witness come later
- [x] Visibility permissions, retention ^L5
  spec/requests.md §7: observers see the procedure, requests and audit chain but cannot ask, answer, veto or hold a share; the owner invites them any time and removes them (or anyone the procedure no longer names) at once.
  In the app too.
  Retention is in L4 (spec/requests.md §6)

## Phase 5: use in place and documents

- [x] Threshold decryption ^U1
  spec/inplace.md §2: decryption keys (P-256) whose public key is the dealing's root commitment; holders send partial decryptions with Chaum–Pedersen proofs, wrapped to the requester, so the vault never holds enough to decrypt.
  Keys cannot be revealed or rotated, and changes to them are re-shared.
  The time witness and anchors do not take part in keys yet
- [x] Threshold signing (scope set by S3) ^U2
  spec/inplace.md §3: Ed25519 signing keys, with two-round FROST coordinated by the vault over any procedure.
  Nonces are sealed to each signer's own key so they can sign on a later visit, and are deleted once used.
  The result is a standard Ed25519 signature.
  Verifiable dealing, re-sharing and drills work in the Ed25519 group too.
  The risk of a vault replaying sealed nonces is named for PL5
- [x] Distributed and imported key generation ^U3
  spec/inplace.md §4: keys generated together (every named person and the vault deal a random part; no device ever holds the key), dealt, or imported (an Ed25519 seed keeps its public key).
  In the app too
- [x] Documents in R2 ^U4
  spec/inplace.md §5: files encrypted in the browser and kept in R2 under a decryption key; opening one is a decrypt request naming it.
  Destroying the key deletes them.
  Instrumented tests find the key, the content key and the text in no request, response, record, R2 object or log (§6).
  **Left (owner)**: create the buckets (setup §2 step 7) and run the exit on staging

## Phase 7: public web launch

- [x] Duress answers and role hand-off ^PL3
  spec/requests.md §8: two approval PINs (PBKDF2, locked after five wrong ones); the duress PIN's approval looks ordinary to everyone, holds the request 24 hours as an ordinary-looking wait, privately alerts the custodians the person chose, and any of them can stop it; nothing enters the audit chain. spec/changes.md §5: hand-off is a change replacing the proposer with a custodian who has no role (T15), announced, vetoable and 7 days; handing it back ends it.
  In the app too (`frontend/tests/roles.spec.js`).
  Designs are proposals P11 and P12
- [x] Second implementation passing the vectors ^PL4
  [impl/python](impl/python/README.md): an independent Python implementation (standard library only, no shared code) of the evaluator, the request lifecycle and the audit-chain checker.
  It passes spec/vectors in CI (`npm run test:python`).
  The vectors grew to cover every condition: 28 evaluation cases, 10 lifecycle cases and 8 audit-chain runs, including tampered and rewritten chains

## Requests from other apps: Fragment Kit

- [x] CORS preflight for requests from DBA's frame (explicit allowed headers) ^K1
  `OPTIONS` on `/api/v1/*` routes: 204, any origin, the route's methods, `CORS_HEADERS` (`authorization`, `dpop`, `dba-confirmation`, `content-type`, `idempotency-key`, `x-njm-pin`), no credentials; unknown paths 404 (`src/router.js`, `src/vault/app-scope.test.js`).
  Not deployed
- [x] DBA grant resources `secret:<id>` for `notjustme:request` ^K3
  Routes naming a secret pass `secret:<id>` to the grant decision.
  A credential whose notjustme grants all list resources is an app's: it may use only request list/open/get/cancel on matching secrets (`APP_HANDLERS`), open only drills (`app_drill_only`), and no account or custodian route (`resource_not_granted`).
  A grant without resources keeps its meaning.
  An app credential with no resources is indistinguishable from the person's own device; the Fragment Kit now always asks for `secret:<id>` resources (see todo).
  Not deployed
- [-] Embeddable requester frame that reveals a short value to the embedding app once; **owner decision first** ^K5 needs:decide who:curt
  Owner 2026-12-16 (asked in session): no. Secrets are only ever shown on notjustme.us

## Open proposals

- [x] Accept or amend the prices ^P10 needs:decide who:curt done:2026-12-15
  Forced: the owner accepted prices generated from costs on 2026-12-15 (asked in session); status/decisions.md P10
- [x] Accept or amend duress answers ^P11 needs:decide who:curt done:2026-12-15
  Forced: accepted by the owner on 2026-12-15 (asked in session)
- [x] Accept or amend role hand-off ^P12 needs:decide who:curt done:2026-12-15
  Forced: accepted by the owner on 2026-12-15 (asked in session)
- [x] Let any custodian of a secret pay for a further block of use ^custodian-pays needs:js who:claude done:2026-12-17
  POST /api/v1/secrets/:id/use (payForUse, src/vault/billing.js); more_use in every custodian's view, pay button on the secret screen; a block paid twice is refunded; decisions P15. vitest 401; no e2e (needs a spent block)

## Ecosystem principles

- [x] Replace the 2× price rule with the 15% floor on kept revenue plus a ceiling warning; justify or lower the SKUs above 50% ^sku-ceiling needs:decide who:curt,claude done:2026-12-15
  §4.2.2. `secret_year` about 86%, `notice` about 99.7%, `document_mb` about 68%; the floor test is in `src/vault/billing.test.js`.
  - [x] Floor and ceiling checks in place of the 2× rule done:2026-12-15
    scripts/generate-prices.test.js and pricing:check in CI
  Forced: the owner decided on 2026-12-15 (asked in session) to generate prices from costs at about 46-49% margin; the work passes to claude
  All three prices are at 46-49% of kept revenue; no SKU is above the ceiling
- [x] Generate prices from a costs file with SubEtha's generator; publish margins and labels ^generated-prices who:claude done:2026-12-15
  §4.2.3, §4.1.6, §4.2.4. Prices are hand-set in `src/vault/billing.js` (decision P10); `k` is not applied; `/api/v1/prices` shows no costs, margins, operator or platform.
  pricing/costs.yaml through SubEtha's generator (vendor/subetha-pricing); /api/v1/prices serves costs, margins, operator and platform; CI runs pricing:check
- [x] A top-up fee that covers card cost plus fixed costs; publish the fixed costs ^topup-fee needs:decide who:curt,claude done:2026-12-15
  §4.2.2a. The full `amount_total` is credited today (`src/vault/stripe.js`).
  tally adds card cost at cost, so this service keeps no fee. Left: publish the fixed costs and decide what covers them
  Forced: the owner decided on 2026-12-15 (asked in session): no fee of our own, publish the fixed costs, margin covers them; the work passes to claude
  Decision P14: no fee of our own; pricing/fixed-costs.yaml published in report.md, /api/v1/prices and /pricing. List prices until invoices arrive
- [x] Charge storage as rent by time, paid ahead per period ^storage-rent needs:decide who:curt,claude done:2026-12-15
  §4.1.4, §4.2.3a. Documents are charged once; secrets past `paid_until` stay stored unpaid until next used.
  Forced: the owner decided on 2026-12-15 (asked in session): yearly ahead for secrets and documents, renewed when the year ends; when short, everything is kept, no back-charges; the work passes to claude
  Decision P13: secrets and documents are paid a year ahead and renewed from each secret's alarm; short of balance, kept and retried weekly; billing.test.js
- [x] Move balances to tally, following tally's `docs/ADDING_A_SERVICE.md` ^tally-balances who:claude done:2026-12-15
  §4.1.1. Balances live in CustodianDO. Scheduled by the owner on 2026-12-09.
  src/vault/tally.js meters each person's allowance with vendored client-v0.1.1 (hash-pinned); Stripe code removed; charges fail closed, refunds land once, notices keep a lease through an outage; billing.test.js and smoke:local (alarm settlement in the Workers runtime). No balances existed, so no opening entries. Not deployed
- [x] Self-serve export, and keep or archive the full ledger ^ledger-export who:claude done:2026-12-15
  §3.1.1. The statement keeps only the last 200 entries (`MAX_ENTRIES = 200`).
  GET /me/export, /me/export/secrets/:id and /me/billing/ledger (every entry kept, 1,000 a page); Download your data on the home screen; format in docs/export.md; src/vault/export.test.js, billing.test.js and account.spec.js. Not deployed
- [x] Handle refund and dispute events; reconcile against invoices regularly ^refunds-disputes who:claude done:2026-12-15
  §4.1.7. The Stripe webhook handles only `checkout.session.*`.
  Refunds and disputes are tally's since ^tally-balances. Left: reconcile usage against Cloudflare's invoices
  Refunds and disputes are tally's. Reconciling: UsageDO totals by month, GET /api/v1/operator/usage, npm run pricing:reconcile (SubEtha's reconciler), quarterly in runbooks §9. First real reconciliation waits for billing and an invoice
- [x] Fix the race between mobile/bundle.test.js and the test that rebuilds frontend/lib (ENOENT on frontend/lib/packages/core/witness-protocol.js about one run in three) ^bundle-test-race done:2026-12-15
  build-frontend.test.js builds into a temporary directory (build({ out })), so it no longer empties frontend/lib while mobile/bundle.test.js copies it; 8 full runs clean. Not reproduced on the commit before ^g6-adopt in 6 runs, so whether it predates that change is unknown
- [x] Bound what one paid secret can use in a year (requests and statements are unmetered, and pricing assumes 3,000 calls) ^usage-cap who:claude done:2026-12-15
  §4.3.2. pricing/costs.yaml secret_year; refuse or charge past the modelled use, never an approval or veto
  P15: src/vault/use.js counts changes and sampled reads; the owner pays $0.17 a further block, at most one a day, or new requests wait; anchors rest until touched; per-person call limits in wrangler.toml. use.test.js and nearby.spec.js. Not deployed
- [x] Update tar (through the Capacitor CLI) and glob, which Dependabot flags (both are development tools only) ^update-tar-through who:claude done:2026-12-15
  Capacitor CLI 9.2 brings tar 8.1.9; wrangler 4.173.1 also fixes ws (high). glob needs ESLint 10, now its own task
- [x] Decide whether another custodian may pay for a secret: if its owner has died and it is used past its year, new requests wait up to a year (P15) ^decide-whether who:curt done:2026-12-16
  Owner 2026-12-16 (asked in session): yes, any custodian of the secret may pay; paying gives no extra access. Work: ^custodian-pays
- [x] Move to ESLint 10 and its flat config: ESLint 8 brings the last flagged package, glob (moderate, lint only) ^move-to-eslint-10-and who:claude done:2026-12-15
  eslint.config.js; npm audit finds nothing in either lockfile
