# Not Just Me: master plan

**Plan. Nothing is built yet.** This file is written to be picked up cold. Requirements (`R…`), tensions
(`T…`), DBA gaps (`G…`) and questions (`Q…`) are defined in [`docs/requirements.md`](../docs/requirements.md).
Decisions (`D…`) and accepted proposals (`P…`) are in [`status/decisions.md`](../status/decisions.md).
Progress is tracked in [`TASKS.md`](../TASKS.md) and its [archive](../TASKS-done.md).

## 1. What we are building

Not Just Me ("the vault") keeps a **secret** behind a **procedure** that several independent people
and witnesses must all satisfy before anyone can use it. For example: I approve, my wife approves, my
brother approves, it is 9:00–17:00 America/Chicago, and we are at my parents' house. The secret's key
is *split* so that **no one person, device, server or company holds the whole secret** (D2). That
includes the operator of notjustme.us, Cloudflare and devicebasedauth.org (DBA).

Delivery order (D7):

1. Everything a browser can do ships to **notjustme.us**: first for the owner's family, invite-only
   (D5), then as a public product with prepaid billing.
2. The **web gate** (§9) passes.
3. Only then are the **iOS and Android apps** (the same web UI in a native shell, D6) released through
   the app stores. They add the capabilities a browser cannot provide.

Build and status information that does not belong on the product site goes on **GitHub Pages** (§10).

## 2. Architecture

```
            ┌─────────────────────────── notjustme.us (Cloudflare account A) ───────────────────────────┐
 browser /  │  Vault Worker: API, procedures, requests, audit chain, POLICY SHARE (one share at most)    │
 native ───►│  Durable Objects: SecretDO (requests, audit chain) · CustodianDO      R2: documents        │
 shell      └───────────────▲───────────────────────────────▲────────────────────────────▲────────────┘
                            │ device-signed statements      │ share release requests     │ verify creds
          ┌─────────────────┴──────┐        ┌───────────────┴──────────────┐     ┌───────┴───────────┐
          │ Approver devices       │        │ Time witness (account B, P5) │     │ devicebasedauth   │
          │ hold leaf keys; release│        │ TIME SHARE: windows, waits,  │     │ .org: identity,   │
          │ their leaf share only  │        │ validity; verifies approvals │     │ device creds,     │
          │ after their own gates  │        │ and change approvals itself  │     │ attestation,      │
          └────────────────────────┘        └──────────────────────────────┘     │ revocation        │
          ┌────────────────────────┐                                             └───────────────────┘
          │ Place anchor (optional)│  a device kept at the place, in "anchor mode";
          │ PLACE SHARE after a    │  releases its share only after a proximity proof (D9)
          │ proximity proof        │
          └────────────────────────┘
```

| Component | Holds | Never holds |
|-----------|-------|-------------|
| Vault Worker (notjustme.us) | Ciphertexts, *wrapped* leaf shares (it cannot unwrap them), procedures and their versions, requests, the audit chain, and its own policy share | Any plaintext secret, any data key, more than one share |
| Approver device | Its private leaf keys (non-extractable where possible), and the DBA device key | Other people's shares |
| Time witness | Its time share for each secret, and its signing and encryption keys | Ciphertexts, other shares |
| Place anchor | Its place share for each secret that uses it | Anything else |
| DBA | People's accounts and device credentials | Any share (D2) |

**Division of work (D1, D3).** DBA answers "is this the person, on the device they named, with the
factors they chose?" The vault answers "which people, when, where, which secret, and what happens with
it", and checks every approval itself.

## 3. Cryptographic design

Each item below gets a normative section in `spec/`, test vectors in `spec/vectors/`, and an
implementation in `packages/core` (pure JavaScript; the only dependencies are audited `@noble/*`
libraries). The evaluator, compiler and classifier each have **one implementation**, used by the
Worker, the witness, the browser and the native shells.

### 3.1 From a procedure to shares

- A **procedure** is a tree with `all` (AND), `any k of n` (threshold) and `any` (OR) nodes. Its leaves
  are *cryptographic requirements* and *policy requirements*.
