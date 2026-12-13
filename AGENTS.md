# Working in this repository

Guide for coding agents and new contributors. `CLAUDE.md` points here, so keep this file current
instead of copying it.

Not Just Me ("the vault") keeps a secret behind a procedure that several independent people and
witnesses must all satisfy. The secret is split so that no single person, device, server or company
holds all of it. It is served at **notjustme.us** and is built on
[devicebasedauth.org](https://github.com/curtcox/device-based-auth) (DBA), which authenticates people
and their devices.

**Stage:** phases 0–7 are built in code: revealing values, the time witness and places, changes and
their lifecycle, keys used in place with documents ([`spec/inplace.md`](spec/inplace.md)), the family
launch's runbooks ([`docs/ops/runbooks.md`](docs/ops/runbooks.md)), and the public launch's prepaid
balance, public pages, duress PINs, hand-off, second implementation (`impl/python/`) and web gate.
Deploying, the drills, Stripe, legal and external security review, and the web gate's sign-off wait
on owner steps ([`docs/ops/setup.md`](docs/ops/setup.md)). Phase 8 (native apps) waits on the web gate.

## Start here

| Question | Answer lives in |
|----------|-----------------|
| What is done and what is next? | [`TASKS.md`](TASKS.md) (the only source of truth for status; see Work tracking) |
| What was decided, and what is still proposed? | [`status/decisions.md`](status/decisions.md) |
| What must the app do? | [`docs/requirements.md`](docs/requirements.md) (`R…`, `T…`, `G…`, `Q…` IDs) |
| How will it be built and shipped? | [`todo/master_plan.md`](todo/master_plan.md) |
| What does the web do, and what do the native apps add? | [`status/features.json`](status/features.json) |

## Rules that will not change

- **Web first.** Every capability a browser can provide ships to notjustme.us, and the web gate
  (master plan §9) passes, before any app-store release (D7).
- **No party holds more than one share** of a secret: not the vault, the witness, DBA or any device
  (D2). No plaintext secret or data key reaches the server, its logs or its storage.
- **The vault checks every approval itself** from device-signed statements (D3).
- **One implementation** each of the compiler, evaluator and change classifier (`packages/core`),
  checked against `spec/vectors/`.
- **Weakening is delayed, announced and can be vetoed** (D10). Strengthening is immediate, within P4.
- **GitHub Pages** carries build and status information only, never user data, procedures or place
  definitions (master plan §10).

## Repository map

```
packages/core/       Procedure, sharing, HPKE and leaf keys, audit chain, change classifier, evaluator,
                     threshold decryption and signing
spec/                Protocol drafts and vectors/ (spec/vectors.test.js checks them)
src/                 Worker: index.js (entry; exports handlers and DO classes), router.js (ROUTES, the only
                     dispatch table), auth.js (DBA credentials), vault/ (records, DOs, API handlers)
vendor/dba-verify/   Pinned copy of DBA's verifier (not on npm yet); do not edit
test-utils/          Fake DBA issuer, scripted vault clients (values and keys), for tests and the smoke run
frontend/            Static site with no framework, served as Workers assets: public pages (*.html) and the
                     app (app/, js/); frontend/tests/ holds Playwright tests
mobile/              Capacitor shells (android/, ios/, native key and nearby plugins), bundle.mjs, store screenshots
impl/python/         Independent second implementation of the evaluator and audit checker (npm run test:python)
scripts/             File-size check, git hooks, status site (build-status-site.mjs, status-data.mjs,
                     collect-checks.mjs, live-check.mjs), DBA audience registration
config/              dba-audience.json (production and staging audiences)
status/ todo/ docs/  Decisions, parity matrix, plans, requirements, ops runbooks, security review log, requests to DBA
.github/workflows/   ci.yml, pages.yml (status site), deploy-staging.yml, deploy-prod.yml (manual, approved)
wrangler.toml        Production, plus [env.staging] and [env.local]
```

## Commands

Node 22+. `npm install` (an `.npmrc` sets `legacy-peer-deps`, and `prepare` enables the pre-push hook).

| Command | Use it for |
|---------|-----------|
| `npm test` | Unit and integration tests (Vitest). Run before every commit. |
| `npm run lint` | ESLint; must be clean. |
| `npm run check:file-sizes` | Per-type file size limits and the ratchet (also run by the pre-push hook and CI). |
| `npm run test:e2e` | Playwright against `wrangler dev --env local`. Set `PW_CHROMIUM_PATH` to use a preinstalled Chromium. |
| `npx wrangler dev --env local` | The site locally at http://localhost:8787. |
| `npm run smoke:local` | The whole reveal flow against `wrangler dev` with a fake DBA issuer (also in CI). |
| `node scripts/collect-checks.mjs && node scripts/live-check.mjs && npm run status-site` | Build the status site locally into `_site/`. |
| `node scripts/register-audience.mjs --env production --dry-run` | Show the DBA audience registration (docs/ops/setup.md §3). |
| `npm run vectors:generate` / `npm run vectors:check` | Rewrite / check `spec/vectors/` from `packages/core`. CI fails on drift. |
| `npm run status` | List the tasks that are not done (`tasklines next --limit 0`). |

## Git

This repository uses **SHA-256 object IDs** (`git rev-parse --show-object-format` prints `sha256`).
`actions/checkout` cannot fetch it, so every workflow checks out with plain `git` (`git init
--object-format=sha256`, then fetch `$GITHUB_SHA`). Copy that step into any new workflow.

## Conventions

Follow DBA's conventions unless a decision here says otherwise: ES modules, JSDoc on exports, tests
beside the code (`name.test.js`, Vitest), `API_ROUTES` access declarations, integer micro-dollars,
price-floor tests, a frontend with no framework or bundler, per-type file-size limits, and task
IDs referenced in commits. One difference: production does not deploy on every push to `main`
(master plan §7).

## Work tracking

Work is tracked in [TASKS.md](TASKS.md), a
[Tasklines](https://github.com/curtcox/todo/blob/v0.1.0/docs/formats/tasklines.md) list:
the only record of what is done, in progress and left. Plans in `todo/` hold the design; their tasks link to them. Run the command line as `npx tasklines` (below
as `tl`). Use it instead of editing the list by hand when it can make the change:
its edits are read back and refused if anything else would change.

1. At the start, `tl next --who claude` lists what you can do (a hook prints it).
   `tl show REF` explains a task.
2. Before working on a listed task, claim it: `tl start REF --who claude`. Commit
   the claim on its own.
3. Add a note for the next session only when there is something it needs:
   `tl note REF "…"`, one line.
4. Finish with evidence, in the commit with the work: `tl done REF --note "…"`.
   Or give it back with a reason: `tl release REF --who claude --note "…"`. Name
   the task's `^id` in the commit message.
5. New work found along the way: `tl add "Title" [fields]`, with `after:` or
   `needs:` if it waits on something. Don't start it unless asked.

- Never tick a task assigned to someone else, or tagged `#external`; add a note
  instead. Tasks needing secrets, dashboards, payment or legal decisions are
  `who:curt`: prepare what can be prepared in code, then say what is left.
- Never use `--force` to get past a refusal without saying why in a note.
- Steps within one session stay in the session's own todo list, not here.
- Never put secrets in the list. Name what is needed: `needs:"npm token"`.
- Keep each row of a `## Phase N:` section a top-level task named by its ID: the status site
  (`scripts/status-data.mjs`) reads them for the phase table and the web gate.
- CI runs `tl check --strict`, so the list must stay free of warnings.

## Ecosystem principles

This repository is part of the 256t ecosystem and follows
[PRINCIPLES.md](https://github.com/curtcox/Tools-for-pages-with-state-in-URL-fragments/blob/main/PRINCIPLES.md).
Where these instructions and the principles disagree, the principles win unless a deviation below
says otherwise. Do not add an undeclared deviation: if a task needs one, ask the owner, and record
it here once approved (PRINCIPLES.md §13).

### Deviations

From the first audit against the default branch on 2026-12-09. Each entry is backed by evidence in
this repository; rules not yet checked are listed separately. Remove an entry when it is fixed.

- **§4.2.2** All three SKUs are above 50% on kept revenue: `secret_year` about 86%, `notice` about
  99.7% and `document_mb` about 68%. The floor test (`src/vault/billing.test.js`) requires prices of
  at least twice the modelled cost, which forces at least 50%. Plan: replace the 2× rule with the
  15% floor on kept revenue plus a ceiling warning, and justify or lower the SKUs above it. Task: `^sku-ceiling`.
- **§4.2.3, §4.1.6, §4.2.4** Prices are hand-set constants (`src/vault/billing.js`, decision P10),
  not generated from a cost file, and `k` is not applied. `/api/v1/prices` shows no costs, margins,
  operator or platform. Plan: adopt SubEtha's generator with a costs file, and publish margins and
  labels. Task: `^generated-prices`.
- **§4.2.2a** There is no top-up fee: the full `amount_total` is credited (`src/vault/stripe.js`), so
  Stripe's fee is absorbed, and fixed costs are not published. Plan: add a top-up fee that covers
  card cost plus fixed costs, and publish the fixed costs. Task: `^topup-fee`.
- **§4.1.4** Documents are charged once and kept "for as long as its key exists". Secrets whose
  `paid_until` has passed stay stored unpaid until next used. Plan: charge storage as rent by
  time, paid ahead per period as HashBin's retention is (§4.1.4, §4.2.3a). Task: `^storage-rent`.
- **§4.1.1** Balances live in the service's own CustodianDO, not in tally. Plan: migrate them to
  tally, as the owner scheduled on 2026-12-09, following tally's `docs/ADDING_A_SERVICE.md`. Task: `^tally-balances`.
- **§3.1.1** No documented self-serve export exists, and the statement keeps only the last 200
  entries (`MAX_ENTRIES = 200`). Plan: add an export endpoint and keep or archive the full ledger. Task: `^ledger-export`.
- **§4.1.7** The Stripe webhook handles only `checkout.session.*`, so refunds and disputes are never
  deducted, and nothing is reconciled against invoices. Plan: handle refund and dispute events and
  reconcile regularly. Task: `^refunds-disputes`.
- **§4.3.1, §4.3.3, §4.3.4, §4.3.5** There is no loss budget, no provider caps or alerts, no reserve
  target, no published books and no review log. Plan: add these before `BILLING=on` and open
  sign-up (task PL7). Task: `^loss-budget`.

Not yet audited: §3.3.2 (`stripeClient` is injectable but has no provider interface), §3.3.3,
§4.3.2, §8.3.2, §10.2.
