# Anchors: places witnessed by a device kept there

**Draft** (task W2). Built in phase 3; changes re-shared with anchors in task L2. Checks by camera and
microphone (§5) are built and off everywhere but local development (`PLACE_SENSORS`).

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

## 5. Seen and heard: the phone challenge

A procedure with `place: { strength: "sensed", anchor, who }` asks for more than a code. The anchor itself
must see and hear the person's phone answer a challenge made for that moment, person and request. Codes
and nearby links do not count, and the anchor shows none. `packages/core/src/sense.js` implements the
check, and the capture rules are in [todo/place_senses.md](../todo/place_senses.md).

**Pairing.** The owner allows it when pairing (`senses: true` in `POST …/anchors`), on a device with a
camera, a microphone and a browser that reads codes (`BarcodeDetector`). The vault refuses `senses` unless
it runs with `PLACE_SENSORS = "on"`, and refuses a `sensed` place whose anchor lacks it.

**The check.**

1. Someone at the anchor chooses who to check. The screen says what will be on, for how long and why.
   Nothing opens until they press "Start the check". A chime then sounds, and a light stays on the screen
   until both sensors are off.
2. The anchor shows a QR code of `https://notjustme.us/app/#/sense/<secret>/<anchor>/<request>/<nonce>`.
   The nonce is 16 random bytes in base64url, for one person, one request and one attempt, and lasts 60
   seconds by the anchor's monotonic clock.
3. The person's phone opens the link, names the place and the request, and says what the answer shares.
   When they press "Show my answer", it signs `notjustme-sensed/1 { person, anchor, nonce }`
   (spec/statements.md) and sends it to the vault.
4. The phone shows a QR code of `njm-sensed:` and the base64url SHA-256 of that whole signed statement,
   and plays a sound, again and again. Its own camera and microphone stay off.
5. The anchor reads the statement from the vault, which gives the whole signed text only to the
   anchor's account. It counts the person as there only if, within the 60 seconds, its camera read
   the code of exactly that statement, the signature holds, the statement names this request, anchor,
   person and nonce, and its microphone heard the sound. The check is then spent.

**The sound.** Eight tones in a row, each 120 ms with 40 ms of silence after it. Each is one of sixteen
frequencies, `1800 + 150 n` Hz. The eight values of `n` are the first eight half-bytes, high half first, of
SHA-256(`notjustme-sound/1|<nonce>|<code text>`). One tone of the eight may be missed.

**Ending.** The sensors close when the check succeeds, is refused, runs out of time or is cancelled, when a
permission or device is lost, and when the anchor screen is left or hidden. A retry is a new challenge.
Frames and sound stay in memory, are dropped at the end, and never reach the vault, a log or a problem
report. Once everyone `who` names has been checked, the anchor releases its share as in §3.

**What it shows.** That a phone which signed for this person was in view and hearing of the anchor during
that minute. A code read out over the phone, a photo or a recording does not pass. A live relay that carries light
and sound both ways still does. So does a phone handed to somebody else: nothing here recognizes a person.
The vault says whose device signed, so a vault working with a requester could misattribute an answer.
A device that cannot check, or a room too dark or loud, fails the check; it is never counted as a weaker
success. Give the procedure another way in for that.

## 6. Proof of place for an approval gate

A procedure-only gate (spec/requests.md §9) has no value, so its anchor holds no share. The anchor says whom it
observed instead, and the service behind the gate can get that as signed evidence. Codes (§2) and checks by camera and microphone
(§5) both work. `packages/core/src/place-proof.js` and `src/vault/place-proofs.js` implement it.

**The anchor's word.** When the anchor has accepted a person's code, or seen and heard their phone, it
signs `notjustme-place-proof/1 { person, anchor, method, seen }` for that request (spec/statements.md):

| `place.strength` | `method` | `seen` is the `jti` of the person's | Told to services as |
|---|---|---|---|
| `witnessed` | `code` | `notjustme-presence/1` | `low` |
| `sensed` | `camera-sound` | `notjustme-sensed/1` | `medium` |

The vault accepts it only from the paired anchor's own device, by the method the procedure asks for, and
about that person's own statement to that anchor for this request, at most five minutes old and not used
before. It counts for 10 minutes. The place condition holds while everyone `who` names has a proof that
counts. If the decision is not released by then, they must be seen again. Changing or destroying the gate
needs the same.

**What the service gets.** When the requester releases the decision, the vault signs one piece of DBA gate evidence
(`dba-gate-evidence+jwt`, DBA's spec/events.md §6) with the gate's registered key, and sends it in the `allow`:

| Claim | Value |
|---|---|
| `kind` | `place.<anchor>`: the short id the owner gave the anchor in this gate |
| `sub` | The DBA device id of the requester's phone that answered at the anchor. It may not be the device that asked DBA |
| `method`, `strength` | As in the table above |
| `iat`, `exp` | When the anchor observed it, and 20 minutes later |
| `req` | DBA's id of the gate request |

DBA allows no other claims. So the service learns no name, code, picture, sound, coordinates or address, and nobody
else's device: when approvers must be there too, or only they must, the condition is checked and no evidence names them.
If the evidence has run out before a delayed answer is delivered, the answer goes without it.

**Relying on it.** The service checks the evidence with the gate's public key, which it must have got from
the owner and not from DBA, and compares `req` and `kind` with what it expects. It refuses evidence that is missing or weaker than it
needs. `high` is never used, since a live relay can pass both checks. The signature is the vault's: the service
trusts the vault to have checked the anchor's word, and the anchor to be where its owner says. The
anchor's own signed statement stays with the request in the vault.

**A lost or stolen anchor.** Revoke its device in DBA. It can then prove nothing. Its gate cannot be satisfied,
changed or destroyed any more, so remove the gate from the DBA account too and set up a new one.