- **Cryptographic leaves** each hold one share:
  - `person(custodian)`: that custodian's approval;
  - `time-witness(id)`;
  - `place-anchor(id)` (witnessed place);
  - `vault-policy`: always present, exactly once.
- **Policy leaves** are enforced by whoever holds the relevant share, which refuses to release it:
  - the **time witness** enforces time windows in an IANA zone (R4.1), calendar exceptions (R4.4),
    validity periods, minimum waits (it timestamps a request when it opens) and the time-window parts
    of veto windows;
  - the **vault** enforces vetoes, rate limits, the recorded purpose (R2.6), weak place evidence
    (D9), delivery of notices, liveness or dead-man rules, and a check of every approval statement.
- The tree compiles to a **linear secret-sharing scheme** (Benaloh–Leichter): additive splitting for
  AND, Shamir for k-of-n, and a copied value for OR. The compiler is property-tested: every set of
  leaves that satisfies the tree reconstructs the secret, and every set that does not satisfy it
  learns nothing.
- **An approver's own gates** (R3.8) become sub-trees under their `person` leaf. Factors that hold
  keys are enforced *cryptographically*. For example, "my phone AND my security key" splits the leaf
  share additively, and each part is wrapped to a different authenticator. Factors without keys (TOTP,
  a webhook) are enforced by requiring an online DBA decision alongside the device-signed statement.
  Per P3, removing either kind is a weakening.
- Each leaf share is **wrapped** with HPKE to its holder's public key, and the vault stores the
  wrapped copy. Devices therefore need to keep only private keys, never shares.

### 3.2 Using a secret

1. The requester opens a **request**: the secret, the procedure version, a purpose, and a fresh
   ephemeral public key `E`. Its digest binds everything that follows (R2.9).
2. Each holder runs its own checks. An approver sees who is asking, what for, from where, and who has
   already approved (R3.5); the prompt shows a matching number and is never a bare "Approve?" (R3.10).
   If the checks pass, the holder unwraps its leaf share, **re-wraps it to `E`** with the request digest
   as associated data, and signs a statement with its DBA device key (DPoP style). Denials are signed
   statements too (R3.6).
3. The vault and the time witness each verify the approval statements **themselves** (D3) before
   releasing their own shares.
4. **Reveal** (short values): the requester's browser reconstructs the data key in memory, decrypts,
   shows the value, then wipes it. It then **re-keys immediately**: it makes a new data key, re-splits
   it under the same procedure, and discards the old wrapped shares, so leaf shares released for this
   request are worthless afterwards. Revealed values are marked for rotation (T7, R1.6).
5. **Use in place** (D4): the secret is a private key `x` that is shared directly and never assembled.
   - *Decryption*: each holder returns `R·xᵢ` instead of its share, and the requester combines the
     parts with the scheme's coefficients. This works for any linear scheme.
   - *Signing*: FROST with per-session share scaling gives standard Ed25519 signatures over any
     access structure (spike S3, GO: [`done/spike-s3-threshold-signing.md`](../done/spike-s3-threshold-signing.md)).
     secp256k1 Schnorr is likely to work the same way. Threshold ECDSA is out of scope for now.
   - Keys can be *generated distributedly*, so the key never existed anywhere, or *imported*. An
     imported key is labelled "existed on the creator's device once".
6. **Documents**: encrypted in chunks with AES-256-GCM, stored in R2, and released whole after a
   reveal-style request. The data key is a short value as above.
7. **Rehearsal** (R2.12): the same flow with a "drill" flag. Holders check and sign, but no share is
   released.

### 3.3 Changing procedures without moving the secret

- **Policy-only changes** (window times, waits, rate limits, weak place, notices) change only the
  configuration of the vault and the witness. No re-split is needed, which satisfies R2.1. The witness
  accepts a new configuration only if it verifies the change's approvals itself.
- **Structural changes** (adding or removing an approver or a witness, or changing a threshold) are
  carried out by **re-sharing**. A set that qualifies under the *current* procedure deals sub-shares
  of its leaf shares to the new structure, so the key is never reassembled (proactive re-sharing in the
  style of Desmedt and Jajodia, which works for linear schemes). Spike S2 confirmed this (GO,
  [`done/spike-s2-resharing.md`](../done/spike-s2-resharing.md)): every contribution is verifiable
  with nested Feldman commitments, so no ceremony device is needed. Re-sharing does not revoke old
  shares that someone deliberately saved, so data keys are re-keyed at the next reveal.
