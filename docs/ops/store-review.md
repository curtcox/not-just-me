# App store preparation on the web side (STATUS PL6)

The iOS and Android apps (phase 8) open notjustme.us links in the app, and app review needs an
account to try. Both are set up from the web side before any store submission. Nothing here ships
an app: the web gate comes first (D7).

## 1. App link files

The Worker serves both files from GitHub variables, and answers 404 until they are set
(`src/router.js`, `src/router.test.js`):

| Path | Variables | Value |
|------|-----------|-------|
| `/.well-known/apple-app-site-association` | `APPLE_APP_IDS` | `TEAMID.us.notjustme.app`, comma-separated if more than one |
| `/.well-known/assetlinks.json` | `ANDROID_PACKAGE`, `ANDROID_CERT_SHA256` | The package name, and the app signing certificate's SHA-256 fingerprints (comma-separated, `AA:BB:…`) from Play Console, App integrity |

Universal links and App Links cover `/app/*`, which includes invitation links. Both files also let
the apps share sign-in credentials with the site.

1. Once the apps have identifiers (M1), set the three variables in GitHub, Settings, Secrets and
   variables, Actions, Variables.
2. Deploy staging, then production (runbooks §1).
3. Check `https://notjustme.us/.well-known/apple-app-site-association` and
   `https://notjustme.us/.well-known/assetlinks.json` return JSON, and run Google's
   [Statement List tester](https://developers.google.com/digital-asset-links/tools/generator).

## 2. A demo account for review

Store reviewers need to sign in and see a secret open, without a family on hand.

1. Create a devicebasedauth.org account for review, on a device whose passkey the reviewer can use.
   DBA signs in with passkeys, so how a reviewer on their own device reaches that account is an
   open question: settle it with DBA first, as a request in `../dba-requests/`, before the first
   submission. Keep any credentials in the owner's password manager, never in this repository.
2. Add its account id to the `SPONSORED` variable, so it is never charged, and redeploy.
3. Sign in as it on production and create a secret value "Demo PIN" with a made-up value, whose
   procedure is the demo account alone, with no wait. Create a second secret that needs the owner
   too, to show a request waiting for approval.
4. Put the sign-in steps in the review notes of App Store Connect and Play Console. Say that the
   second secret shows a pending request, and that approving needs a second person.

Remove the demo secrets and the `SPONSORED` entry once review is finished, if no further release is
planned.
