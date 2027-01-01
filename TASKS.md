# Not Just Me: work

The active work list for this repository, in [Tasklines](https://github.com/curtcox/todo/blob/82743030a7407ae35a89abcde853a261e8251a09134b2a2c74a07f55ff42eede/docs/formats/tasklines.md).
See [completed tasks](TASKS-done.md) for the archive. The plan is [`todo/master_plan.md`](todo/master_plan.md),
and decisions are in [`status/decisions.md`](status/decisions.md). Agents: see "Work tracking" in
[AGENTS.md](AGENTS.md). The status site reads the `## Phase N:` sections in both files.
Each phase row is a top-level task named by its ID.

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
- @subetha subetha.us, in ../subetha
- @p2pmfa P2PMFA, in ../P2PMFA

## Phase 0: foundations

- [ ] Cloudflare accounts A (vault) and B (witness); holding page on notjustme.us; staging subdomain ^F4 needs:ops who:curt
  Worker, holding page, `/health`, `/version`, staging and production deploy workflows built.
  **Left (owner)**: accounts, token, GitHub environments and variables, first deploys (setup §2)
  Staging [run 52125414240](https://github.com/curtcox/not-just-me/actions/runs/52125414240) on main at db9984f skipped the deploy job before any steps. The push gate requires the repository Actions variable NJM_STAGING_DEPLOY_ENABLED=true. GitHub currently has no such variable and lists only the github-pages environment. Neither vault hostname resolved during verification. Vault and witness Wrangler dry runs passed for staging and production. **Left (owner)**: configure separate Cloudflare accounts and scoped tokens, vault R2 buckets, required Worker keys, and all four GitHub deployment environments with their variables, secrets and production approvals. Deploy and verify the witness and vault in each environment, wire the witness URLs into the vaults, then verify health. First run staging manually on main and enable the repository flag after it succeeds. Approve production once staging serves the same commit. See [setup §2](docs/ops/setup.md#2-cloudflare-f4).
  Owner 2026-12-31 (asked in session): aim for the invite-only family launch; public launch work waits until 2027-07-01. This is the one setup sitting, all of docs/ops/setup.md section 2: accounts A and B, tokens, environments, VAULT_HPKE_SECRET and PUSH_VAPID_KEY, buckets, staging, production and the witness. It covers what ^V1, ^W1 and ^FL1 left to the owner.
  2026-12-31: the four GitHub environments exist (main only; production ones need the owner). scripts/make-worker-keys.mjs makes the keys and buckets; nothing is made yet. Left: two tokens, account B, the variables, then the deploys (docs/ops/setup.md section 2).
- [ ] Register DBA audience `notjustme.us`; file the DBA backlog item for G6 (device-signed statements) ^F5 who:claude after:F4
  Audience definitions, a validated registration script and the G6 request text are ready.
  **Left (owner)**: API key, register both audiences, file G6 in DBA (setup §3)
  2026-12-15: G6 filed in DBA as ^g6-statements (todo/g6_device_statements.md). Left (owner): Cloudflare first deploys (F4; notjustme.us does not answer yet), API key, register both audiences
  2026-12-15: DBA built G6 (device statements; deployed with DBA 456b347, SDK v1.8.0); moving approvals to them is ^g6-adopt
  Both DBA registration dry runs validated the expected audience and namespace (staging.notjustme.us → notjustme-staging, notjustme.us → notjustme), with no API calls. G6 is already deployed. **Left (owner)**: after F4, verify both vaults serve the correct DBA account at /.well-known/devicebasedauth.json, create an audiences:write key and check the balance covers two registrations, run the registration for each environment, and confirm both audiences in DBA. See [setup §3](docs/ops/setup.md#3-devicebasedauthorg-audience-f5).
  Owner 2026-12-31 (asked in session): agents do this after ^F4, with a short-lived key the owner approves; the two registrations are paid from credit already there. State the price first.

## Phase 1: spec, threat model, crypto core, spikes

- [x] Spike: WebAuthn PRF and backup flags across browsers and security keys ^S1 needs:ops who:curt done:2026-12-31
  GO in Chromium (CI regression test); **Left**: real-device matrix ([write-up](done/spike-s1-webauthn-prf.md))
  Owner 2026-12-31 (asked in session): accept the specs and the threat model as drafted for the family launch, without a separate read; read the public limits page during the family drill; do the phone tests in the staging trial; start with no critical secret in it. The spike's answer is GO in Chromium; the real-device passkey matrix was not run and moved to ^W4.
- [/] `spec/`: procedure language, compiler, statements, request lifecycle, audit chain, change classes, witness protocol ^S6
  All seven drafted: procedure.md, sharing.md (compiler), statements.md, requests.md (lifecycle), audit chain (audit.js), changes.md, witness.md.
  Statements and lifecycle are implemented with vectors.
  **Left**: owner review; the anchor protocol goes into a spec in phase 3
  - [x] Owner review of the drafted specs ^specs-review needs:review who:curt done:2026-12-31
    Owner 2026-12-31 (asked in session): accept the specs and the threat model as drafted for the family launch, without a separate read; read the public limits page during the family drill; do the phone tests in the staging trial; start with no critical secret in it. Accepted as drafted, not read through by the owner; the outside review before public sign-up still stands.
  - [x] The anchor protocol spec, in phase 3 done:2026-12-15
    spec/anchors.md: pairing, codes, nearby links, release, and contributions to re-shared changes
- [x] `docs/threat-model.md` ^S7 needs:review who:curt done:2026-12-31
  Written.
  **Left (owner)**: review
  Owner 2026-12-31 (asked in session): accept the specs and the threat model as drafted for the family launch, without a separate read; read the public limits page during the family drill; do the phone tests in the staging trial; start with no critical secret in it. Accepted as drafted, not read through by the owner.

## Phase 2: vault MVP (reveal short values)

- [x] Vault Worker, Durable Objects, `API_ROUTES`, policy share ^V1 needs:ops who:curt done:2026-12-31
  Reveal and drill flow works end to end with DBA credentials, in Vitest (`src/vault/flow.test.js`) and in workerd (`npm run smoke:local`).
  Routes are in `src/router.js`, the records in `src/vault/`.
  Approvals are DBA device statements (DBA-Statement header, spec/statements.md §2).
  **Left (owner)**: `VAULT_HPKE_SECRET` per environment ([setup §2.5](docs/ops/setup.md))
  - [x] Sign approvals as DBA device statements (dba-statement+jwt, DBA ^g6-statements, SDK v1.8.0) instead of the DPoP-nonce fallback; re-vendor dba-verify ^g6-adopt who:claude done:2026-12-15
    Statements are DBA device statements in the DBA-Statement header (signed payload = body, key of the call's credential); evidence {payload, credential, statement}, checked again by the witness; vendor at DBA 456b347; web app on SDK v1.8.0. vitest 356, e2e 25, smoke:local pass
  Owner 2026-12-31 (asked in session): aim for the invite-only family launch; public launch work waits until 2027-07-01. Built. The step left, VAULT_HPKE_SECRET for each environment (setup 2.5), is now part of ^F4.
- [/] Web app: sign-in, authenticators, secrets, invitations, procedure builder, request, approve, reveal, re-key ^V2
  At `/app/`, with no framework: DBA sign-in (browser SDK, or a test device locally), WebAuthn PRF leaf keys, invitations by link, an all / at-least-N / any-one builder with a live plain-language preview, requests with matching numbers, one-screen approval, reveal with immediate re-key, drills.
  **Left**: try it with the real DBA SDK once F5 is done; usability pass on phones
  - [ ] Try it with the real DBA SDK ^real-dba-sdk after:F5
  - [-] Usability pass on phones ^phone-usability needs:review who:curt
    Owner 2026-12-31 (asked in session): accept the specs and the threat model as drafted for the family launch, without a separate read; read the public limits page during the family drill; do the phone tests in the staging trial; start with no critical secret in it. Moved to ^W4.
- [/] Notices by email and Web Push, with delivery failures shown ^V3
  Web Push works (ported from DBA, encrypted to the browser): custodians hear of new requests and of each use, and the requester hears when the request is approved or ends.
  Every result, failures included, is in the audit chain.
  Email too, through Amazon SES, to an address each person confirms with a code (`src/vault/email.js`).
  **Left (owner)**: `PUSH_VAPID_KEY` and the SES settings per environment ([setup §2.6](docs/ops/setup.md))
  - [x] Choose an email provider ^V3-provider needs:decide who:curt done:2026-12-16
    Owner 2026-12-16 (asked in session): Amazon SES, as DBA uses
  - [x] Email notices after:V3-provider done:2026-12-17
    src/vault/email.js (SES v2, SigV4, ported from DBA e0bb061); an address per person confirmed by a code (person-email.js, POST/DELETE /api/v1/me/email); every request notice also by email, priced as email_notice ($0.000219); form under Notices. vitest 409, e2e 30. Sends once ^V3-ses is done
  - [ ] Verify notjustme.us in Amazon SES and store its sending key ^V3-ses needs:ops,secrets who:curt start:2027-07-01
    Owner 2026-12-31 (asked in session): set up Amazon SES for devicebasedauth.org only for now; the other sites wait until 2027-07-01.
- [ ] Three-party e2e test against a local DBA; staging deploy ^V4 after:F4,F5
  `frontend/tests/app.spec.js` passes with three browser contexts against a fake DBA issuer (`scripts/fake-dba-server.mjs`).
  **Left**: the same against a real local DBA, and on staging (F4, F5)

## Phase 3: witnesses, time and place

- [ ] Time witness Worker (account B): windows, exceptions, validity, waits, vetoes, rate limits ^W1 who:claude after:F4
  `witness/` is its own Worker ([spec/witness.md](spec/witness.md)).
  The owner's device signs each version document; the witness timestamps requests, checks every statement's DBA evidence itself, takes vetoes straight from custodians, and releases its share only when its own clock agrees.
  Tests cover a DST change, exceptions, the vault's clock disagreeing, vetoes, rate limits and failing closed (`src/vault/witness-flow.test.js`), the smoke run uses both Workers, and the app has day-and-hour and wait controls and a Stop button.
  **Left (owner)**: account B, `WITNESS_SECRET` and `WITNESSES` ([setup §2.9](docs/ops/setup.md)); countersigned heads (spec §5)
  Owner 2026-12-31 (asked in session): aim for the invite-only family launch; public launch work waits until 2027-07-01. Account B, WITNESS_SECRET and WITNESSES (setup 2.9 and 2.10) are now part of ^F4. Left here for an agent: countersigned heads (spec section 5).
- [ ] The owner's example procedure end-to-end on staging ^W4 needs:ops after:F4,F5 who:curt
  Passes locally: any two of three, weekdays 9–5 in Chicago kept by the witness, and the parents' house by anchor, with refusals naming time, people and place before it reveals (`src/vault/owner-example.test.js`).
  **Left (owner)**: staging and the witness deployed (F4, F5, [setup §2.9](docs/ops/setup.md)), then the same run there
  Owner 2026-12-31 (asked in session): accept the specs and the threat model as drafted for the family launch, without a separate read; read the public limits page during the family drill; do the phone tests in the staging trial; start with no critical secret in it. So this trial also covers, on the family's real phones: passkey behavior on each device (from ^S1, done/spike-s1-webauthn-prf.md) and a usability pass (from ^phone-usability).

## Phase 6: family launch on notjustme.us

- [x] Production deploy workflow with environment approval; witness production deploy ^FL1 needs:ops who:curt done:2026-12-31
  Deploy production and Deploy time witness are manual, need the owner's approval, and refuse unless staging serves the commit.
  Invite-only signup (D5, P7): `SIGNUP=invite` lets `FOUNDERS` and invited people create secrets; `closed` stops new secrets in an incident.
  **Left (owner)**: setup §2, then the first production deploys
  Owner 2026-12-31 (asked in session): aim for the invite-only family launch; public launch work waits until 2027-07-01. Built. The steps left, setup section 2 and the first production deploys, are now part of ^F4.
- [ ] Runbooks, internal security review log, production live checks ^FL2 after:F4 who:claude
  [docs/ops/runbooks.md](docs/ops/runbooks.md): deploy, rollback, witness outage, key rotation (both keys keep a previous key while secrets move), incident, live checks, invitations.
  [docs/security/review-log.md](docs/security/review-log.md): 13 items, none high open; fixes for opaque decrypt targets, non-text messages to sign, an unseen audit chain (the app's Activity section) and byte-counted body limits.
  Live checks now check config, the witness, the app's CSP and the DBA domain file (`ok` vs `up`).
  **Left (owner)**: 14 days of green production checks
  Owner 2026-12-31 (asked in session): agents watch for the 14 days of passing production checks once the site is up.
- [ ] Family drill recorded ^FL3 needs:ops after:F4 who:curt
  Guide and record template in [docs/ops/family-drill.md](docs/ops/family-drill.md).
  **Left (owner)**: run it in production
  Owner 2026-12-31 (asked in session): accept the specs and the threat model as drafted for the family launch, without a separate read; read the public limits page during the family drill; do the phone tests in the staging trial; start with no critical secret in it. The drill includes reading notjustme.us/limits and saying whether anything there is a surprise.

## Phase 7: public web launch

- [ ] Prepaid balance, pricing, price-floor tests ^PL1 needs:decide,ops who:curt start:2027-07-01 after:public-price-review
  src/vault/billing.js: balances in integer micro-dollars per account; a secret's first year is charged when it is created and renewed when next used, notices and documents are charged as used, and refused actions are refunded.
  A lack of balance refuses only what costs money: notices are recorded as undelivered (`unfunded`), and requests, approvals and secrets are untouched (P7).
  Since 2026-12-15 tally manages prepaid balances and top-ups (^tally-balances).
  Price-floor tests check each price is at least twice its modelled cost.
  `BILLING=on` turns it on; founders and `SPONSORED` accounts are never charged.
  The cost-based method in P10 is approved. The current rates are provisional.
  **Left (owner)**: review the updated price table before enabling public billing and complete ^tally-setup.
  Owner 2026-12-31 (asked in session): aim for the invite-only family launch; public launch work waits until 2027-07-01.
  Owner 2026-12-31 (asked in session): “Approve the cost-based method, keep the current rates provisional, and bring me an updated table before public billing.”
- [x] Terms, privacy, user docs, published change classification ^PL2 needs:docs who:claude done:2026-12-31
  notjustme.us/pricing, /limits (who can defeat what, and the honest limits of the threat model), /changes (the published change classification, R7.6), /help (user guide), /privacy and /terms, linked from the home page.
  `scripts/public-pages.test.js` checks the pages against the prices, top-up limits, change waits and duress hold the vault applies; `frontend/tests/holding-page.spec.js` loads each one.
  **Left (owner)**: legal review of terms and privacy, which are marked as drafts
  Owner 2026-12-31 (asked in session): use the terms approved for devicebasedauth.org on 2026-12-30 (its frontend/terms.html and privacy.html) for the entity, address, contact, age, venue, liability cap and refunds; where a draft leaves a choice open, say what the code does today; no lawyer. Do not publish: the owner reads each page first (^legal-approve).
  Terms and privacy take effect 2026-12-31; scripts/public-pages.test.js requires a real date. notjustme.us does not resolve yet, so nobody sees the pages until production is set up.
- [ ] External security review; findings closed ^PL5 needs:review who:curt start:2027-03-27
  [docs/security/external-review.md](docs/security/external-review.md): scope, packet, questions (N1 first) and how to record findings.
  **Left (owner)**: engage the reviewer, and close every high and critical finding
  Owner 2026-12-16 (asked in session): outside security reviews are deferred, so open sign-up waits; the invite-only family launch does not
  Put off by the owner, as noted above. No date was named, so this returns for a look on 2027-03-27
  Owner 2026-12-31 (asked in session): “Plan all three together with a shared reviewer shortlist and separate scopes. Bring me the plan before any outreach or spending.” Planning is tracked in P2PMFA's ^review-planning.
- [ ] Universal links and App Links files; demo account for store review ^PL6 after:M1
  `/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json` are served from the GitHub variables `APPLE_APP_IDS`, `ANDROID_PACKAGE` and `ANDROID_CERT_SHA256`, and return 404 until they are set (`src/router.test.js`).
  [docs/ops/store-review.md](docs/ops/store-review.md) sets up the demo account.
  **Left**: app ids (M1), and how a reviewer signs in to DBA
- [ ] Open signup ^PL7 needs:ops after:PL1,PL2,PL5,legal-approve,loss-controls-stage who:curt start:2027-07-01
  `SIGNUP=open` lets anyone create secrets, but only while `BILLING=on`, so an open service never spends the owner's money (`src/vault/signup.test.js`).
  Runbooks §8 lists when and how to open it.
  **Left (owner)**: open it after PL1, PL2 and PL5
  - [ ] Loss budget, provider alerts, reserve target, published books and review log, before `BILLING=on` and open sign-up ^loss-budget needs:decide,ops who:curt start:2027-07-01
    Owner 2026-12-16 (asked in session): $300 a year, and DBA's reserve model. Provider caps, published books and the review log are still to do
    Owner 2026-12-31 (asked in session): aim for the invite-only family launch; public launch work waits until 2027-07-01.
    Owner 2026-12-31 (asked in session): “Plan provider alerts and verify in staging that we can pause new paid activity while keeping existing recovery flows available.” Staging evidence is tracked in ^loss-controls-stage.
  Owner 2026-12-31 (asked in session): aim for the invite-only family launch; public launch work waits until 2027-07-01.
- [ ] **Web gate** passes (master plan §9) ^PL8 needs:ops after:PL7 who:curt start:2027-07-01
  The status site's web gate checks every item of master plan §9: features live, phases 0–7 done (PL8 itself aside), 14 days of green production checks, PL5 closed, the family drill and a `### Public drill on` entry in docs/ops/family-drill.md, and the owner's sign-off line in status/decisions.md (`scripts/status-data.test.js`).
  **Left (owner)**: everything it checks
  Owner 2026-12-31 (asked in session): aim for the invite-only family launch; public launch work waits until 2027-07-01.
- [x] Read the finished Terms and Privacy pages and approve publishing them ^legal-approve needs:legal who:curt after:PL2 done:2026-12-31
  Owner 2026-12-31 (asked in session): "Approved, publish", after a reading copy of all eight pages.
- [ ] Prepare the updated public billing price table ^public-price-review who:claude needs:docs start:2027-07-01
  Refresh the cost estimates using available measured usage and current provider costs. Generate the proposed price table using P10, verify the price floors, and give Curt the updated table and any evidence gaps before public billing.
- [ ] Plan provider alerts and verify the paid-activity pause on staging ^loss-controls-stage who:claude needs:js,tests,docs after:F4,tally-setup start:2027-07-01
  Prepare provider alert thresholds and how Curt will receive and act on them. On staging, check that the spending response pauses new paid activity while existing recovery flows remain available. Record both outcomes before public billing.

## Phase 8: iOS and Android apps

- [/] Capacitor shells and native plugins ^M1
  Full row: [todo/status_notes.md](todo/status_notes.md).
  - [ ] Run the plugins on real devices ^plugin-devices needs:ops who:curt start:2027-07-01
    Apple's App Attest root was added on 2026-12-12 (docs/ops/setup.md §6).
    Owner 2026-12-31 (asked in session): no native store apps in the first half of 2027; put this off until 2027-07-01. Building the ports can go on.
  - [ ] Check-ins with no person present and a native sign-in path, waiting on DBA (spec/native.md §4) ^native-checkins after:dba-native
- [ ] Store accounts, privacy forms, account deletion, export compliance, screenshots ^M2 needs:ops who:curt start:2027-07-01
  **Account deletion** on the web and in the apps (`DELETE /api/v1/me`, home screen): it waits until the person has left or destroyed every live secret, so nobody loses one, and asks before giving up a balance (`src/vault/account-delete.test.js`, `frontend/tests/account.spec.js`).
  [docs/ops/store-forms.md](docs/ops/store-forms.md): privacy labels and Data safety answers from the code, the encryption facts for export compliance, and content rating.
  `npm run screenshots` makes store screenshots at App Store and Play sizes from the real app.
  The apps show the balance but never sell it or point to where it is sold.
  **Left (owner)**: Apple Developer and Play Console accounts, the export classification, and filling in the forms
  Owner 2026-12-31 (asked in session): no native store apps in the first half of 2027; put this off until 2027-07-01. Building the ports can go on.
- [ ] TestFlight external testing and Play closed testing (after PL8) ^M3 needs:ops,release after:PL8 who:curt #external start:2027-07-01
  Owner 2026-12-31 (asked in session): no native store apps in the first half of 2027; put this off until 2027-07-01. Building the ports can go on.
- [ ] App Store and Play Store release ^M4 needs:release after:M3 who:curt #external start:2027-07-01
  Owner 2026-12-31 (asked in session): no native store apps in the first half of 2027; put this off until 2027-07-01. Building the ports can go on.

## Requests from other apps: Fragment Kit

Requested 2026-12-06; plan [`todo/fragment_kit.md`](todo/fragment_kit.md). K1 and K3 were built on 2026-12-06 and await deployment. DBA deployed the prerequisites for K2 and K4 on 2026-12-13. Vault implementation remains open for both. The owner cancelled K5 on 2026-12-16.

- [x] DBA carries `requested_by` on frame credentials (DBA task B20, FK5) ^dba-fk5 who:dba #external done:2026-12-27
  DBA B20 records FK5 deployed on 2026-12-13. Verified against DBA main b792efa on 2026-12-27, when the production v1.4 and v1.5 frames both returned HTTP 200.
- [x] DBA ships Fragment Kit Slice C's `webhook` gates (DBA B20, FK3) ^dba-b20 who:dba #external done:2026-12-27
  DBA B20 records the FK3 webhook gate deployment on 2026-12-13. Verified against DBA main b792efa on 2026-12-27. FK4 manifest support remains separate and open.
- [ ] DBA supports check-ins with no person present and a native sign-in path (spec/native.md §4) ^dba-native who:dba #external
- [x] Approvers see the requesting app's origin (`requested_by`) ^K2 after:dba-fk5 who:claude done:2026-12-27
  Use the `requested_by` origin on the DBA frame credential in the approver view. K3 continues to limit app credentials to drills.
  The vault records the verified opening DBA credential’s requested_by origin in the request view and audit entry. Approvers see it as text, including on narrow screens. Tests cover spoofed body and header values, missing or malformed claims, and unchanged request digests. All 470 unit/integration tests, 11 Chromium app tests, lint and the protocol-vector check passed locally.
- [x] Procedure-only secrets answering a DBA `webhook` gate, bound to the action's digest ^K4 after:dba-b20 who:claude done:2026-12-27
  Implemented procedure-only secrets, verified DBA webhook events, digest-bound custodian approvals, optional independent witness decisions and durable signed callbacks. The requester explicitly releases the approved action. Local verification passed 479 unit and integration tests, 12 Chromium tests, lint, file sizes, protocol vectors and the Python reference tests. Live acceptance still depends on vault deployment and DBA registration (F4/F5).

## Proof of person and place for other services

Owner request 2026-12-23. A relying service should be able to ask for proof that a person is at a known
place, seen and heard by devices kept there, and that someone who knows them has confirmed it is them.
Today an anchor shows a code and can only release a share of a secret; anchors.md §4 says a relayed
code defeats it. Nothing here waits for phase 6 to be designed, but none of it can be used until
notjustme.us is deployed (F4).

- [x] Decide what an anchor may see and hear, and what it may keep ^place-senses-decide needs:decide who:curt after:place-senses-plan done:2026-12-29
  Accept or amend the plan's threat model before anything records a room. Proposed: nothing runs until someone at the place starts a check; a light and a sound say so; raw audio and pictures never leave the anchor and are deleted when the check ends; face and voice templates only by each person's consent.
  Curt chose “Approve the device-only check and reserve face and voice recognition for a later decision.” Use local activation, visible and audible capture indicators, local processing, and raw media deletion at the end of each check.
- [x] Plan anchors with a camera and a microphone, and what they prove ^place-senses-plan needs:docs who:claude done:2026-12-23
  todo/place_senses.md, plus docs/threat-model.md. A new place strength, `sensed`, above `witnessed`. Consider: a photo or recording held up to the anchor, a live deepfake, a relayed call, a stolen anchor, visitors and children in the room, consent law for recording, and a person who cannot be recognized that day (the check fails, with another way to go on).
  Published todo/place_senses.md and linked the threat-model extension. Defined witnessed and sensed claims, capture and retention, consent, relay limits, refusal and fallback, and pilot checks.
- [x] A challenge that goes both ways between the phone and the anchor ^place-challenge needs:js,tests,docs after:place-senses-decide who:claude done:2027-01-01
  The phone shows a signed code that the anchor's camera reads, and plays a short random sound that its microphone hears, within seconds, for one request. This adds a fresh device observation without recognizing anyone. A real-time relay remains possible. Build this first.
  Curt confirmed this is the path to implement in ^place-person-decide. Follow the approved capture and retention rules in todo/place_senses.md.
  An anchor sees and hears the phone answer a fresh challenge for one person and request: packages/core/src/sense.js, the vault, and both screens (frontend/js/app/sense-check.js, sense-view.js). Specified in spec/anchors.md §5. Evidence: unit and vault tests, and frontend/tests/senses.spec.js, where a real browser anchor listens to the real sound and a stand-in camera gives it the code; a real code reader also read the code from a drawn video stream. Not tried: a real camera pointed at a real phone, and sound across a real room. Off everywhere but local development (PLACE_SENSORS); turning it on waits for a pilot with consent.
- [-] Recognize the person at the anchor, on the anchor ^place-person needs:js,tests,docs after:place-challenge after:place-person-decide
  Face and voice compared on the device with random prompts (turn your head, say these words). A result is a strength with its measured error rates, never a certain yes. One signal among several: it cannot meet a requirement alone.
  Curt reserved biometric enrollment and recognition for a separate decision.
  Cancelled under Curt's decision in ^place-person-decide. The camera and microphone work is tracked in ^place-challenge.
- [x] A signed proof of place that another service can check ^place-proof needs:js,tests,docs after:place-senses-plan,dba-mp-gate-evidence who:claude done:2027-01-01
  A `notjustme-place-proof/1` statement: person, anchor, strength, method, time, and the digest of the request it is for, valid for minutes. Without a secret or a share. Carried as evidence in a DBA webhook gate answer (DBA `^mp-gate-evidence`). The service learns the place's name in its own terms, never coordinates.
  An anchor of an approval gate signs notjustme-place-proof/1 about whom it saw, without a share; the vault counts it for 10 minutes and sends DBA one piece of gate evidence about the requester (kind place.<anchor id>, sub the phone, method, strength low or medium, never high). Specified in spec/anchors.md §6. Evidence: src/vault/place-proofs.test.js, frontend/tests/gate-place.spec.js (webhook to signed callback in the real Worker runtime), and the evidence was accepted once by verifyGateEvidence from DBA main. Found and fixed on the way: gate answers used redirect "error", which Workers refuse, so no gate (^K4) could have delivered an answer. Not tried against the live DBA: no vault is deployed.
- [ ] A condition that someone else has confirmed who the person is ^identity-condition needs:js,tests,docs after:p2pmfa-identity-receipt
  In spec/procedure.md: `identity: { of, confirmed_by, at_least, methods }`, apart from those people's approval. Uses P2PMFA's signed receipt (`^identity-receipt` there). Adding it strengthens a procedure; removing it is a weakening (spec/changes.md).
- [x] Extra conditions when a request looks unusual ^scrutiny-conditions needs:decide who:curt done:2026-12-29
  Decide whether a procedure may name conditions that apply only at a raised scrutiny level, such as a longer wait or one more approver. The level could only ever add conditions, and the witness must be able to check it was applied. Otherwise the vault could hide that a request was unusual.
  Curt chose “Allow opt-in extra conditions that the witness can independently verify.” Baseline conditions apply at every scrutiny level.
- [ ] P2PMFA ships the request-bound identity receipt and verifier contract ^p2pmfa-identity-receipt who:p2pmfa #external
  P2PMFA ^identity-receipt is open behind its owner decision. Its existing signed yes has a different purpose and is not the integration format.
- [x] DBA webhook gate carries signed evidence to the relying service ^dba-mp-gate-evidence who:dba #external done:2026-12-27
  DBA ^mp-gate-evidence is open and depends on ^mp-plan. The planned payload carries the signed anchor statement through to the relying service.
  Finished in device-based-auth as ^mp-gate-evidence on 2026-12-27 (tasklines audit --fix)
- [x] Decide whether to allow local face and voice recognition at place anchors ^place-person-decide who:curt needs:decide done:2026-12-31
  Owner 2026-12-31 (asked in session): put off to 2027-07-01, since it waits on other work or a public launch. Agents may do the work it waits for before then.
  Owner 2026-12-31 (asked in session): “Leave face and voice recognition out and proceed with the phone challenge. Close the biometric decision.”
- [ ] Design and verify opt-in conditions for raised scrutiny ^scrutiny-conditions-build who:claude needs:js,tests,docs after:scrutiny-conditions
  Specify how the independent witness verifies the required scrutiny level and whether every added condition was met. Exercise both missing evidence and a satisfied request. Keep baseline conditions mandatory at every level.

## Open proposals

Built so that each can change by editing one table or constant; the owner accepts or amends them
before the public launch. The proposals' text is in [status/decisions.md](status/decisions.md).

## Ecosystem principles

One task per declared deviation's plan (AGENTS.md, "Deviations"). When a task is done, remove
its deviation from AGENTS.md in the same commit. Plans that finish an existing task are its
parts: `^loss-budget` (PL7).

- [ ] Register notjustme in tally, set TALLY_KEY and check a charge on staging (docs/ops/setup.md §4) ^tally-setup who:curt needs:ops start:2027-07-01
  Owner 2026-12-31 (asked in session): aim for the invite-only family launch; public launch work waits until 2027-07-01.

## Architecture

From a review on 2026-12-20 of how well the code keeps each constant and behaviour in one declared
place. The first group fixes what it found; the second adds tools that would have flagged it, so
the build refuses the next instance rather than relying on review.

## Diagnostics

- [x] SubEtha releases its diagnostics client (its ^diag-client) ^diag-ready who:subetha #external done:2026-12-27
  SubEtha's client is on its main and live, 2026-12-23 (https://subetha.us/sdk/v0.1.0/reports.js).
  Finished in subetha as ^diag-client on 2026-12-23 (tasklines audit --fix)
