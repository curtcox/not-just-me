# External security review (task PL5)

The public launch waits for an independent review of the design and code. The owner chooses and
engages the reviewer. This page is what to give them, what to ask, and how to record the result.
The web gate (master plan §9, item 4) checks that PL5 is done, which means the review has no open
high or critical finding.

## Scope

In scope, in order of importance:

1. **The core rules** in `packages/core`: the procedure compiler (LSSS), the evaluator, the change
   classifier, sharing and re-sharing without reconstruction, verifiable dealing, HPKE wrapping and
   leaf keys, threshold decryption and FROST signing, and the audit chain. Specs: `spec/procedure.md`,
   `spec/sharing.md`, `spec/keys.md`, `spec/inplace.md`, `spec/changes.md`.
2. **The vault's checks** in `src/vault/` and `src/auth.js`: that every approval is verified from
   device-signed statements (D3), that no route reveals a piece to the wrong person, that weakening
   waits and can be vetoed (D10), and the request lifecycle (`spec/requests.md`, `spec/statements.md`).
   The only dispatch table is `ROUTES` in `src/router.js`, with each route's access declared.
3. **The browser app** in `frontend/js/`: where keys are derived and pieces are combined, what is
   kept in browser storage (review log N12), and the Content Security Policy in `frontend/_headers`.
4. **The time witness** in `witness/` and the anchor protocol (`spec/witness.md`, `spec/anchors.md`).
5. **Billing and duress**: that a lack of balance never lets a request through or loses a secret
   (P7, `src/vault/billing.js`), that charges fail closed and refunds land once (`src/vault/tally.js`), and that a
   duress approval cannot be told apart by the requester (`src/vault/duress.js`, review log N14,
   N15).

Out of scope: devicebasedauth.org itself (its verifier is vendored, unchanged, in
`vendor/dba-verify/`), tally (its client is vendored, unchanged, in `vendor/tally-client/`),
and Cloudflare's platform.

## The packet

- [`../threat-model.md`](../threat-model.md): parties, attackers, single compromises, and what is
  out of scope.
- [`review-log.md`](review-log.md): the owner's own review, N1 onward. Start with the open items:
  **N1** (a vault keeping sealed FROST nonces could ask for a second signature; medium) and **N10**
  (approvers rely on the vault to match a document to its ciphertext; low).
- [`../../status/decisions.md`](../../status/decisions.md): decisions D1 onward, and proposals.
- `spec/vectors/` and the independent Python implementation in `impl/python/`, which both pass.
- How to run it all: `npm install`, `npm test`, `npm run test:e2e`, `npm run smoke:local`, and
  `npm run test:python` (AGENTS.md, "Commands").
- A staging account, if the reviewer wants to test the deployed service: set `SPONSORED` for their
  DBA account id, so they are never charged.

## Questions to ask

1. Can any single party (the vault, the witness, DBA, one device, or the requester) use or see a
   secret alone? Can any two that the threat model treats as independent do so without a procedure
   saying they may?
2. Can a procedure change take effect sooner, or with fewer approvals, than spec/changes.md says?
   Can the classifier be made to call a weakening change strengthening?
3. Can the vault, acting maliciously, get a decryption or signature that the procedure did not
   allow (N1 especially)?
4. Can a rewritten audit history go unnoticed by a custodian who checks it?
5. Can a requester tell a duress approval from an ordinary one?
6. Do the honest limits published at https://notjustme.us/limits match what the code does?

## Recording the result

Add each finding to `review-log.md` with the next `N` number, marked "(external)", with its
severity in this log's terms. Tick PL5 in TASKS.md once every high and critical finding is
fixed, each with a commit and a test, and link the reviewer's report (or a summary, if the report is
private) from here.

## Reviews

None yet.
