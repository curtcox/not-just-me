# Working in this repository

Guide for coding agents and new contributors. `CLAUDE.md` points here, so keep this file current
instead of copying it.

Not Just Me ("the vault") keeps a secret behind a procedure that several independent people and
witnesses must all satisfy. The secret is split so that no single person, device, server or company
holds all of it. It is served at **notjustme.us** and is built on
[devicebasedauth.org](https://github.com/curtcox/device-based-auth) (DBA), which authenticates people
and their devices.

**Stage:** planning. Nothing is built yet.

## Start here

| Question | Answer lives in |
|----------|-----------------|
| What is done and what is next? | [`STATUS.md`](STATUS.md) (the only source of truth for status) |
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

## Conventions

Follow DBA's conventions unless a decision here says otherwise: ES modules, JSDoc on exports, tests
beside the code (`name.test.js`, Vitest), `API_ROUTES` access declarations, integer micro-dollars,
price-floor tests, a frontend with no framework or bundler, per-type file-size limits, and STATUS row
IDs referenced in commits. One difference: production does not deploy on every push to `main`
(master plan §7).
