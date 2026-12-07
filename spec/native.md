# The native apps (STATUS M1)

Draft. The iOS and Android apps are Capacitor shells around the same web app (master plan phase 8).
They add only what a browser cannot do. Nothing ships to the stores before the web gate passes (D7).

## 1. The shell

- The app's files are **bundled** into the shell by `mobile/bundle.mjs`, from the same `frontend/`
  the vault serves. Nothing is downloaded and run at start-up, except DBA's SDK (§4).
- The bundle **pins the vault's origin**: it writes `<meta name="njm-origin" content="https://notjustme.us">`
  into the app page, and `vaultOrigin()` (frontend/js/app/session.js) sends every API call there.
  The API already allows any origin and never uses cookies; authority comes only from the DBA
  credential and its proof of possession (STATUS K1).
- Universal links and App Links open `https://notjustme.us/app/…` in the app (STATUS PL6).
- `mobile/` holds the Capacitor projects (`android/`, `ios/`, `capacitor.config.json`). To build:
  `node mobile/bundle.mjs`, then in `mobile/`, `npm ci` and `npx cap sync` (the Capacitor CLI
  needs Node 24), then Android Studio or Xcode. `.github/workflows/mobile.yml` builds both, unsigned.
- The apps do not sell balance. Balance is managed on the web (master plan phase 8).

## 2. Leaf keys in hardware

On the web, a leaf key is derived from a passkey's PRF output and exists in memory while a share is
opened (spec/keys.md §2). In the apps it is made by the `NjmKeys` plugin:

| | iOS | Android |
|---|---|---|
| Where | Secure Enclave | StrongBox, or the TEE where there is none |
| Key | P-256, CryptoKit `SecureEnclave.P256.KeyAgreement` | P-256, `PURPOSE_AGREE_KEY`, `setIsStrongBoxBacked` (Android 12+) |
| Use needs | `.biometryCurrentSet` or the device passcode, one prompt per `agree` | `setUserAuthenticationRequired`, biometric or credential, one prompt then 30 s |
| Gone when | biometrics are re-enrolled, or the app is deleted | the same (`setInvalidatedByBiometricEnrollment`) |
| Backed up | never | never |

The private key never leaves the hardware. The only operation is the **Diffie-Hellman step**, which
HPKE's decapsulation needs (RFC 9180 §4.1). `packages/core` accepts a recipient made of a public key
and that step (`hpke.js` `recipientOf`). Before opening a share, the app lists the share's
encapsulated keys (`keys.js` `encapsulations`), plus any sealed signing nonces, and asks the plugin
for all of them at once, behind one biometric prompt. The answers can open only those values.

The plugin lives in the app projects, not as a package: `mobile/ios/App/App/NjmKeysPlugin.swift`
(registered by `AppViewController`) and
`mobile/android/app/src/main/java/us/notjustme/keys/NjmKeysPlugin.java` (registered in
`MainActivity`). Where no hardware key can be made, `status()` says so and the app uses a passkey's
PRF as on the web.

Plugin interface (JSON over the Capacitor bridge, hex strings):

```
status()                       -> { available: boolean, hardware: 'secure-enclave' | 'strongbox' | 'tee' }
create({ alias })              -> { publicKey: <65-byte uncompressed P-256 point>, hardware }
agree({ alias, peers, reason }) -> { secrets: [<32-byte x-coordinate>, …] }   one per peer, in order
remove({ alias })              -> {}
```

A key is registered with `hardware` set and `backup_eligible: false` (`POST /api/v1/me/keys`). Its
`credential_id` is its alias on that device. The vault treats it as device-bound, so it can carry a
non-transferable binding (R6). Until attestation (§6), `hardware` is the app's own claim.

## 3. Push

The apps register an FCM token instead of a Web Push subscription (`POST /api/v1/me/push` with
`{native: {platform, token}}`), using `@capacitor-firebase/messaging`. The vault sends through FCM's
HTTP v1 API for both platforms (`src/vault/native-push.js`): APNs needs HTTP/2, which a Worker's
outbound fetch does not offer, and FCM forwards to APNs. The vault signs in to Google as a service
account (`FCM_SERVICE_ACCOUNT`, docs/ops/setup.md §5). Notices are paid for and recorded like Web
Push ones, and an uninstalled app's token is dropped.

Notices say the same short text as on the web (src/vault/notices.js), but they are not encrypted
to the device, so Google and Apple can read it (review log N16). Tapping one opens its request: only
the URL's fragment is used, so a notice can move only within the app.

## 4. Signing in

The web app signs in with DBA's browser SDK, loaded from devicebasedauth.org. In a WebView, that
SDK's passkeys and storage may not behave as in a browser. **Open:** a native sign-in path from DBA
(for example, `ASWebAuthenticationSession` and Custom Tabs, or a native SDK). This needs a request
to DBA (`docs/dba-requests/`), and decides how store reviewers sign in (docs/ops/store-review.md).

## 5. Dead man's switches and links

A browser can only remind a person by email or push link. In the apps (`frontend/js/app/liveness.js`):

- **Reminders on the phone.** For each secret whose procedure watches the person (`liveness`), the
  app schedules local notifications a week and a day before the switch could let others use the
  secret (`@capacitor/local-notifications`). They arrive even when the vault cannot reach the phone,
  and are rescheduled each time the app opens or returns to the front. Tapping one opens the secret.
- **Checking in by opening the app**, if the person turns it on for that phone (home screen, off by
  default). Opening the app then counts as "I'm well", at most every 12 hours per secret.
  This is the background check-in the apps can offer now. A check-in with no person at all, from a
  background task, would need the DBA device key outside the web view, which waits on §4.
- **Universal links and App Links.** `https://notjustme.us/app/#/…` opens the app at that screen
  (`@capacitor/app` `appUrlOpen`; the iOS entitlement `applinks:notjustme.us`, and an Android intent
  filter with `autoVerify`). Only links to the pinned origin's `/app/` are followed, and only their
  fragment, as for notices.
- Android's `allowBackup` is off, so the app's storage (the DBA device credential) is not restored
  onto another phone.

## 6. Not yet

- **Attestation:** App Attest and Play Integrity key attestation, so the vault checks `hardware`
  instead of trusting the claim.
- **Anchors by Bluetooth or NFC** (place-anchor-ble).
