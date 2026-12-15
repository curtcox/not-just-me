# Anchors: places witnessed by a device kept there

**Draft** (task W2). Built in phase 3; changes re-shared with anchors in task L2.

An **anchor** is an old phone or tablet that stays at a place, such as the parents' house. A procedure
with `place: { strength: "witnessed", anchor, who }` gives the anchor one share. It releases that share
only when everyone named by `who` has shown, within the last minute, that they could see its screen.

## 1. Pairing

1. On the anchor device, the owner signs in to DBA as themselves.
2. The device makes an HPKE key pair (spec/keys.md) and keeps the private key in its own storage, so
   it can work unattended.
3. It registers the public key with the label `anchor-<id>` (`POST /api/v1/me/keys`).
4. It pairs itself to a draft secret: `POST /api/v1/secrets/:id/anchors { anchor, name, key_id }`. The
   vault records the anchor's DBA device and key.

A key labelled `anchor-…` never receives its owner's person shares (`receiversOf` in
`packages/core/src/vault-crypto.js`). The place share is wrapped only to the anchor's key. Only the
anchor's own DBA device may release it.

## 2. Codes

For each open request, the anchor shows an 8-character code from an unambiguous alphabet, changed every
15 seconds (`packages/core/src/presence.js`). A person at the place types the code on their own phone.
The phone signs it as a `notjustme-presence/1` statement `{ person, anchor, code }`, sent to the
vault like any other statement.

The anchor reads the request's statements from the vault. It counts a code only if:

- the anchor showed that code, for that request, in the last 60 seconds;
- the code has not been used before;
- the statement names that anchor.

The vault checks the signature and that the statement is in the person's own name. The anchor checks
the code.

### Resting

An anchor is awake for five minutes after it starts and after each touch. Awake, it asks the vault for
news every 3 seconds. Otherwise it rests: it shows no codes, serves none nearby, and asks only every ten
minutes whether someone is asking, to say so on its screen. Someone at the place touches the screen first.
Asking every 3 seconds all year would cost far more than the secret's price (decision P15). Once a
person has been seen for an open request, a resting anchor still releases its share within ten minutes
of the approval that was missing.

### Nearby: QR code, NFC and Bluetooth (tasks W2, M1)

An anchor also serves its codes as a **nearby link**, so nobody has to type them:
`https://notjustme.us/app/#/here/<via>/<secret>/<anchor>/<request>/<code>…`, with its current code
for up to four open requests (`nearbyLink` in `presence.js`). The link changes whenever a code does.

- **QR code** (every anchor, in a browser or the app): the anchor screen shows a QR code of the
  link with `via` `qr` beside the codes (`packages/core/src/qr.js`, byte mode, level M, redrawn when
  a code changes). A phone's own camera opens the link, so the reading side needs no code and no
  camera permission in the app.
- **NFC** (Android anchors in the app): the anchor emulates an NFC Forum Type 4 tag whose NDEF
  message is the link, using host card emulation (`NearbyTagService`). A phone that taps it opens the link as it
  would from a sticker: iPhones and Android phones read such tags in the background, so the reading
  side needs no code. An iPhone cannot emulate a tag, so an iPhone anchor serves by Bluetooth only.
- **Bluetooth LE** (Android and iPhone anchors): a connectable advertisement for service
  `b3f1c0de-6e6a-4d6d-9a5b-6e6a6d750001`, whose characteristic `…0002` holds the link in UTF-8. A
  phone reads it with the `NjmNearby` plugin, or Chrome with Web Bluetooth, from the request screen
  ("Read it from the anchor by Bluetooth").

The link opens the confirm screen (`frontend/js/app/nearby-view.js`). It names the place and each
request that needs the person to be seen there, and sends the code only when they press "I am at …".
The presence statement then carries `via: 'qr'`, `'nfc'` or `'ble'` (`'typed'` otherwise). The
anchor checks it like a typed code.

**What this adds, and what it does not.** A tap needs the phone within a few centimetres, and
Bluetooth within tens of metres, of the anchor; a QR code needs the camera to see the screen, as
typing does. But the link is only the code the screen shows, so a relay (someone at the place
passing the link on, or a photo of the QR code) defeats all three, as it defeats typed codes. `via`
records how the person said they read the code; nothing proves it. Round-trip timing that could
bound distance is left for later.

## 3. Release

When everyone `who` names has been seen (`mustBePresent`), the anchor re-wraps its share to the
request's ephemeral key and sends a `notjustme-release/1` statement with holder `place:<anchor>`. The
vault then counts the place condition as met.

A change is re-shared, not released (spec/sharing.md §6, task L2). For a change, the anchor instead
deals its share over the proposed procedure, wrapped to the keys `GET /secrets/:id/keys` names, and
sends it as a `notjustme-contribution/1` statement with holder `place:<anchor>`. The vault accepts it
only from the paired anchor device, checks it against the old commitments, and counts it as the
proof of place for the change.

## 4. Strength and limits

A code shows that someone saw the anchor's screen in the last minute. It does not show that the person
was in the room. Someone there could read the code to them over the phone. The app therefore says
"seen at", not "present at".

- A vault working with a requester could forge presence statements. The anchor would then release its
  share, but only to the requester's ephemeral key. The other conditions still hold.
- Anyone who takes the anchor and can sign in as its owner holds the place share. That is one share
  among several.
- Later work: round-trip timing that bounds distance, and keeping the anchor key behind a platform
  authenticator.