- Every change is **classified** as strengthening, weakening or neutral by one published, exhaustively
  tested classifier (R7.6). Strengthening takes effect at once, within P4's limits. Weakening follows
  D10: approval under the current version, an announcement, a 7-day veto window, then activation.
  Removing an approver follows D10's 30-day path without that approver. Versions are immutable. A
  request is evaluated against the version current when it was opened. Concurrent edits are rejected
  as stale (R7.4, R7.8).
- **Satisfiability check** (P4, R7.9): the vault refuses any change that leaves no path that can be
  satisfied, given living devices and reachable witnesses.

### 3.4 Device bindings, transfer and final loss

- A `person` leaf is bound to one or more of that person's authenticators. Each binding is created as
  **transferable** or **non-transferable** (R6.4), and every custodian can see which.
- **Transferable**: a qualified set re-shares the leaf to the person's new device after identity proof
  without the old device, an announcement and a delay (R6.5). This is a weakening-class event.
- **Non-transferable**: there is no re-share path for that leaf. If the leaf is the only path, D8
  applies: an explicit warning and unanimous, recorded consent. Otherwise a break-glass procedure must
  exist.
- **Binding strength is shown honestly.** On the web, a synced passkey (WebAuthn backup-eligible flag
  set) is labelled *transferable via your platform account*. Only device-bound authenticators can back
  a non-transferable binding: security keys on the web, and the Secure Enclave or StrongBox in the
  native apps.
- **Disabling a lost device** is instant, because it only strengthens (R6.7).

### 3.5 Integrity and visibility

- **Audit chain**: every request, statement, change and delivery result is appended to a per-secret
  hash chain. Custodians' clients keep the chain head and check new entries. Witnesses countersign the
  heads, so the operator cannot rewrite history unnoticed (R8.4).
- **Notices** (R10.2): channels are chosen by each person (email, Web Push, SMS through DBA's provider
  links, and native push later). A failed delivery is recorded and shown, and never counts as consent
  or as silence.
- **Dependency warnings** (R8.3): the app flags shared dependencies, such as two approvals from the same
  authenticator, the same recovery email, the same synced-passkey account, or co-presence at the same
  place (T11).
- **Path health** (R9.8): scheduled drills ping every holder and show any dead path before it is needed.

## 4. Who can defeat what

The design target is R8.2: **no single compromise is enough to use a secret.**

| Compromised party | Gains | Still missing |
|-------------------|-------|---------------|
| Vault operator or Worker | Policy share, wrapped shares, metadata | Every person's leaf and the time share |
| Time witness | Time share | Policy share and the person leaves |
| DBA | Ability to issue fake device credentials | Shares, which are wrapped to leaf keys that DBA never had. Forged statements without shares release nothing. Custodians are notified of new devices. |
| One approver's device | That leaf | The other leaves and both witness shares |
| Requester's device | Its own leaf, if any | Everyone else's |
| Notification channel | Ability to suppress or fake notices | Notices never count as consent (R10.2) |

Honest limits, to state in user docs: co-presence weakens independence (T11). A revealed value escapes
all procedures (T7). Metadata, such as who the custodians are, is visible to the vault operator (R1.9
is met only toward other users). Time and place need witnesses that must stay alive (T6). Availability
falls as requirements are added (T5).

## 5. Dependencies on DBA

Because the vault evaluates procedures itself (D3), it needs much less from DBA than §5 of the
requirements assumed:

