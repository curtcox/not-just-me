# Spike S5: anchor proximity

**Decision: GO for the QR-code protocol, as "witnessed: seen at the place".** Done 2026-12-06. The
code is `packages/core/src/anchor.js`, with tests in `anchor.test.js`. Web Bluetooth timing is
deferred to phase 3 as an optional stronger mode.

## Question

How can a device kept at a place (the **anchor**, D9) decide that a particular person's device is
there now, using only what a browser offers, well enough to hold a share?

## Protocol (implemented and tested)

1. For an open request that needs the place, the anchor shows a QR code that **rotates every 5 s**.
   Each code is `njm1:` followed by canonical JSON `{v, request, anchor, nonce, shown_at}`, and is
   under 200 characters.
2. The person who must be there scans it with their own device, which signs
   `{challenge, device}` with its device key (the DBA statement from G6) and sends that to the vault.
3. The anchor accepts a response only if all of the following hold:
   - it showed that exact code;
   - the code is less than **20 s** old;
   - it is for this request and this anchor;
   - it is from the device the procedure names;
   - the signature verifies;
   - the nonce was not used before.

   Then the anchor releases its place share, wrapped to the request (master plan §3.2).

The anchor needs no camera and no network path to the phone. It talks only to the vault, which
relays responses.

## Strength (stated to custodians, R5.3)

- **Proves:** the named device saw the anchor's screen within about 20 seconds.
- **Does not prove physical presence:** a live video relay (someone at the place streams the screen)
  defeats it. The app therefore labels this "witnessed: seen at the place", above "weak: phone
  location" and below a future "witnessed: close by radio" (Bluetooth round trip).
- **Co-presence (T11):** `who: everyone` means each device must answer a code shown during the same
  window. This puts everyone in one room, and the dependency warnings say so.

## Browser notes for phase 3

| Need | Plan |
|------|------|
| Show a QR code on the anchor | A small QR encoder in `frontend/` (no CDN). Any browser works. |
| Scan on the approver's phone | `BarcodeDetector` where it exists (Chrome on Android and macOS). Elsewhere, including Safari, a bundled JS decoder with `getUserMedia`. Typing a short code is the accessible fallback. |
| Keep the anchor awake | Screen Wake Lock API, with "plug it in" guidance |
| Bluetooth round trip (stronger) | Web Bluetooth only in Chrome on Android and desktop. Native apps (phase 8) add it on iOS. |

## Not covered

- The anchor's own security: it holds one share per secret and should be a dedicated device. Losing
  it is like losing a non-transferable path unless the place has a second anchor in an `any` node.
- Clock skew between the anchor and the vault: both use the anchor's own clock for `shown_at`, and
  the vault only relays, so no shared clock is needed.
