# Spike S1: WebAuthn PRF and backup flags

**Decision: GO for the web design, with a real-device check still to do.** Chromium was verified
2026-12-06. The code is `packages/client/src/authenticator.js`, and the regression test is
`frontend/tests/webauthn-prf.spec.js`, which runs in CI.

## Question

Can a browser give us a leaf key that (a) is never stored by the web page, (b) is the same on every
use, so a share wrapped to it at enrollment opens later, and (c) tells us honestly whether it is
bound to one device or synced (master plan §3.4, §6)?

## What was verified (Chromium, CDP virtual authenticators)

| Check | Result |
|-------|--------|
| `prf` extension at registration reports `enabled: true` | Yes |
| `prf.eval.first` with our fixed salt (`spec/keys.md`) returns 32 bytes at assertion | Yes |
| The same credential and salt give the same 32 bytes every time | Yes |
| A key derived at enrollment opens a share wrapped later, from a fresh PRF evaluation | Yes (end-to-end with `deriveLeafKey`, `wrapShare` and `unwrapShare`) |
| A different salt gives an unrelated output | Yes |
| A security-key-like authenticator: BE = 0, BS = 0, labelled `device-bound` | Yes |
| A synced-passkey-like authenticator: BE = 1, BS = 1, labelled `synced` (transferable) | Yes |

## Design consequences (adopted)

1. **Leaf keys on the web come from PRF.** The page never stores a private key. Safari's 7-day
   eviction of script storage therefore cannot lose a path, because nothing that matters is in
   script storage.
2. **Binding strength comes from the BE flag** at registration. Only BE = 0 credentials can back
   non-transferable bindings (R6.3). Synced passkeys are offered with the label "Transferable via
   your platform account".
3. **An authenticator without PRF cannot hold a leaf on the web.** The app says so plainly and
   suggests a security key or, after phase 8, the native app. The non-extractable WebCrypto key
   fallback in master plan §6 is dropped for leaves: it is exactly the evictable storage this
   avoids. The fallback may still serve as a *requester's* ephemeral key.

## Still to check on real devices (STATUS S1 stays 🟨 until then)

The virtual authenticator shows the protocol works in Chromium, not that every real authenticator
supports PRF. To record in this file, on real hardware:

| Platform | Authenticator | To confirm |
|----------|---------------|------------|
| Chrome, desktop | Security key with `hmac-secret` (for example a YubiKey 5) | PRF works, BE = 0 |
| Chrome, desktop and Android | Google Password Manager passkey | PRF works, BE = 1 |
| Safari 18+, macOS and iOS | iCloud Keychain passkey | PRF works, BE = 1 |
| Safari, iOS | Security key over NFC | PRF support |
| Firefox, desktop | Security key; platform passkeys | PRF support |
| Windows | Windows Hello | PRF support (believed missing on older builds) |

A small page on staging (`/spikes/prf`, phase 2) will let the owner run this matrix on family
devices and copy the results here.