| Need | DBA today | Action |
|------|-----------|--------|
| Audience `notjustme.us` (namespace `notjustme`; staging `staging.notjustme.us`, namespace `notjustme-staging`) with actions `notjustme:request`, `notjustme:approve`, `notjustme:manage`, and a catalog floor (`fail_open: false`; gates required to approve or manage) | Supported | Register in phase 0 (`config/dba-audience.json`, `scripts/register-audience.mjs`) |
| Device credentials, DPoP, attestation and revocation for browsers and phones | Built | Use `@devicebasedauth/verify` and the browser SDK |
| A device-signed statement over an arbitrary request digest (G6) | Built 2026-12-15: device statements (`dba-statement+jwt`), SDK v1.8.0 `signStatement`, `verifyStatement` | Used for every statement (spec/statements.md §2). |
| Online decision for approver gates without keys (TOTP, webhook) | Built | Use the metered check |
| G1 circles, G2 approver-gated answers, G3 and G4 thresholds and conditions, G5 waits, G7 device-bound gates, G8 co-presence | Planned or new | **Not blocking.** The vault does these itself. Re-evaluate after DBA B19 lands, if moving logic into DBA would reduce code without reducing independence. |
| Detect an approver re-issuing a credential with fewer gates | Credentials are readable | The vault diffs credentials and treats a reduction as a weakening (R7.3) |

In local development and CI, a real DBA runs from a checkout of `curtcox/device-based-auth`
(`npm run dev:local`), as DBA's joined-stack tests do.

## 6. What the web can do, and what needs the native apps

"All potential web app functionality" (D7) means every row whose **Web** column is not "—" is live on
notjustme.us before any store release. Progressive features are shipped wherever a browser supports
them.

| Capability | Web (notjustme.us) | Native shell adds |
|------------|-------------------|-------------------|
| Leaf keys | WebAuthn PRF (passkeys and security keys) only: an authenticator without PRF cannot hold a leaf on the web (spike S1) | Secure Enclave and StrongBox keys |
| Non-transferable binding | Security keys only (not backup-eligible) | Platform keys that cannot be synced |
| Attestation | WebAuthn attestation where offered | App Attest, Play Integrity, Android key attestation |
| Notices | Email, SMS, Web Push (desktop, Android, iOS 16.4+ as an installed PWA) | APNs and FCM, time-sensitive alerts |
| Place, weak | Geolocation, network address | Same, plus OS location services |
| Place, witnessed | Anchor mode in a browser, with a rotating QR code scanned by the approver's camera. Web Bluetooth and Web NFC where available (Chrome on Android and desktop). | BLE and NFC proximity on iOS and Android, with tighter round-trip bounds |
| Biometrics | WebAuthn user verification | LocalAuthentication / BiometricPrompt |
| Background liveness check-ins (dead-man rules) | Email or push links | Background tasks |
| Offline approval queue | Service worker | Native storage |

**Risk that shapes the web design:** Safari evicts script-written storage for sites that are not
installed after 7 days without use. Leaf keys must therefore be authenticator-backed (WebAuthn PRF),
not stored in IndexedDB alone. The app warns whenever a path relies on storage that can be evicted.

## 7. Environments and deployment

| Environment | Where | Deployed by | DBA |
|-------------|-------|-------------|-----|
| Local | `wrangler dev`; witness on another port | Developer | Local checkout |
| CI | GitHub Actions | Every push and PR | Local checkout |
| Staging | `staging.notjustme.us`; staging witness on `workers.dev` in account B | Automatically on push to `main`, once `NJM_STAGING_DEPLOY_ENABLED` is set | DBA production, test accounts, audience `staging.notjustme.us` |
| Production | `notjustme.us`; production witness in account B | `deploy-prod` workflow, needing a GitHub environment approval by the owner, from a `main` commit that is already green on staging | DBA production |

- Unlike DBA, production does **not** deploy on every push to `main`, because a bad deploy here can
  strand secrets. Releases are tagged `vYYYY.MM.DD.N`, and the release notes list every change class
  that touched a procedure.
- The witness deploys from the same repository but with separate credentials (GitHub environment
  `witness-prod`) into Cloudflare account B. Its public keys are published at
  `https://notjustme.us/.well-known/notjustme-witnesses.json` and pinned in clients.
- Universal links and App Links (`apple-app-site-association`, `assetlinks.json`) are served by the
  production site in phase 7, ready for the apps.
- Live checks run on a schedule against production and staging, and their results go to the status
  site (§10).

## 8. Phases

