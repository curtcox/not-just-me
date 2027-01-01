# Owner setup for phase 0

Steps only the owner can do: they need accounts, payment or credentials. Each names the task it
finishes. Nothing here puts a secret in the repository. Cloudflare tokens and the DBA API key go into
GitHub environment secrets or your own shell.

## 1. GitHub Pages status site (F3)

1. Repository **Settings → Pages → Build and deployment → Source: GitHub Actions**.
2. Merge the phase 0 branch into `main`. The **Status site** workflow (`.github/workflows/pages.yml`)
   publishes to https://curtcox.github.io/not-just-me/ on that push, after each deploy, and hourly.
3. Optional (open question 3 in the master plan): to serve the site as `status.notjustme.us`, add the
   custom domain under Settings → Pages and a `CNAME` record in Cloudflare DNS pointing to
   `curtcox.github.io`.

## 2. Cloudflare (F4)

1. **Account A (vault)** is the account that holds the `notjustme.us` zone. Create an API token with
   *Workers Scripts: Edit*, *Workers Routes: Edit* and *Zone: Read* on `notjustme.us`.
2. **Account B (witness)** is a separate Cloudflare account for the time witness (P5). It needs no
   zone. Create an API token with *Workers Scripts: Edit* in account B only; step 10 sets it up.
3. In GitHub, **Settings → Environments** (the four environments of this section, limited to `main`,
   with your review for both production ones, were created on 2026-12-31; only the secrets are left):
   - `staging`, with secret `CLOUDFLARE_API_TOKEN` (account A token);
   - `production`, with the same secret, **required reviewers: you**, and deployment branches limited
     to `main`.
4. In GitHub, **Settings → Secrets and variables → Actions → Variables**, set:
   - `CLOUDFLARE_ACCOUNT_ID`: the account A id;
   - `DBA_ACCOUNT`: your devicebasedauth.org account id. It is public, and is served at
     `/.well-known/devicebasedauth.json` so that DBA can verify the domain;
   - `FOUNDERS`: your DBA account id (and any others, comma-separated) who may create secrets
     without an invitation. The family launch is invite-only (runbooks §7).

   Leave the repository variable `NJM_STAGING_DEPLOY_ENABLED` unset during setup. Pushes to
   `main` skip the staging deploy until this variable is exactly `true`.
   **Steps 5 to 7 in one command** (not email, which waits). It makes only the keys and buckets that
   are missing, for staging and production, and never replaces a key. Without `--run` it changes nothing:

   ```bash
   node scripts/make-worker-keys.mjs vault --run
   ```

5. Give each Worker its **vault key**: the private key that the vault's one share of every secret
   is wrapped to (D2). Make a separate key for each environment, and keep no copy anywhere else. If
   it is lost, every secret needs a new version dealt by its owner.

   ```bash
   openssl rand -hex 32 | npx wrangler secret put VAULT_HPKE_SECRET --env staging
   ```

   ```bash
   openssl rand -hex 32 | npx wrangler secret put VAULT_HPKE_SECRET
   ```

