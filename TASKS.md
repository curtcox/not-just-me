# Not Just Me: work

The work list for this repository, in [Tasklines](https://github.com/curtcox/todo/blob/v0.1.0/docs/formats/tasklines.md):
the only source of truth for what is done. The plan is [`todo/master_plan.md`](todo/master_plan.md),
and decisions are in [`status/decisions.md`](status/decisions.md). Agents: see "Work tracking" in
[AGENTS.md](AGENTS.md). The status site reads the `## Phase N:` sections below: keep their
headings, and keep each row a top-level task named by its ID.

**Now:** phase 7 (public web launch) is built as far as code and documents go: prepaid balances
with Stripe, the public pages (pricing, limits, change classification, guide, and draft terms and
privacy), duress PINs and role hand-off, an independent Python implementation passing the vectors,
app link files, an open-signup switch that needs billing on, and the web gate on the status site.
What is left is the owner's: the phase 6 deploys and drill
([`docs/ops/setup.md`](docs/ops/setup.md)), Stripe and proposals P10 to P12, legal review of the
terms and privacy pages, the external security review
([`docs/security/external-review.md`](docs/security/external-review.md)), opening signup
(runbooks §8), a public-user drill, and signing off the web gate.

- @curt Owner can:decide,review,release,secrets,ops,legal
- @claude Coding agent can:js,python,css,tests,docs
- @dba devicebasedauth.org, in ../device-based-auth

## Phase 0: foundations

- [x] Repository conventions: AGENTS.md, lint, Vitest, Playwright, file-size check, pre-push hook ^F1
- [x] CI workflow (`ci.yml`): file sizes, lint, unit tests, audit, browser tests, Worker build ^F2
- [x] GitHub Pages status site, first version (plan, STATUS, decisions, CI results) ^F3 done:2026-12-06
  Published by `pages.yml` from `main` (deploy job green since 2026-12-06)
- [/] Cloudflare accounts A (vault) and B (witness); holding page on notjustme.us; staging subdomain ^F4 needs:ops who:curt
  Worker, holding page, `/health`, `/version`, staging and production deploy workflows built.
  **Left (owner)**: accounts, token, GitHub environments and variables, first deploys (setup §2)
- [/] Register DBA audience `notjustme.us`; file the DBA backlog item for G6 (device-signed statements) ^F5 needs:ops who:curt
  Audience definitions, a validated registration script and the G6 request text are ready.
  **Left (owner)**: API key, register both audiences, file G6 in DBA (setup §3)
  2026-12-15: G6 filed in DBA as ^g6-statements (todo/g6_device_statements.md). Left (owner): Cloudflare first deploys (F4; notjustme.us does not answer yet), API key, register both audiences
  2026-12-15: DBA built G6 (device statements; deployed with DBA 456b347, SDK v1.8.0); moving approvals to them is ^g6-adopt

## Phase 1: spec, threat model, crypto core, spikes

- [/] Spike: WebAuthn PRF and backup flags across browsers and security keys ^S1 needs:ops who:curt
  GO in Chromium (CI regression test); **Left**: real-device matrix ([write-up](done/spike-s1-webauthn-prf.md))
- [x] Spike: re-sharing without reconstruction ^S2
  GO: verifiable re-sharing with nested Feldman commitments ([write-up](done/spike-s2-resharing.md))
- [x] Spike: threshold signing over general access structures ^S3
  GO for Ed25519 (standard signatures, any structure); ECDSA no-go for now ([write-up](done/spike-s3-threshold-signing.md))
- [x] Spike: Capacitor shell plus Secure Enclave and StrongBox leaf key (no store release) ^S4 who:claude done:2026-12-15
  GO: done/spike-s4-native-keys.md. A real Secure Enclave (M1 Pro) opens a share sealed by packages/core (scripts/enclave/check.mjs); real phones stay with M1
- [x] Spike: anchor-mode proximity by QR code and Web Bluetooth ^S5
  GO for rotating, request-bound QR codes ("seen at the place"); Bluetooth deferred to phase 3 ([write-up](done/spike-s5-anchor-proximity.md))
- [/] `spec/`: procedure language, compiler, statements, request lifecycle, audit chain, change classes, witness protocol ^S6
  All seven drafted: procedure.md, sharing.md (compiler), statements.md, requests.md (lifecycle), audit chain (audit.js), changes.md, witness.md.
  Statements and lifecycle are implemented with vectors.
  **Left**: owner review; the anchor protocol goes into a spec in phase 3
  - [ ] Owner review of the drafted specs needs:review who:curt
  - [x] The anchor protocol spec, in phase 3 done:2026-12-15
    spec/anchors.md: pairing, codes, nearby links, release, and contributions to re-shared changes
- [/] `docs/threat-model.md` ^S7 needs:review who:curt
  Written.
  **Left (owner)**: review
- [x] `packages/core` with property tests and vectors ^S8
  procedure validation, effective tree, plain language; nested Shamir with correctness and exhaustive secrecy tests; HPKE (interop-tested), PRF leaf keys, bound share wrapping; audit chain; change classifier; evaluator (DST-aware windows, named failures); conformance vectors for all six

## Phase 2: vault MVP (reveal short values)

- [/] Vault Worker, Durable Objects, `API_ROUTES`, policy share ^V1 needs:ops who:curt
  Reveal and drill flow works end to end with DBA credentials, in Vitest (`src/vault/flow.test.js`) and in workerd (`npm run smoke:local`).
  Routes are in `src/router.js`, the records in `src/vault/`.
  Approvals are DBA device statements (DBA-Statement header, spec/statements.md §2).
  **Left (owner)**: `VAULT_HPKE_SECRET` per environment ([setup §2.5](docs/ops/setup.md))
  - [x] Sign approvals as DBA device statements (dba-statement+jwt, DBA ^g6-statements, SDK v1.8.0) instead of the DPoP-nonce fallback; re-vendor dba-verify ^g6-adopt who:claude done:2026-12-15
    Statements are DBA device statements in the DBA-Statement header (signed payload = body, key of the call's credential); evidence {payload, credential, statement}, checked again by the witness; vendor at DBA 456b347; web app on SDK v1.8.0. vitest 356, e2e 25, smoke:local pass
- [/] Web app: sign-in, authenticators, secrets, invitations, procedure builder, request, approve, reveal, re-key ^V2
  At `/app/`, with no framework: DBA sign-in (browser SDK, or a test device locally), WebAuthn PRF leaf keys, invitations by link, an all / at-least-N / any-one builder with a live plain-language preview, requests with matching numbers, one-screen approval, reveal with immediate re-key, drills.
  **Left**: try it with the real DBA SDK once F5 is done; usability pass on phones
  - [ ] Try it with the real DBA SDK after:F5
  - [ ] Usability pass on phones needs:review who:curt
- [/] Notices by email and Web Push, with delivery failures shown ^V3
  Web Push works (ported from DBA, encrypted to the browser): custodians hear of new requests and of each use, and the requester hears when the request is approved or ends.
  Every result, failures included, is in the audit chain.
  Email too, through Amazon SES, to an address each person confirms with a code (`src/vault/email.js`).
  **Left (owner)**: `PUSH_VAPID_KEY` and the SES settings per environment ([setup §2.6](docs/ops/setup.md))
  - [x] Choose an email provider ^V3-provider needs:decide who:curt done:2026-12-16
    Owner 2026-12-16 (asked in session): Amazon SES, as DBA uses
  - [x] Email notices after:V3-provider done:2026-12-17
    src/vault/email.js (SES v2, SigV4, ported from DBA e0bb061); an address per person confirmed by a code (person-email.js, POST/DELETE /api/v1/me/email); every request notice also by email, priced as email_notice ($0.000219); form under Notices. vitest 409, e2e 30. Sends once ^V3-ses is done
  - [ ] Verify notjustme.us in Amazon SES and store its sending key ^V3-ses needs:ops,secrets who:curt
- [/] Three-party e2e test against a local DBA; staging deploy ^V4 after:F4,F5
  `frontend/tests/app.spec.js` passes with three browser contexts against a fake DBA issuer (`scripts/fake-dba-server.mjs`).
  **Left**: the same against a real local DBA, and on staging (F4, F5)

## Phase 3: witnesses, time and place

- [/] Time witness Worker (account B): windows, exceptions, validity, waits, vetoes, rate limits ^W1 needs:ops who:curt
  `witness/` is its own Worker ([spec/witness.md](spec/witness.md)).
  The owner's device signs each version document; the witness timestamps requests, checks every statement's DBA evidence itself, takes vetoes straight from custodians, and releases its share only when its own clock agrees.
  Tests cover a DST change, exceptions, the vault's clock disagreeing, vetoes, rate limits and failing closed (`src/vault/witness-flow.test.js`), the smoke run uses both Workers, and the app has day-and-hour and wait controls and a Stop button.
  **Left (owner)**: account B, `WITNESS_SECRET` and `WITNESSES` ([setup §2.9](docs/ops/setup.md)); countersigned heads (spec §5)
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
- [/] The owner's example procedure end-to-end on staging ^W4 needs:ops after:F4,F5 who:curt
  Passes locally: any two of three, weekdays 9–5 in Chicago kept by the witness, and the parents' house by anchor, with refusals naming time, people and place before it reveals (`src/vault/owner-example.test.js`).
  **Left (owner)**: staging and the witness deployed (F4, F5, [setup §2.9](docs/ops/setup.md)), then the same run there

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

## Phase 6: family launch on notjustme.us

- [/] Production deploy workflow with environment approval; witness production deploy ^FL1 needs:ops who:curt
  Deploy production and Deploy time witness are manual, need the owner's approval, and refuse unless staging serves the commit.
  Invite-only signup (D5, P7): `SIGNUP=invite` lets `FOUNDERS` and invited people create secrets; `closed` stops new secrets in an incident.
  **Left (owner)**: setup §2, then the first production deploys
- [/] Runbooks, internal security review log, production live checks ^FL2 needs:ops after:FL1 who:curt
  [docs/ops/runbooks.md](docs/ops/runbooks.md): deploy, rollback, witness outage, key rotation (both keys keep a previous key while secrets move), incident, live checks, invitations.
  [docs/security/review-log.md](docs/security/review-log.md): 13 items, none high open; fixes for opaque decrypt targets, non-text messages to sign, an unseen audit chain (the app's Activity section) and byte-counted body limits.
  Live checks now check config, the witness, the app's CSP and the DBA domain file (`ok` vs `up`).
  **Left (owner)**: 14 days of green production checks
- [ ] Family drill recorded ^FL3 needs:ops after:FL1 who:curt
  Guide and record template in [docs/ops/family-drill.md](docs/ops/family-drill.md).
  **Left (owner)**: run it in production

## Phase 7: public web launch

- [/] Stripe prepaid balance, pricing, price-floor tests ^PL1 needs:decide,ops who:curt
  src/vault/billing.js: balances in integer micro-dollars per account; a secret's first year is charged when it is created and renewed when next used, notices and documents are charged as used, and refused actions are refunded.
  A lack of balance refuses only what costs money: notices are recorded as undelivered (`unfunded`), and requests, approvals and secrets are untouched (P7).
  Stripe Checkout top-ups, credited once by a signed webhook from Stripe's own total.
  Price-floor tests check each price is at least twice its modelled cost.
  `BILLING=on` turns it on; founders and `SPONSORED` accounts are never charged.
  Prices are proposal P10.
  **Left (owner)**: accept P10, set up Stripe (setup §4)
  Since 2026-12-15 money is in tally, not Stripe (^tally-balances); the owner's setup is ^tally-setup
- [/] Terms, privacy, user docs, published change classification ^PL2 needs:legal who:curt
  notjustme.us/pricing, /limits (who can defeat what, and the honest limits of the threat model), /changes (the published change classification, R7.6), /help (user guide), /privacy and /terms, linked from the home page.
  `scripts/public-pages.test.js` checks the pages against the prices, top-up limits, change waits and duress hold the vault applies; `frontend/tests/holding-page.spec.js` loads each one.
  **Left (owner)**: legal review of terms and privacy, which are marked as drafts
- [x] Duress answers and role hand-off ^PL3
  spec/requests.md §8: two approval PINs (PBKDF2, locked after five wrong ones); the duress PIN's approval looks ordinary to everyone, holds the request 24 hours as an ordinary-looking wait, privately alerts the custodians the person chose, and any of them can stop it; nothing enters the audit chain. spec/changes.md §5: hand-off is a change replacing the proposer with a custodian who has no role (T15), announced, vetoable and 7 days; handing it back ends it.
  In the app too (`frontend/tests/roles.spec.js`).
  Designs are proposals P11 and P12
- [x] Second implementation passing the vectors ^PL4
  [impl/python](impl/python/README.md): an independent Python implementation (standard library only, no shared code) of the evaluator, the request lifecycle and the audit-chain checker.
  It passes spec/vectors in CI (`npm run test:python`).
  The vectors grew to cover every condition: 28 evaluation cases, 10 lifecycle cases and 8 audit-chain runs, including tampered and rewritten chains
- [/] External security review; findings closed ^PL5 needs:review who:curt
  [docs/security/external-review.md](docs/security/external-review.md): scope, packet, questions (N1 first) and how to record findings.
  **Left (owner)**: engage the reviewer, and close every high and critical finding
  Owner 2026-12-16 (asked in session): outside security reviews are deferred, so open sign-up waits; the invite-only family launch does not
- [/] Universal links and App Links files; demo account for store review ^PL6 after:M1
  `/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json` are served from the GitHub variables `APPLE_APP_IDS`, `ANDROID_PACKAGE` and `ANDROID_CERT_SHA256`, and return 404 until they are set (`src/router.test.js`).
  [docs/ops/store-review.md](docs/ops/store-review.md) sets up the demo account.
  **Left**: app ids (M1), and how a reviewer signs in to DBA
- [/] Open signup ^PL7 needs:ops after:PL1,PL2,PL5 who:curt
  `SIGNUP=open` lets anyone create secrets, but only while `BILLING=on`, so an open service never spends the owner's money (`src/vault/signup.test.js`).
  Runbooks §8 lists when and how to open it.
  **Left (owner)**: open it after PL1, PL2 and PL5
  - [ ] Loss budget, provider caps or alerts, reserve target, published books and review log, before `BILLING=on` and open sign-up ^loss-budget needs:decide,ops who:curt
    Owner 2026-12-16 (asked in session): $300 a year, and DBA's reserve model. Provider caps, published books and the review log are still to do
- [/] **Web gate** passes (master plan §9) ^PL8 needs:ops after:PL7 who:curt
  The status site's web gate checks every item of master plan §9: features live, phases 0–7 done (PL8 itself aside), 14 days of green production checks, PL5 closed, the family drill and a `### Public drill on` entry in docs/ops/family-drill.md, and the owner's sign-off line in status/decisions.md (`scripts/status-data.test.js`).
  **Left (owner)**: everything it checks

## Phase 8: iOS and Android apps

- [/] Capacitor shells and native plugins ^M1
  Full row: [todo/status_notes.md](todo/status_notes.md).
  - [ ] Run the plugins on real devices needs:ops who:curt
    Apple's App Attest root was added on 2026-12-12 (docs/ops/setup.md §6).
  - [ ] Check-ins with no person present and a native sign-in path, waiting on DBA (spec/native.md §4) after:dba-native
- [/] Store accounts, privacy forms, account deletion, export compliance, screenshots ^M2 needs:ops who:curt
  **Account deletion** on the web and in the apps (`DELETE /api/v1/me`, home screen): it waits until the person has left or destroyed every live secret, so nobody loses one, and asks before giving up a balance (`src/vault/account-delete.test.js`, `frontend/tests/account.spec.js`).
  [docs/ops/store-forms.md](docs/ops/store-forms.md): privacy labels and Data safety answers from the code, the encryption facts for export compliance, and content rating.
  `npm run screenshots` makes store screenshots at App Store and Play sizes from the real app.
  The apps show the balance but never sell it or point to where it is sold.
  **Left (owner)**: Apple Developer and Play Console accounts, the export classification, and filling in the forms
- [ ] TestFlight external testing and Play closed testing (after PL8) ^M3 needs:ops,release after:PL8 who:curt #external
- [ ] App Store and Play Store release ^M4 needs:release after:M3 who:curt #external

## Requests from other apps: Fragment Kit

Requested 2026-12-06; plan [`todo/fragment_kit.md`](todo/fragment_kit.md). K1 and K3 built 2026-12-06 (not deployed); K2 waits on DBA; K4 on DBA B20; K5 on an owner decision.

- [x] CORS preflight for requests from DBA's frame (explicit allowed headers) ^K1
  `OPTIONS` on `/api/v1/*` routes: 204, any origin, the route's methods, `CORS_HEADERS` (`authorization`, `dpop`, `dba-confirmation`, `content-type`, `idempotency-key`, `x-njm-pin`), no credentials; unknown paths 404 (`src/router.js`, `src/vault/app-scope.test.js`).
  Not deployed
- [ ] DBA carries `requested_by` on frame credentials (DBA task B20, FK5) ^dba-fk5 who:dba #external
- [ ] DBA ships Fragment Kit Slice C's `webhook` gates (DBA task B20) ^dba-b20 who:dba #external
- [ ] DBA supports check-ins with no person present and a native sign-in path (spec/native.md §4) ^dba-native who:dba #external
- [ ] Approvers see the requesting app's origin (`requested_by`) ^K2 after:dba-fk5
  **Blocked on DBA:** a plain-grants frame credential does not carry `requested_by` (DBA records it on the enrollment only), and the device name is self-asserted, so the vault has nothing trustworthy to show.
  Asked as DBA B20 FK5.
  Until then apps may open drills only (K3)
- [x] DBA grant resources `secret:<id>` for `notjustme:request` ^K3
  Routes naming a secret pass `secret:<id>` to the grant decision.
  A credential whose notjustme grants all list resources is an app's: it may use only request list/open/get/cancel on matching secrets (`APP_HANDLERS`), open only drills (`app_drill_only`), and no account or custodian route (`resource_not_granted`).
  A grant without resources keeps its meaning.
  An app credential with no resources is indistinguishable from the person's own device; the Fragment Kit now always asks for `secret:<id>` resources (see todo).
  Not deployed
- [ ] Procedure-only secrets answering a DBA `webhook` gate, bound to the action's digest (needs DBA B20) ^K4 after:dba-b20
- [-] Embeddable requester frame that reveals a short value to the embedding app once; **owner decision first** ^K5 needs:decide who:curt
  Owner 2026-12-16 (asked in session): no. Secrets are only ever shown on notjustme.us

## Open proposals

Built so that each can change by editing one table or constant; the owner accepts or amends them
before the public launch. The proposals' text is in [status/decisions.md](status/decisions.md).

- [x] Accept or amend the prices ^P10 needs:decide who:curt done:2026-12-15
  Forced: the owner accepted prices generated from costs on 2026-12-15 (asked in session); status/decisions.md P10
- [x] Accept or amend duress answers ^P11 needs:decide who:curt done:2026-12-15
  Forced: accepted by the owner on 2026-12-15 (asked in session)
- [x] Accept or amend role hand-off ^P12 needs:decide who:curt done:2026-12-15
  Forced: accepted by the owner on 2026-12-15 (asked in session)
- [x] Let any custodian of a secret pay for a further block of use ^custodian-pays needs:js who:claude done:2026-12-17
  POST /api/v1/secrets/:id/use (payForUse, src/vault/billing.js); more_use in every custodian's view, pay button on the secret screen; a block paid twice is refunded; decisions P15. vitest 401; no e2e (needs a spent block)

## Ecosystem principles

One task per declared deviation's plan (AGENTS.md, "Deviations"). When a task is done, remove
its deviation from AGENTS.md in the same commit. Plans that finish an existing task are its
parts: `^loss-budget` (PL7).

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
- [ ] Register notjustme in tally, set TALLY_KEY and check a charge on staging (docs/ops/setup.md §4) ^tally-setup who:curt needs:ops
- [x] Bound what one paid secret can use in a year (requests and statements are unmetered, and pricing assumes 3,000 calls) ^usage-cap who:claude done:2026-12-15
  §4.3.2. pricing/costs.yaml secret_year; refuse or charge past the modelled use, never an approval or veto
  P15: src/vault/use.js counts changes and sampled reads; the owner pays $0.17 a further block, at most one a day, or new requests wait; anchors rest until touched; per-person call limits in wrangler.toml. use.test.js and nearby.spec.js. Not deployed
- [x] Update tar (through the Capacitor CLI) and glob, which Dependabot flags (both are development tools only) ^update-tar-through who:claude done:2026-12-15
  Capacitor CLI 9.2 brings tar 8.1.9; wrangler 4.173.1 also fixes ws (high). glob needs ESLint 10, now its own task
- [x] Decide whether another custodian may pay for a secret: if its owner has died and it is used past its year, new requests wait up to a year (P15) ^decide-whether who:curt done:2026-12-16
  Owner 2026-12-16 (asked in session): yes, any custodian of the secret may pay; paying gives no extra access. Work: ^custodian-pays
- [x] Move to ESLint 10 and its flat config: ESLint 8 brings the last flagged package, glob (moderate, lint only) ^move-to-eslint-10-and who:claude done:2026-12-15
  eslint.config.js; npm audit finds nothing in either lockfile

## Architecture

From a review on 2026-12-20 of how well the code keeps each constant and behaviour in one declared
place. The first group fixes what it found; the second adds tools that would have flagged it, so
the build refuses the next instance rather than relying on review.

- [ ] Declare the procedure's members, types and limits in one schema in packages/core that drives validateProcedure and its messages; generate or check spec/procedure.md's table from it ^procedure-schema who:claude needs:js
  Today the ranges are written three times: in validateProcedure's conditions, again in its messages (packages/core/src/procedure.js:185-200), and in spec/procedure.md:69-70. impl/python must still pass the vectors
- [ ] Classify changes from a rule table over the schema's fields (lower is weaker, removed is weaker, ...), and fail a test when a procedure field has no classification rule ^change-rules who:claude needs:js after:procedure-schema
  compareRest (packages/core/src/changes.js:155-185) has a hand-written if pair per field; a forgotten field reads as neutral, which would let a weakening skip the D10 delay. Add vectors for each rule
- [ ] Give one module the secret record's storage keys and the shape of meta, with named operations; no other module calls storage.put or writes meta directly ^secret-record-store who:claude needs:js
  'meta' is written by 10 modules (secret, billing, use, places, in-place, applying, releasing, bindings, reminders, visibility); key prefixes r:, d:, w:, v:, m:, g:, once:, duress:, credit: are string literals
- [ ] Replace the mixins copied onto SecretRecord.prototype with modules that act on the record only through its named operations ^secret-record-mixins who:claude needs:js after:secret-record-store
- [ ] Put durations (second, hour, day, year in seconds and milliseconds) in one shared module and use them everywhere instead of 86400, 3600 * 1000, 86400e3 and 60_000 ^duration-constants who:claude needs:js
- [ ] List the API's error codes in one table with their statuses; check() takes a listed code, a test fails on an unlisted one, and docs or the API publish the list for clients ^error-codes who:claude needs:js
  About 207 check(..., status, 'code', ...) sites with free-string codes
- [ ] Give packages/core one public entry point; src/ imports core through it instead of ../../packages/core/src/ paths ^core-entry who:claude needs:js
- [ ] Identify tools that would have flagged these problems: duplicate code (jscpd), magic numbers (ESLint no-magic-numbers), import boundaries (no-restricted-imports, dependency-cruiser, eslint-plugin-boundaries), complexity (ESLint complexity, max-depth, max-statements), unused exports (knip) and JSDoc type checking (tsc --checkJs). Measure each on the tree and recommend which to adopt, with thresholds ^arch-tools-survey who:claude needs:js,docs
  Write the findings in todo/ and add a task for each tool chosen; record any new owner decision in status/decisions.md
- [ ] Add the chosen checks to npm run lint and CI, with a baseline that may only shrink, as check-file-sizes does, so existing findings are listed and new ones fail ^arch-tools-ci who:claude needs:js after:arch-tools-survey
- [ ] Add architecture tests that encode this review's rules: storage.put only in the record module, every procedure field classified, every error code listed, src/ reaches core only through its entry point ^arch-tests who:claude needs:js,tests after:arch-tools-ci
- [ ] Gate releases on the architecture checks: deploy-staging.yml and deploy-prod.yml run them, and the status site shows their counts and baselines over time ^arch-tools-release who:claude needs:js after:arch-tools-ci