Phase tasks are grouped by heading across TASKS.md and TASKS-done.md. A phase is done when its exit criteria pass in CI and, where noted, on
staging or production.

### Phase 0: foundations (F)

- Repository conventions copied from DBA: `AGENTS.md`, ESLint, Vitest, Playwright, the file-size
  check, a pre-push hook and a status file.
- CI (`ci.yml`): lint, unit tests, vectors, e2e, and the file-size check.
- **GitHub Pages status site, first version** (§10): plan and task progress, decisions, and CI
  results.
- Cloudflare: account A (vault) and account B (witness). `notjustme.us` serves a holding page ("coming
  soon, built in the open", linking to the repository and the status site). `staging.notjustme.us` is
  reserved.
- Register the DBA audience. File the DBA backlog item for G6.
- **Exit:** a push runs CI; the status site is live; the holding page is served; the DBA audience exists.

### Phase 1: spec, threat model, crypto core, spikes (S)

- `spec/`: procedure language and plain-language rendering (R2.7), the compiler, the statement format,
  the request lifecycle, the audit chain, the change classifier table, and the witness protocol.
- `docs/threat-model.md` expanding §4.
- `packages/core`: the compiler, HPKE wrapping, the evaluator (shared with the witness), the
  classifier and the audit chain. Property tests, vectors.
- Spikes, each ending in a written go/no-go in `done/`:
  - **S1** WebAuthn PRF and the backup flags across Chrome, Safari and Firefox, on desktop and mobile,
    with security keys;
  - **S2** re-sharing without reconstruction;
  - **S3** threshold signing over general access structures;
  - **S4** a Capacitor shell plus a Secure Enclave or StrongBox plugin wrapping a leaf key (no store
    release, P9);
  - **S5** proximity proof for anchor mode by QR code and Web Bluetooth.
- **Exit:** vectors pass; the spikes are decided; the threat model is reviewed by the owner.

### Phase 2: vault MVP, reveal short values (V)

- The Worker with `API_ROUTES` access declarations (as in DBA): `SecretDO`, `CustodianDO` and the
  policy share. A secret's requests and audit chain live in its `SecretDO` rather than in separate
  objects, so each change (a statement, a release, the audit entry for it) is one atomic step.
- Web app with no framework, as in the siblings: sign in with DBA, enroll an authenticator, create a
  secret, invite custodians (with their consent and no cold alerts), build a procedure from `all`,
  `any k of n`, `any` and `person` leaves with the plain-language preview, request, approve with number
  matching, reveal, and re-key afterwards.
- The approval page is designed for non-technical approvers: one screen, an approval in under a minute
  on a phone, large type, and context first (R10.6).
- Notices by email and Web Push. Delivery failures are shown.
- **Exit:** a Playwright test with three browser contexts (requester plus two approvers) against a
  local DBA passes; the same flow passes on staging.

### Phase 3: witnesses, time and place (W)

- Time witness Worker in account B: windows in an IANA zone across daylight-saving changes (R4.1),
  calendar exceptions, validity periods, minimum waits, veto windows, rate limits, and its own checks of
  statements. P2 decides the default window scope.
- Place: weak evidence (geolocation, network address) with the strength shown. **Anchor mode**
  (`/anchor`) for an old phone or tablet kept at the place, with QR-code proximity and Web Bluetooth
  where available.
- Liveness (dead-man) rules with check-in links.
- **Exit:** a procedure like the owner's example (three approvers, 9:00–17:00 Chicago, the parents'
  house by anchor) runs end-to-end on staging, including a refusal that names the failed requirement
  (R2.8).

### Phase 4: lifecycle and changes (L)

- Versioned procedures, pending changes with veto, the classifier wired to every edit, the 7-day and
  30-day paths (D10), the satisfiability check, and re-sharing (or the disclosed fallback from S2).
- Transferable and non-transferable bindings, transfer after a delay, consent to final loss (D8), and
  instant disabling of a device.
- Rotation, destruction with proof visible to custodians (R1.7), succession and inheritance rules set
  in advance (R9.5, R9.6), drills and path health, and dependency warnings.