6. Give each Worker a **VAPID key** for Web Push notices (task V3): a private P-256 key as a JWK.
   Without it the app works, but nobody hears about requests.

   ```bash
   node -e "crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign']).then(k=>crypto.subtle.exportKey('jwk',k.privateKey)).then(j=>console.log(JSON.stringify(j)))" | npx wrangler secret put PUSH_VAPID_KEY --env staging
   ```

   Repeat without `--env staging` for production, with a new key.

   **Email notices** (task V3) go through Amazon SES, as DBA's do. Without these settings the app works,
   but nobody can add an address for notices.
   1. In SES (any region; the steps below use `us-east-1`), verify the domain `notjustme.us` with
      Easy DKIM and add the DNS records it shows in Cloudflare, then ask AWS to move the account out of
      the SES sandbox, so mail can go to any address.
   2. Create an IAM user for each environment allowed only `ses:SendEmail`, and an access key for it.
   3. Put five Worker secrets for each environment (shown for staging; repeat without `--env staging`
      for production, with production's key):

      ```bash
      echo ses | npx wrangler secret put EMAIL_PROVIDER --env staging
      ```

      ```bash
      echo us-east-1 | npx wrangler secret put SES_REGION --env staging
      ```

      ```bash
      echo notices@notjustme.us | npx wrangler secret put EMAIL_FROM --env staging
      ```

      ```bash
      npx wrangler secret put SES_ACCESS_KEY_ID --env staging
      ```

      ```bash
      npx wrangler secret put SES_SECRET_ACCESS_KEY --env staging
      ```

   4. Check it: on staging, add your own address under Notices in the app; the code should arrive.

7. Create the **document buckets** (task U4, spec/inplace.md §5) in account A, which hold only
   documents' ciphertext. Add *Workers R2 Storage: Edit* to the account A token, then:

   ```bash
   npx wrangler r2 bucket create notjustme-documents-staging
   ```

   ```bash
   npx wrangler r2 bucket create notjustme-documents
   ```

8. Run **Deploy staging** manually on `main` (Actions → Deploy staging → Run workflow).
   Manual runs on `main` work with the flag unset. The workflow deploys `staging.notjustme.us`
   as a Workers custom domain and verifies that `/health` and `/version` report staging at that
   commit. After the first successful staging run, set the repository Actions variable
   `NJM_STAGING_DEPLOY_ENABLED=true` to enable staging deploys on future pushes to `main`.
9. Run **Deploy production** on `main` and approve it. It refuses unless staging already serves the
   same commit. The holding page is then live at https://notjustme.us.

10. **The time witness** (task W1) runs in account B on `workers.dev`:
   - Enable a `workers.dev` subdomain for account B. In GitHub, create environments
     `witness-staging` and `witness-production` (the latter with
     **required reviewers: you**), each with secret `CLOUDFLARE_WITNESS_API_TOKEN` (the account B
     token). Set the variable `CLOUDFLARE_WITNESS_ACCOUNT_ID` to the account B id.
   - Give each witness its key, a different one for each environment. In one command, with account B's
     token and id in this shell only, so Wrangler stays logged in to account A:

     ```bash
     read -s "CLOUDFLARE_API_TOKEN?Account B token: " && read "CLOUDFLARE_ACCOUNT_ID?Account B id: " && export CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID && node scripts/make-worker-keys.mjs witness --run; unset CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID
     ```

     Or by hand, logged in to account B (`npx wrangler login`):

     ```bash
     openssl rand -hex 32 | npx wrangler secret put WITNESS_SECRET -c witness/wrangler.toml --env staging
     ```

     ```bash
     openssl rand -hex 32 | npx wrangler secret put WITNESS_SECRET -c witness/wrangler.toml
     ```

   - Run **Deploy time witness** for staging, then production. Note each `workers.dev` URL.
   - Tell each vault where its witness is: set the variable `WITNESSES` under the GitHub environments
     `staging` and `production` to `[{"id":"clock","url":"https://<the witness URL>"}]`, then deploy
     the vault again. Check that each vault's `/api/v1/config` lists its witness and that
     the witness's `/health` responds.

## 3. devicebasedauth.org audience (F5)

1. In the DBA dashboard, create an API key with the `audiences:write` scope, and make sure your
   balance covers two audience registrations.
2. Preview both audience requests locally. These commands require no API key and make no request.

   ```bash
   node scripts/register-audience.mjs --env staging --dry-run
   node scripts/register-audience.mjs --env production --dry-run
   ```

   Once each vault serves `/.well-known/devicebasedauth.json` with your account id, supply your
   scoped `DBA_API_KEY` in the shell environment and register that audience. Confirm each
   registration in the DBA dashboard.

   ```bash
   node scripts/register-audience.mjs --env staging
   node scripts/register-audience.mjs --env production
   ```

3. ~~File the G6 request in device-based-auth's backlog.~~ Done 2026-12-15: DBA built it (device
   statements), and the vault uses them.

## 4. tally, for the public launch (PL1)

