# Spike S4: leaf keys in the Secure Enclave and StrongBox

**Decision: GO, for a Capacitor shell with a small key plugin of our own.** Done 2026-12-15. Task M1
then built it in full, so this write-up records what the spike had to answer and what shows it. The
design is in [`spec/native.md`](../spec/native.md) §2. Nothing ships to a store before the web gate (D7).

**Not shown yet:** the plugins have not run on a real iPhone or Android phone. That is M1's "Run the
plugins on real devices", which needs the owner's phones. The last section lists what to watch for.

## Question

Can a leaf key live in a phone's secure hardware, never exported, and still open shares sealed by the
web app, without a second implementation of the sealing (one implementation, `packages/core`)?

## Answer

Yes. HPKE's decapsulation uses the private key in one step only, a P-256 Diffie-Hellman (RFC 9180
§4.1), and both platforms offer that step inside the hardware. The plugin does that step and nothing
else. All the rest stays in `packages/core`, which accepts a recipient made of a public key and the
step (`recipientOf` in `hpke.js`).

| Claim | Evidence |
|-------|----------|
| A real Secure Enclave opens a share sealed by `packages/core` | `node scripts/enclave/check.mjs`, run on an Apple M1 Pro on 2026-12-15. The key is made in one process and used in another from its encrypted handle, as after an app restart. A second Enclave key fails to open the share. |
| Dealt and re-shared shares both open, and a wrong step opens nothing | `packages/core/src/hardware-key.test.js` |
| The app uses such keys from start to finish | `frontend/tests/native.spec.js`, with a plugin that is faked in the page |
| Both shells build | `.github/workflows/mobile.yml`: Android on each push to the app, iOS when started by hand (last passed 2026-12-13) |
| The vault can tell a hardware key from a claim | `src/vault/attestation.js` and its tests |

The Mac check uses the same CryptoKit calls as the iOS plugin, but not its biometric access control,
Keychain storage or App Attest, which need a signed app.

## Choices the spike settled

- **P-256, not X25519:** the Secure Enclave has no X25519.
- **Our own plugin, not a package:** it does one key-agreement step, and it is small enough to review.
- **One prompt per opening:** the app lists every encapsulated key first and asks for all the answers
  at once.
- **Fall back, and say so:** StrongBox, then the TEE, then a passkey's PRF as on the web. Custodians
  see which one a key uses.

## What to watch for on real phones (M1)

- **Old StrongBox chips.** Some phones that were upgraded to Android 12 have a StrongBox without key
  agreement. The plugin now falls back to the TEE on any provider failure, not only "StrongBox
  unavailable". Try one such phone if possible, and check that the app says "tee".
- **StrongBox speed.** It is a slow chip, and a re-shared share needs one step per contributor. The
  30-second unlock must cover them all.
- **Re-enrolling biometrics** must make the key unusable, and the app must then offer a new key.
- **No passcode set:** `create` must fail with a message the person can act on.
