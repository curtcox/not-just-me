# Not Just Me: work

The active work list for this repository, in [Tasklines](https://github.com/curtcox/todo/blob/155fd140095286e1449c6c540c756ec7cb3953a2c71e76383761b6376a044c03/docs/formats/tasklines.md).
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

## Phase 0: foundations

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
- [/] The owner's example procedure end-to-end on staging ^W4 needs:ops after:F4,F5 who:curt
  Passes locally: any two of three, weekdays 9–5 in Chicago kept by the witness, and the parents' house by anchor, with refusals naming time, people and place before it reveals (`src/vault/owner-example.test.js`).
  **Left (owner)**: staging and the witness deployed (F4, F5, [setup §2.9](docs/ops/setup.md)), then the same run there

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

- [ ] DBA carries `requested_by` on frame credentials (DBA task B20, FK5) ^dba-fk5 who:dba #external
- [ ] DBA ships Fragment Kit Slice C's `webhook` gates (DBA task B20) ^dba-b20 who:dba #external
- [ ] DBA supports check-ins with no person present and a native sign-in path (spec/native.md §4) ^dba-native who:dba #external
- [ ] Approvers see the requesting app's origin (`requested_by`) ^K2 after:dba-fk5
  **Blocked on DBA:** a plain-grants frame credential does not carry `requested_by` (DBA records it on the enrollment only), and the device name is self-asserted, so the vault has nothing trustworthy to show.
  Asked as DBA B20 FK5.
  Until then apps may open drills only (K3)
- [ ] Procedure-only secrets answering a DBA `webhook` gate, bound to the action's digest (needs DBA B20) ^K4 after:dba-b20

## Proof of person and place for other services

Owner request 2026-12-23. A relying service should be able to ask for proof that a person is at a known
place, seen and heard by devices kept there, and that someone who knows them has confirmed it is them.
Today an anchor shows a code and can only release a share of a secret; anchors.md §4 says a relayed
code defeats it. Nothing here waits for phase 6 to be designed, but none of it can be used until
notjustme.us is deployed (F4).

- [ ] Decide what an anchor may see and hear, and what it may keep ^place-senses-decide needs:decide who:curt after:place-senses-plan
  Accept or amend the plan's threat model before anything records a room. Proposed: nothing runs until someone at the place starts a check; a light and a sound say so; raw audio and pictures never leave the anchor and are deleted when the check ends; face and voice templates only by each person's consent.
- [ ] Plan anchors with a camera and a microphone, and what they prove ^place-senses-plan needs:docs who:claude
  todo/place_senses.md, plus docs/threat-model.md. A new place strength, `sensed`, above `witnessed`. Consider: a photo or recording held up to the anchor, a live deepfake, a relayed call, a stolen anchor, visitors and children in the room, consent law for recording, and a person who cannot be recognized that day (the check fails, with another way to go on).
- [ ] A challenge that goes both ways between the phone and the anchor ^place-challenge needs:js,tests,docs after:place-senses-decide
  The phone shows a signed code that the anchor's camera reads, and plays a short random sound that its microphone hears, within seconds, for one request. This proves the person's device is in the room, which a typed code does not, and needs no recognition of anyone. Build this first.
- [ ] Recognize the person at the anchor, on the anchor ^place-person needs:js,tests,docs after:place-challenge
  Face and voice compared on the device with random prompts (turn your head, say these words). A result is a strength with its measured error rates, never a certain yes. One signal among several: it cannot meet a requirement alone.
- [ ] A signed proof of place that another service can check ^place-proof needs:js,tests,docs after:place-senses-plan
  A `notjustme-place-proof/1` statement: person, anchor, strength, method, time, and the digest of the request it is for, valid for minutes. Without a secret or a share. Carried as evidence in a DBA webhook gate answer (DBA `^mp-gate-evidence`). The service learns the place's name in its own terms, never coordinates.
- [ ] A condition that someone else has confirmed who the person is ^identity-condition needs:js,tests,docs
  In spec/procedure.md: `identity: { of, confirmed_by, at_least, methods }`, apart from those people's approval. Uses P2PMFA's signed receipt (`^identity-receipt` there). Adding it strengthens a procedure; removing it is a weakening (spec/changes.md).
- [ ] Approvers that are software agents ^agent-approvers needs:js,tests,docs
  A person leaf assumes a passkey and a person. Add an `agent` leaf with its own DBA account and device key, always shown as an agent, never counted as a person, and never enough alone. The procedure tree already says "me and at least 3 of these 4".
- [ ] Extra conditions when a request looks unusual ^scrutiny-conditions needs:decide who:curt
  Decide whether a procedure may name conditions that apply only at a raised scrutiny level, such as a longer wait or one more approver. The level could only ever add conditions, and the witness must be able to check it was applied. Otherwise the vault could hide that a request was unusual.

## Open proposals

Built so that each can change by editing one table or constant; the owner accepts or amends them
before the public launch. The proposals' text is in [status/decisions.md](status/decisions.md).

## Ecosystem principles

One task per declared deviation's plan (AGENTS.md, "Deviations"). When a task is done, remove
its deviation from AGENTS.md in the same commit. Plans that finish an existing task are its
parts: `^loss-budget` (PL7).

- [ ] Register notjustme in tally, set TALLY_KEY and check a charge on staging (docs/ops/setup.md §4) ^tally-setup who:curt needs:ops

## Architecture

From a review on 2026-12-20 of how well the code keeps each constant and behaviour in one declared
place. The first group fixes what it found; the second adds tools that would have flagged it, so
the build refuses the next instance rather than relying on review.

- [x] Declare the procedure's members, types and limits in one schema in packages/core that drives validateProcedure and its messages; generate or check spec/procedure.md's table from it ^procedure-schema who:claude needs:js done:2026-12-22
  Today the ranges are written three times: in validateProcedure's conditions, again in its messages (packages/core/src/procedure.js:185-200), and in spec/procedure.md:69-70. impl/python must still pass the vectors
  Procedure validation follows the member schema and a test checks the spec table. Compared 332 inputs with the prior validator. Vitest 413, Python 4, lint and unchanged vectors passed.
- [x] Classify changes from a rule table over the schema's fields (lower is weaker, removed is weaker, ...), and fail a test when a procedure field has no classification rule ^change-rules who:claude needs:js after:procedure-schema done:2026-12-22
  compareRest (packages/core/src/changes.js:155-185) has a hand-written if pair per field; a forgotten field reads as neutral, which would let a weakening skip the D10 delay. Add vectors for each rule
  Rule tables cover each declared procedure and condition field. All 29 change vectors match prior classifications and reasons in both directions. Vitest 437, Python 4, lint and vector checks passed.
- [x] Give one module the secret record's storage keys and the shape of meta, with named operations; no other module calls storage.put or writes meta directly ^secret-record-store who:claude needs:js done:2026-12-22
  'meta' is written by 10 modules (secret, billing, use, places, in-place, applying, releasing, bindings, reminders, visibility); key prefixes r:, d:, w:, v:, m:, g:, once:, duress:, credit: are string literals
  SecretStore owns persisted secret metadata, keys and named operations. Person, usage and reminder Durable Objects retain their separate storage. Legacy layout test, Vitest 438, real Worker smoke, lint and vectors passed.
- [x] Replace the mixins copied onto SecretRecord.prototype with modules that act on the record only through its named operations ^secret-record-mixins who:claude needs:js after:secret-record-store done:2026-12-22
  SecretRecord declares all 61 existing methods explicitly. Feature modules take the record as an argument and use its named operations. Vitest 438, lint, vectors and real two-Worker smoke passed.
- [x] Put durations (second, hour, day, year in seconds and milliseconds) in one shared module and use them everywhere instead of 86400, 3600 * 1000, 86400e3 and 60_000 ^duration-constants who:claude needs:js done:2026-12-22
  Shared fixed-duration units across the vault, witness, browser and tooling. Vitest 409, Playwright 30, Python 4, lint and vector checks passed.
- [x] List the API's error codes in one table with their statuses; check() takes a listed code, a test fails on an unlisted one, and docs or the API publish the list for clients ^error-codes who:claude needs:js done:2026-12-22
  About 207 check(..., status, 'code', ...) sites with free-string codes
  Local API errors share a status table and a checked client reference. Preserved code/status pairs at 243 check and throw sites. Vitest 412, local two-Worker smoke, lint and vectors passed.
- [x] Give packages/core one public entry point; src/ imports core through it instead of ../../packages/core/src/ paths ^core-entry who:claude needs:js done:2026-12-22
  Vault and witness source and tests use packages/core/index.js. All 409 Vitest tests, the local two-Worker smoke test, lint and vector checks passed.
- [x] Identify tools that would have flagged these problems: duplicate code (jscpd), magic numbers (ESLint no-magic-numbers), import boundaries (no-restricted-imports, dependency-cruiser, eslint-plugin-boundaries), complexity (ESLint complexity, max-depth, max-statements), unused exports (knip) and JSDoc type checking (tsc --checkJs). Measure each on the tree and recommend which to adopt, with thresholds ^arch-tools-survey who:claude needs:js,docs done:2026-12-22
  Write the findings in todo/ and add a task for each tool chosen; record any new owner decision in status/decisions.md
  Measurements, reproduction settings and recommended thresholds are in todo/architecture-tool-survey.md. Four integration tasks are under ^arch-tools-ci.
- [x] Add the chosen checks to npm run lint and CI, with a baseline that may only shrink, as check-file-sizes does, so existing findings are listed and new ones fail ^arch-tools-ci who:claude needs:js after:arch-tools-survey done:2026-12-22
  - [x] Enforce Worker core imports and ESLint complexity, depth and statement ceilings ^arch-eslint who:claude needs:js done:2026-12-22
    Worker core import and depth checks have zero baseline. Complexity and statement findings are tracked per function and score. Lint and 441 Vitest tests passed.
  - [x] Gate new exact clones with the jscpd fingerprint baseline ^arch-jscpd who:claude needs:js done:2026-12-22
    jscpd 5.4.4 measures exact clones and occurrence counts at 8 lines and 70 tokens. Lint accepts one known fingerprint and rejects new copies.
  - [x] Check Knip unused exports and unresolved imports with the measured entry points ^arch-knip who:claude needs:js done:2026-12-22
    Knip 6.57.0 checks the surveyed entry points. Lint lists 68 known unused exports by file and symbol and requires zero unresolved imports.
  - [x] Gate the zero-diagnostic TypeScript checkJs pilot ^arch-checkjs who:claude needs:js done:2026-12-22
    Pinned TypeScript 7.1.2 and Node 22 types. The exact four-file checkJs pilot passes with zero diagnostics and rejects a deliberately mistyped value.
  npm run lint runs all four checks and lists saved findings. CI compares allowances against the base revision. Regression probes rejected new findings, larger scores and added allowances. Vitest 442, lint and vectors passed.
- [x] Add architecture tests that encode this review's rules: storage.put only in the record module, every procedure field classified, every error code listed, src/ reaches core only through its entry point ^arch-tests who:claude needs:js,tests after:arch-tools-ci done:2026-12-23
  ESLint checks Worker core imports and secret storage writes. Regression probes verify both boundaries. Existing schema and API error checks pass in the 29-test targeted run. Lint and vectors passed.
- [/] Gate releases on the architecture checks: deploy-staging.yml and deploy-prod.yml run them, and the status site shows their counts and baselines over time ^arch-tools-release who:claude needs:js after:arch-tools-ci

## Diagnostics

- [ ] SubEtha releases its diagnostics client (its ^diag-client) ^diag-ready who:subetha #external
  SubEtha's client is on its main and live, 2026-12-23 (https://subetha.us/sdk/v0.1.0/reports.js).
- [x] "Report a problem": send a diagnostic log through SubEtha ^diagnostics needs:tests who:claude after:diag-ready done:2026-12-23
  Owner decisions 2026-12-22. An app sends a log only when the person agrees: they press "Report a problem", or accept the offer made after an error. They see exactly what will be sent first. Tokens, keys and message contents are always removed. Reports are encrypted on the sender's device; only the topic's owner, and agents the owner gives a read-only key, can read them. Everyone can report, signed in or not. An unpaid user can send 5 reports an hour and 20 a day from one device; a report sent in parts counts once.
  Use SubEtha's diagnostics client, with this app's topic in its configuration (none in a fork until its owner sets one), and record this app's own steps and errors. Leave out secret values, names, circles and procedures. Nothing from the vault's own origin is recorded. Test that reporting works signed out, that planted secrets are removed, and that nothing is sent without agreement. Disclose it where the app says what it sends.
  Claimed with --force: ^diag-ready is #external and only SubEtha may tick it, but its client is already on its main and live.
  "Report a problem" is in the web app (/app/) once an owner sets a topic. Off here: the owner still has to run 'subetha reports init @you/notjustme-reports' and set frontend/js/app/reports-config.js (docs/problem-reports.md). Error messages and everything the vault is asked or answers are never recorded. Left out: the public pages, whose policy allows no script or connection, and the native apps. Evidence: 5 browser tests, one opening the sealed report after a real secret was made (frontend/tests/problem-reports.spec.js), and scripts/problem-reports.test.js.