- Visibility separate from approval, with stopping effective at once (R10.3). Retention (P8).
- **Exit:** every weakening path has a test showing it is delayed, announced and can be vetoed;
  removing an approver cannot be vetoed by that approver alone; a dead path is detected by a drill.

### Phase 5: use in place and documents (U)

- Threshold decryption, threshold signing (the scope S3 allowed), distributed or imported key
  generation, and documents in R2.
- **Exit:** a document and a signing key are each used under a three-party procedure on staging, and
  no single component ever logs or holds the whole key (checked by instrumented tests).

### Phase 6: family launch on notjustme.us (FL)

- First production deploy through `deploy-prod`. Invite-only accounts on an account funded by the owner
  (P7).
- Runbooks (deploy, rollback, witness outage, key rotation, incident), an internal security review log,
  and production live checks.
- **A real family drill:** the owner's family sets up the example procedure and completes a rehearsal
  and a real reveal. While the external review (phase 7) is pending, the drill uses *low-value*
  secrets.
- **Exit:** two weeks of green live checks; the drill is recorded; no open high-severity review items.

### Phase 7: public web launch (PL)

- Prepaid balance in integer micro-dollars, kept in tally since 2026-12-15, with price-floor tests (DBA conventions), quotes, and
  a refusal for lack of balance that never lets a request through (R10.7, P7).
- Terms, privacy policy, pricing and user docs on notjustme.us, including the published change
  classification (R7.6) and honest limits (§4).
- Duress answers and role hand-off (P6). A second, independent implementation of the evaluator and
  audit-chain checker that passes the same vectors (R8.7).
- **External security review** of the crypto and the Worker, with findings fixed.
- Universal links and App Links files. A review/demo account for app-store reviewers.
- Open signup.
- **Exit:** the web gate (§9) passes.

### Phase 8: iOS and Android apps (M)

- Capacitor shells loading the same frontend (bundled, with the web origin pinned). Native plugins:
  hardware leaf keys, attestation, APNs and FCM, biometrics, BLE and NFC proximity to anchors,
  background check-ins.
- Every native-only row of §6 is added to the web/native parity matrix.
- Store preparation:
  - Apple Developer Program and Google Play Console accounts (if published as an organization, Apple
    requires a D-U-N-S number);
  - privacy labels and Data safety forms;
  - in-app account deletion;
  - export-compliance answers;
  - screenshots generated by Playwright;
  - the demo account from phase 7.
- **Payments:** the apps do not sell balance. Balance is managed on the web, following the store
  payment guidelines current at submission time (Apple 3.1.x, Google Play Payments).
- Release path (P9): internal testers, then TestFlight external testing and Play closed testing (new
  personal Play accounts must run a closed test with at least 12 testers for 14 days), then store
  review, then a staged rollout.
- **Exit:** both apps are live in the stores, with family devices moved to hardware-backed,
  non-transferable bindings where custodians chose them.

## 9. Web gate (before any store release)

All of the following must hold, and each is shown on the status site:

1. Every feature in `status/features.json` with a Web value other than "—" is `live` on production.
2. Phases 0–7 are done in the Tasklines records.
3. Production live checks have been green for 14 consecutive days.
4. The external review has no open high or critical findings.
5. The family drill and at least one public-user drill are recorded.
6. The owner has signed off in `status/decisions.md`.

## 10. GitHub Pages status site

Published from this repository to `https://curtcox.github.io/not-just-me/` (optionally CNAMEd as
`status.notjustme.us`) by `.github/workflows/pages.yml` (`actions/upload-pages-artifact` plus
`actions/deploy-pages`). It runs on every push to `main`, after each deploy, and hourly for live
checks. It is generated by `scripts/build-status-site.mjs` from files in the repository and CI
artifacts. It has no framework and no client-side calls to production.

