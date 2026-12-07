# Request to DBA: signing in from native apps

Draft for device-based-auth's `status/backlog.md` and a `todo/` plan. It is filed by the owner, as
G6 was ([`g6-device-statements.md`](g6-device-statements.md)). The need is described in
[`spec/native.md`](../../spec/native.md) §4.

## Need

The Not Just Me apps for iOS and Android are Capacitor shells around the web app (STATUS M1). The
web app signs in with DBA's browser SDK, loaded from devicebasedauth.org. Inside a native web view:

- **Passkeys** for the `devicebasedauth.org` relying party are not offered to a web view unless the
  app is associated with that domain, which only DBA can declare (its
  `apple-app-site-association` and `assetlinks.json`).
- **The device key** lives in the web view's IndexedDB. The app cannot use it outside the web view,
  so a background task cannot sign a dead man's-switch check-in (spec/native.md §5), and the key
  is not in the phone's secure hardware the way the app's leaf keys are.
- Store reviewers need a way to sign in that works in the shipped app (docs/ops/store-review.md).

## Proposed DBA change

1. **System browser sign-in for apps.** Sign-in runs in `ASWebAuthenticationSession` (iOS) or a
   Custom Tab (Android), on devicebasedauth.org, and returns to the app by its universal link or
   App Link with a one-time code. The app exchanges the code, with PKCE, for a credential bound to a
   device key the app made itself. Relying parties register their apps' ids with their audience,
   so the return link cannot be claimed by another app.
2. **Device keys in hardware.** The SDK accepts a device key the app provides: a public key, and a
   signing callback. The app keeps the key in the Secure Enclave or StrongBox, so DPoP proofs and
   statements (G6) are signed by hardware. The credential records that the key is hardware-bound,
   with App Attest or Android key attestation where given (the vault already checks both, in
   `src/vault/attestation.js`).
3. **Use outside the web view.** With (2), the app can sign a request in a background task without
   the web view. Not Just Me would use this for check-ins that need nobody to open the app.

## Why it belongs in DBA

Any relying party with a native app meets the same three problems, and only DBA can associate apps
with its own domain. It keeps DBA's principle: device keys never leave devices, and here they never
leave the hardware.