Not needed for the family launch: billing stays off (`BILLING` is unset), and the owner pays
Cloudflare and DBA directly (P7).

People's money is in tally (`src/vault/tally.js`), which takes the card payments and handles refunds
and disputes. The vault has no Stripe account, key or webhook. No balances existed before the move,
so there are no opening entries to post.

1. Register the service in tally, with the operator's credential (tally's
   `docs/ADDING_A_SERVICE.md` §3). Use the id `notjustme`, and weekly settlement with 30-day leases:

   ```json
   {"id":"notjustme","name":"notjustme.us","settings":{"settle_max_age_ms":604800000,"lease_ttl_ms":2592000000}}
   ```

   The answer shows the service key (`tly_notjustme_…`) once.
2. Give it to the staging Worker:

   ```bash
   npx wrangler secret put TALLY_KEY --env staging
   ```

3. Set the GitHub variable `SPONSORED` to the DBA account ids the owner keeps paying for (the family),
   comma-separated. Founders are never charged either.
4. On staging, set `BILLING = "on"` under `[env.staging.vars]` and deploy. With an account that is
   not a founder, add $5 in tally, give Not Just Me an allowance, create a secret, and check that the
   balance page shows the charge. Staging and production share one tally service, so do this before
   production charges anyone. Then set `BILLING` back, deploy, and remove staging's key:

   ```bash
   npx wrangler secret delete TALLY_KEY --env staging
   ```

5. Give production the key when the public launch begins (master plan §8, phase 7), and watch the
   first charge settle on tally's statement within a week:

   ```bash
   npx wrangler secret put TALLY_KEY
   ```

## 5. Firebase, for notices in the native apps (M1)

Not needed until the apps exist (phase 8). The vault sends to both apps through Firebase Cloud
Messaging; iOS notices go on to APNs (spec/native.md §3).

1. Create a Firebase project. Add the Android app (`us.notjustme.app`) and the iOS app. For iOS,
   upload an APNs authentication key (Apple Developer, Keys) in Project settings, Cloud Messaging.
2. In Google Cloud, IAM, create a service account with the role *Firebase Cloud Messaging API Admin*
   only, and download a JSON key.
3. Give each Worker the whole JSON key as one secret, then delete the file:

   ```bash
   npx wrangler secret put FCM_SERVICE_ACCOUNT --env staging
   ```

   Repeat without `--env staging`. Use separate Firebase projects for staging and production if the
   apps have staging builds.
4. The apps' `google-services.json` and `GoogleService-Info.plist` come from the same project, and
   go into `mobile/` builds only, never into this repository.

## 6. Attestation roots, for checking the apps' hardware keys (M1)

The vault checks Android key attestation against Google's roots and App Attest against Apple's
(spec/native.md §2). Both live in `src/vault/attestation-roots.js`, and both are filled in.
Apple's App Attestation Root CA was added on 2026-12-12: valid 2020-03-18 to 2045-03-15, SHA-256
`1cb9823ba28ba6ad2d33a006941de2ae4f513ef1d4e831b9f7e0fa7b6242c932`.

The mobile workflow runs `node scripts/check-attestation-roots.mjs` every week, and fails if either
company changes its roots. To take a change, run it with `--write`, check the printed subjects,
dates and fingerprints, and commit the result.

App Attest also needs `APPLE_APP_IDS` (store-review.md), and Android's check uses
`ANDROID_PACKAGE` and `ANDROID_CERT_SHA256` when they are set. Builds signed for development
attest as `appattestdevelop`. The vault refuses those unless the Worker has
`APP_ATTEST_DEVELOPMENT=allow`, which only staging should set.

## 7. Problem reports (optional)

Make a SubEtha topic of your own and set it, as in [`docs/problem-reports.md`](../problem-reports.md).
Until then the app has no "Report a problem" button.

## When everything is done

The status site's Environments table shows production and staging up, with the deployed commit.
Tick F3, F4 and F5 in TASKS.md. From then on, changes to production follow
[`runbooks.md`](runbooks.md), and the family drill is [`family-drill.md`](family-drill.md).