| Page | Content | Source |
|------|---------|--------|
| Overview | Current phase, web gate checklist, last deploy per environment, live-check badge | TASKS.md, TASKS-done.md, deploy records, live-check results |
| Plan and decisions | Rendered `todo/`, `status/decisions.md`, requirements traceability (each `R…` to its tests) | Markdown and a test-tag scan |
| Builds | Latest CI runs per branch, unit and e2e totals, coverage, lint, file sizes | Vitest JSON, coverage summary, Playwright report |
| Conformance | Vector pass matrix: core JS, browser, witness, second implementation | Vector runner output |
| Deploys | Commit and tag live on staging and production, witness key fingerprints, release notes | Deploy workflow records |
| Live checks | Hourly history: health, TLS, witness reachability, a synthetic drill on staging | `live-check.yml` |
| UI gallery | Screenshots of every screen and state, especially approval screens on a small phone | Playwright screenshots |
| Parity | Web, iOS and Android status per feature | `status/features.json` |
| Mobile | Build numbers, TestFlight and Play track status, store review status | Mobile workflow records |
| Security | Threat-model status, review log, open findings (titles and severities only) | `docs/security/` |
| Spec drafts | Rendered `spec/` at `main` (the production site serves released versions) | `spec/` |

**Never on Pages:** user data, secrets of any kind, procedure contents, place definitions, production
logs, or anything that helps target a specific user. The production site, not Pages, is authoritative
for user docs, pricing, terms and released spec versions.

## 11. Testing strategy

- Unit and property tests beside the code (Vitest). The compiler, classifier and evaluator are
  property-tested and checked against vectors.
- Multi-party end-to-end tests in Playwright, with one browser context per person, a local DBA, a local
  witness, and controlled clocks (including daylight-saving boundaries in America/Chicago).
- Every weakening path, every replay or expiry case, and every "single compromise" row in §4 has a named
  test (requirements traceability on the status site).
- Native plugins: unit tests in CI on macOS and JVM runners, plus device runs before each store
  release.
- Live checks against staging and production; a synthetic drill on staging only.

## 12. Planned repository layout

```
spec/             Protocol, plain-language rendering, change classes, witness protocol, vectors/
packages/core/    Compiler, HPKE wrap, evaluator, classifier, audit chain (shared everywhere)
packages/client/  Browser client: authenticator keys (PRF), approval, reconstruction, re-key
src/              Vault Worker: index.js (API_ROUTES), durable-objects/, services/, api/
witness/          Time witness Worker (own wrangler config, Cloudflare account B)
frontend/         Static site with no framework: app, approve, anchor, docs, pricing
mobile/           Capacitor project: ios/, android/, plugins/
scripts/          build-status-site.mjs, vectors, file sizes, deploy helpers
status/           decisions.md, backlog.md, features.json
docs/             requirements.md, threat-model.md, security/, ops/
todo/ done/       Plans in progress and finished plans
.github/workflows ci.yml, deploy-staging.yml, deploy-prod.yml, deploy-witness.yml, pages.yml,
                  live-check.yml, mobile.yml
```

## 13. Risks

| Risk | Mitigation |
|------|-----------|
| Re-sharing or threshold signing is harder than planned (S2, S3) | Spikes decide early. The fallbacks are disclosed to users, never hidden. |
| Browser storage eviction loses a path | Authenticator-backed keys, `storage.persist()`, eviction warnings, path-health drills |
| Synced passkeys make "device-bound" untrue | Read the backup flags; label bindings honestly; only security keys or native keys back non-transferable bindings |
| Witness downtime makes secrets unusable (T5, T6) | Health checks, multiple witnesses per procedure as an `any` choice, a break-glass path (D8) |
| Elderly approvers struggle (R10.6) | One-screen approval, a usability session with family in phase 6, UI gallery review |
| App store rejection, for payments or crypto | Web-managed balance, demo account, review notes written in phase 7 |
| Operator sees metadata | Minimise what is stored; state the limit in docs |

## 14. Open questions

1. **Witness hosting:** is a second Cloudflare account under the owner's control independent enough, or
   should a different person or organization operate the production time witness from the start?
2. **Store publisher identity:** individual, or an organization (which needs a D-U-N-S number for
   Apple)? This affects phase 8 lead time.
3. **Status site address:** keep `curtcox.github.io/not-just-me`, or CNAME `status.notjustme.us`?
4. **Pricing posture** for the public launch: at cost, like P2PMFA's proposal, or DBA-style margins?
