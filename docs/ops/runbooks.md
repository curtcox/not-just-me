# Runbooks

What the owner does when something has to change or has gone wrong in production (task FL2). First
setup is in [`setup.md`](setup.md). Every step here is one the owner takes: no workflow changes
production on its own (master plan §7).

**The rule behind all of them:** a mistake in production can strand secrets. So never delete a
Durable Object class, a bucket, the vault key or the witness key while any secret may still need
it. A secret that cannot open is worse than an outage.

| § | When |
|---|------|
| [1](#1-deploy) | Shipping a commit to production |
| [2](#2-rollback) | A deploy broke something |
| [3](#3-witness-outage) | The time witness is down or wrong |
| [4](#4-key-rotation) | Replacing the vault key or the witness key |
| [5](#5-incident) | Suspected compromise, a leak, or a bug that weakens a secret |
| [6](#6-live-checks) | Reading and acting on live checks |
| [7](#7-invitations) | Letting someone create secrets |
| [8](#8-opening-signup) | Opening signup to everyone (PL7) |

## 1. Deploy

1. Merge to `main`. CI must be green: tests, lint, file sizes, vectors, browser tests and the smoke
   run.
2. Run **Deploy staging** (Actions → Deploy staging → Run workflow) on `main`. It checks that staging
   serves the commit.
3. On staging, sign in and run the flow the change touches. For anything in `src/vault/`, also open
   an existing secret and run a drill on it: old records must still read.
4. Run **Deploy production** on `main` and approve it. It refuses unless staging serves the same
   commit. It runs the tests again, deploys, then waits until production serves the commit.
5. Watch the status site's live page for the next hour. Production must show `ok`, not just `up`.

**Durable Object migrations.** A change to `[[migrations]]` in `wrangler.toml` cannot be rolled back
by redeploying. Only *add* classes. Never rename or delete one that has ever held a secret. Deploy a
migration on its own, with no other change, so that a rollback of the next deploy does not involve
it. Migration `v2` adds `ReminderDO`, the one registry behind check-in reminders, with the hourly
Cron Trigger in `[triggers]`; a first deploy takes `v1` and `v2` together.

**The witness** deploys the same way, with **Deploy time witness**: staging first, then production
(which needs approval). Deploy it apart from the vault. Both speak `witness-protocol.js`, so a change
to that file must work with the old and new version on the other side, because the two deploy at
different times. Re-sharing a change with a time witness (task L2) needs the witness's `contribute`
route: deploy the witness first. Until then the vault answers such changes with
`witness_unavailable` and changes nothing; changes without a witness are unaffected.

## 2. Rollback

Roll back when production is broken and the cause is not a one-line fix.

1. Find the last good commit: the status site's live history shows which commit each environment
   served, and when it was last `ok`.
2. Cloudflare keeps earlier Worker versions. The fastest rollback, logged in to account A:

   ```bash
   npx wrangler deployments list
   ```

   ```bash
   npx wrangler rollback <version-id> --message "Roll back <commit>: <reason>"
   ```

   For the witness, add `-c witness/wrangler.toml` and log in to account B.
3. Then make `main` match: revert the bad commit, push, and redeploy staging and production as in §1,
   so the next deploy does not bring the fault back.

**Do not roll back across a storage format change.** If the bad deploy wrote records in a new shape,
the old code may not read them. Look at the commit before rolling back: if it changed what
`src/vault/` stores, fix forward instead. Records are never migrated in place, so a fix that reads
both shapes is always possible.

A rollback never needs a secret to be dealt again. If it seems to, stop and treat it as an incident
(§5).

## 3. Witness outage

The time witness holds one share of each secret whose procedure names it. While it is down, those
secrets cannot be used or changed. Everything else keeps working. Nothing is lost: its shares are in
its own Durable Objects in account B.

**What people see:** a request on such a secret stays waiting. The live check lists `witness
configured` or `witness clock` under failures.

1. Check the witness directly: `https://<witness URL>/health` and `/keys`.
2. If Cloudflare is having an outage, wait for it to end. Tell the family if it lasts more than a day.
3. If the witness was deployed with a fault, roll it back (§2, with `-c witness/wrangler.toml`).
4. If its key is wrong or missing (`/keys` answers 503 `not_configured`), the `WITNESS_SECRET` was
   changed or deleted. Put back the old value if you still have it. If you do not, every secret that
   names the witness is stranded on that path. Its other paths still work: open a change on each
   such secret to drop or replace the witness, under the procedure as it stands.
5. If the witness answers but releases are refused, read the failure it names (`not_ready`,
   `outside_time` and so on). A wrong clock is not possible: it uses Cloudflare's. A wrong time zone
   in a procedure is a procedure change, not an outage.

**Never** move the witness into account A, even for a moment, to get secrets open: that gives one
party two shares (D2).

## 4. Key rotation

Rotate a key when it may have been exposed, when someone who could read it leaves, or once a year.
Both keys support a **previous key**, kept only for the rotation, so no secret is stranded.

### The vault key (`VAULT_HPKE_SECRET`)

The vault's one share of every secret version is wrapped to this key.

1. Make the new key. Keep the old one at hand; it is needed for step 2.

   ```bash
   openssl rand -hex 32 > /tmp/new-vault-key
   ```

2. Set the old key as the previous key, then the new key as current, in that order:

   ```bash
   npx wrangler secret put VAULT_HPKE_SECRET_PREVIOUS
   ```

   ```bash
   npx wrangler secret put VAULT_HPKE_SECRET < /tmp/new-vault-key
   ```

   Then delete `/tmp/new-vault-key`. Do staging first, then production (`--env staging` for staging).
3. From now on, new versions are dealt to the new key, and each time the vault uses a share that is
   still under the old key, it wraps it again to the new one (`vault.share_rewrapped` in the
   secret's audit chain).
4. Remove the previous key only when no secret needs it. A secret needs it until it has been used
   (or drilled) once since step 2. Ask custodians to run a drill on every secret. Then:

   ```bash
   npx wrangler secret delete VAULT_HPKE_SECRET_PREVIOUS
   ```

   A share still under the old key then answers 503 `vault_key_missing`, and the previous key can be
   put back.

### The witness key (`WITNESS_SECRET`)

The witness signs receipts and releases with a key derived from it, and its share of each secret
version is wrapped to another key derived from it. Logged in to account B:

1. Set the old key as `WITNESS_SECRET_PREVIOUS`, then a new `WITNESS_SECRET`, as above but with
   `-c witness/wrangler.toml`. Staging first.
2. The witness at once signs with the new key, and the vault fetches it from `/keys` on each use, so
   nothing else changes. Its share of each existing version stays under the old key, which the
   witness still opens.
3. A value secret gets a new version, dealt to the new key, every time it is revealed (re-keying)
   and every time its procedure changes. To move the rest, ask each owner to run a change, or a
   reveal followed by a re-key.
4. Delete `WITNESS_SECRET_PREVIOUS` once every secret naming the witness has a version dealt since
   step 1. The secret's audit chain shows when each version was dealt.

**If a key leaked** rather than just aged, the previous key must not stay longer than it takes to
move the secrets. Treat it as an incident too (§5). One leaked key is one share: no secret opens with
it alone (D2), which is the point of the design, and the reason to move quickly anyway.

## 5. Incident

An incident is anything that might let someone use a secret without its procedure, or show someone
a secret's value, or hide a request from the people who should see it.

1. **Write it down first**, in the security review log ([`../security/review-log.md`](../security/review-log.md)):
   what was seen, when, and by whom. Add to it as you go.
2. **Contain.** Pick what fits:
   - A device or account is lost: the person disables the key in the app (instant on every secret).
   - A server key may have leaked: rotate it (§4).
   - A bug lets something through: deploy a fix, or roll back (§2). If there is no fix yet, stop new
     secrets: set `SIGNUP = "closed"` in `wrangler.toml` and deploy (§1), and tell custodians to
     answer no to every request until it is fixed. Existing secrets keep their procedures, so a
     custodian's "no" still protects them.
3. **Tell the people involved.** For each affected secret, tell every custodian what happened and
   what it means for them. If a value may have been seen, the owner should rotate it (a `rotate`
   request) and change it where it is used, such as at the bank.
4. **Check the audit chains.** The app checks each secret's chain and remembers the latest entry. A
   chain that does not check out, or does not extend what a browser remembered, is shown as a
   warning. Ask custodians whether they saw one.
5. **Close it** in the review log, with the fix and the commit, and add a test that would have caught
   it.

## 6. Live checks

`scripts/live-check.mjs` runs every hour from the status site workflow and after every deploy. For
each environment it records:

- `up`: `/health` answers and names the commit;
- `ok`: `up`, and also the deep checks:
  - `config`: `/api/v1/config` answers with the DBA issuer and audience;
  - `witness configured`: production names a witness;
  - `witness <id>`: each witness's `/keys` answers with its keys;
  - `app page`: the app page is served with its content security policy;
  - `dba domain file`: `/.well-known/devicebasedauth.json` names the DBA account.

The status site's live page shows the history, each environment's green streak in days, and what
failed. The phase 6 exit needs a green production streak of 14 days.

When a check fails:

| Failure | Look at |
|---------|---------|
| Not `up` | Cloudflare's status, then `npx wrangler tail` for errors; roll back if a deploy just ran |
| `config` | The `DBA_ISSUER` and `DBA_AUDIENCE` vars in `wrangler.toml` |
| `witness …` | §3 |
| `app page` | `frontend/_headers`, and whether the build ran (`frontend/lib/`) |
| `dba domain file` | The `DBA_ACCOUNT` GitHub variable; redeploy after setting it |

## 7. Invitations

The family launch is invite-only (D5, P7). With `SIGNUP` set to `invite` (production and staging),
an account may create secrets if it is listed in the GitHub variable `FOUNDERS`, or has joined a
secret someone invited it to. Anyone may still sign in and accept an invitation.

- **To let a new family member create secrets**, invite them to a secret: once they accept, they can.
- **To add a founder** (someone who will start their own secrets with no invitation), add their DBA
  account id to `FOUNDERS` (comma-separated) and redeploy staging and production.
- Every account is paid for by the owner during the family launch (P7). Billing stays off until
  §8.

## 8. Opening signup

Open signup (PL7) lets anyone create secrets, paid from their own prepaid balance. `SIGNUP = "open"`
takes effect only while `BILLING = "on"`: without billing it stays invite-only, so a mistake cannot
let strangers spend the owner's money (`src/vault/signup.test.js`).

Open it only when all of these hold:

- [ ] The external review is done and has no open high or critical finding (PL5,
      [`../security/external-review.md`](../security/external-review.md)).
- [ ] tally is set up and a real charge worked on staging (setup §4), and the updated P10 prices
      are approved.
- [ ] Provider alerts are configured, and staging evidence shows that pausing new paid activity
      leaves existing recovery flows available (`^loss-budget`, `^loss-controls-stage`).
- [ ] The terms and privacy pages have had legal review, and their "Draft" notes are removed.
- [ ] Founders and family who should never pay are in `FOUNDERS` or `SPONSORED`.

Then:

1. In `wrangler.toml`, set `BILLING = "on"` and `SIGNUP = "open"` under `[env.staging.vars]`, deploy
   staging, and check with a new account that the app asks for a balance before creating a secret,
   and creates one after they give Not Just Me an allowance in tally.
2. Make the same change under `[vars]`, update the test in `src/vault/signup.test.js` that checks
   these settings, and deploy production (§1).
3. Change the status line on the home page (`frontend/index.html`) to say signup is open.

To close it again, set `SIGNUP = "invite"` and deploy; secrets already created keep working. For an
incident, use `closed` (§5).

## 9. Checking costs against invoices

Prices come from `pricing/costs.yaml`, so a cost it has wrong is a price that is wrong (PRINCIPLES.md
§4.1.7). Do this once a quarter while billing is on, and after any month whose invoice surprises you.
Wait ten days after a month ends: each person's usage is reported when it settles, about weekly.

1. Once, give production a token of at least 32 characters to read the totals with, and keep it in the
   password manager. The route does not exist until this is set:

   ```bash
   npx wrangler secret put OPERATOR_TOKEN
   ```

2. Save the month's totals. They hold counts and revenue by price, and no account or secret:

   ```bash
   curl -H "X-Operator-Token: $OPERATOR_TOKEN" "https://notjustme.us/api/v1/operator/usage?month=2027-01" > usage.json
   ```

3. Download that month's Cloudflare invoice for each account (the vault's and the witness's) as CSV,
   with a description column and an amount column. Do not commit them.
4. Compare:

   ```bash
   npm run pricing:reconcile -- --usage usage.json --invoice vault.csv --invoice witness.csv
   ```

5. Where a component cost more than modelled, raise it in `pricing/costs.yaml`, correct
   `pricing/fixed-costs.yaml`, run `npm run pricing`, and commit. A price rise is announced 30 days ahead
   (the terms page). Usage that nobody paid for (founders, sponsored accounts) is on the invoice but not
   in the totals, so allow for it.
