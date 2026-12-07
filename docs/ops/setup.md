# Owner setup for phase 0

Steps only the owner can do: they need accounts, payment or credentials. Each names the STATUS row it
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
3. In GitHub, **Settings → Environments**, create:
   - `staging`, with secret `CLOUDFLARE_API_TOKEN` (account A token);
   - `production`, with the same secret, **required reviewers: you**, and deployment branches limited
     to `main`.
4. In GitHub, **Settings → Secrets and variables → Actions → Variables**, set:
   - `CLOUDFLARE_ACCOUNT_ID`: the account A id;
   - `DBA_ACCOUNT`: your devicebasedauth.org account id. It is public, and is served at
     `/.well-known/devicebasedauth.json` so that DBA can verify the domain;
   - `FOUNDERS`: your DBA account id (and any others, comma-separated) who may create secrets
     without an invitation. The family launch is invite-only (runbooks §7);
   - `NJM_STAGING_DEPLOY_ENABLED`: `true`, once the steps above are done.
5. Give each Worker its **vault key**: the private key that the vault's one share of every secret
   is wrapped to (D2). Make a separate key for each environment, and keep no copy anywhere else. If
   it is lost, every secret needs a new version dealt by its owner.

   ```bash
   openssl rand -hex 32 | npx wrangler secret put VAULT_HPKE_SECRET --env staging
   ```

   ```bash
   openssl rand -hex 32 | npx wrangler secret put VAULT_HPKE_SECRET
   ```

6. Give each Worker a **VAPID key** for Web Push notices (STATUS V3): a private P-256 key as a JWK.
   Without it the app works, but nobody hears about requests.

   ```bash
   node -e "crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign']).then(k=>crypto.subtle.exportKey('jwk',k.privateKey)).then(j=>console.log(JSON.stringify(j)))" | npx wrangler secret put PUSH_VAPID_KEY --env staging
   ```

   Repeat without `--env staging` for production, with a new key.

7. Create the **document buckets** (STATUS U4, spec/inplace.md §5) in account A, which hold only
   documents' ciphertext. Add *Workers R2 Storage: Edit* to the account A token, then:

   ```bash
   npx wrangler r2 bucket create notjustme-documents-staging
   ```

   ```bash
   npx wrangler r2 bucket create notjustme-documents
   ```

8. Run **Deploy staging** (Actions → Deploy staging → Run workflow). It deploys
   `staging.notjustme.us` as a Workers custom domain, so Cloudflare creates the DNS record, and checks
   that the site serves the commit.
9. Run **Deploy production** on `main` and approve it. It refuses unless staging already serves the
   same commit. The holding page is then live at https://notjustme.us.

10. **The time witness** (STATUS W1) runs in account B on `workers.dev`:
   - In GitHub, create environments `witness-staging` and `witness-production` (the latter with
     **required reviewers: you**), each with secret `CLOUDFLARE_WITNESS_API_TOKEN` (the account B
     token). Set the variable `CLOUDFLARE_WITNESS_ACCOUNT_ID` to the account B id.
   - Give each witness its key, logged in to account B (`npx wrangler login`), a different key for
     each environment:

     ```bash
     openssl rand -hex 32 | npx wrangler secret put WITNESS_SECRET -c witness/wrangler.toml --env staging
     ```

     ```bash
     openssl rand -hex 32 | npx wrangler secret put WITNESS_SECRET -c witness/wrangler.toml
     ```

   - Run **Deploy time witness** for staging, then production. Note each `workers.dev` URL.
   - Tell each vault where its witness is: set the variable `WITNESSES` under the GitHub environments
     `staging` and `production` to `[{"id":"clock","url":"https://<the witness URL>"}]`, then deploy
     the vault again. Check that `/api/v1/config` lists the witness.

## 3. devicebasedauth.org audience (F5)

1. In the DBA dashboard, create an API key with the `audiences:write` scope, and make sure your
   balance covers two audience registrations.
2. Once production and staging serve `/.well-known/devicebasedauth.json` with your account id:

   ```bash
   node scripts/register-audience.mjs --env production --dry-run
   ```

   ```bash
   DBA_API_KEY=dbak_… node scripts/register-audience.mjs --env production
   ```

   ```bash
   DBA_API_KEY=dbak_… node scripts/register-audience.mjs --env staging
   ```

3. File the G6 request in device-based-auth's backlog. The text is ready in
   [`docs/dba-requests/g6-device-statements.md`](../dba-requests/g6-device-statements.md).

## 4. Stripe, for the public launch (PL1)

Not needed for the family launch: billing stays off (`BILLING` is unset), and the owner pays
Cloudflare and DBA directly (P7).

1. In Stripe, create a **restricted key** with *Checkout Sessions: Write* only. Test mode first.
2. Add a **webhook endpoint** at `https://notjustme.us/api/v1/stripe/webhook` (and one for
   `https://staging.notjustme.us/...` with the test-mode key), listening for
   `checkout.session.completed` and `checkout.session.async_payment_succeeded`. Copy its signing
   secret.
3. Give each Worker both:

   ```bash
   npx wrangler secret put STRIPE_SECRET_KEY --env staging
   ```

   ```bash
   npx wrangler secret put STRIPE_WEBHOOK_SECRET --env staging
   ```

   Repeat without `--env staging` with the live-mode values.
4. Set the GitHub variable `SPONSORED` to the DBA account ids the owner keeps paying for (the family),
   comma-separated. Founders are never charged either.
5. On staging, set `BILLING = "on"` under `[env.staging.vars]`, deploy, and add $5 with Stripe's test
   card. The balance page should show it within a minute. Then do the same in production, with a
   real card, when the public launch begins (master plan §8, phase 7).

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
(spec/native.md §2). Both live in `src/vault/attestation-roots.js`. Google's are filled in. Apple's
App Attestation root could not be fetched where this was built, so until it is, iOS keys show as
"as the app reports":

```bash
node scripts/check-attestation-roots.mjs --write
```

Check the printed subject ("Apple App Attestation Root CA") and dates, and that the fingerprint
matches the one on Apple's certificate authority page, then commit the change. The mobile workflow
runs the same check every week, and fails if either company changes its roots.

App Attest also needs `APPLE_APP_IDS` (store-review.md), and Android's check uses
`ANDROID_PACKAGE` and `ANDROID_CERT_SHA256` when they are set. Builds signed for development
attest as `appattestdevelop`. The vault refuses those unless the Worker has
`APP_ATTEST_DEVELOPMENT=allow`, which only staging should set.

## When everything is done

The status site's Environments table shows production and staging up, with the deployed commit.
Mark F3, F4 and F5 ✅ in STATUS.md. From then on, changes to production follow
[`runbooks.md`](runbooks.md), and the family drill is [`family-drill.md`](family-drill.md).
