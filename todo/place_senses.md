# Camera and microphone checks at a place anchor

Proposed for `^place-senses-plan`. The owner decides the capture and retention policy in
`^place-senses-decide` before implementation. The trust assumptions are in the
[threat model](../docs/threat-model.md#8-camera-and-microphone-anchors).

## What an anchor can attest

| Evidence | Claim a verifier may rely on |
|---|---|
| `witnessed` | The anchor's recent code reached a signed-in device. See [spec/anchors.md](../spec/anchors.md). |
| `sensed` | The paired anchor's camera and microphone observed a fresh challenge response from a device authenticated for this request. |
| Optional local recognition | A consented comparison matched the enrolled subject at a measured operating point. This signal cannot meet a requirement by itself. |
| Independent person confirmation | An authorized confirmer recognizes the subject using a named method and explicitly confirms their identity for this request. This is a separate condition. |

`sensed` is stronger evidence than `witnessed`. It makes a forwarded code insufficient and still
depends on the anchor, its installation and its capture path. A live relay can carry the signals.
The anchor's registered place is an installation claim. The check does not measure a distance or
prove the physical location of a person. A stronger requirement must reject weaker results.

## First slice: device challenge

1. Someone at the paired anchor starts a check and selects the pending request. The phone shows
   the place and what the check will share. Both screens offer cancel. A light and sound announce
   capture before the sensors open, and the light stays on until both stop.
2. The anchor issues a fresh, short-lived, single-use challenge for that anchor, subject and exact
   request. The signed-in phone responds using its existing DBA device statement. It shows the
   signed response as a code and plays the challenge's short audio signal. Use the sound as a
   machine-readable signal and keep the human capture indicator distinct.
3. The anchor must observe both signals in the same session. Verify the signature, enrolled
   phone identity, purpose, request binding, anchor ID, expiry and unused challenge. Close the
   sensors on success, refusal, timeout, cancellation, permission loss or loss of foreground.
   A retry starts a fresh challenge. No secret, share or key is needed for a standalone proof.
4. Keep results scoped to the agreed purpose. Any proof for a relying service identifies the
   service, its requested action, a service-scoped place label, method, strength and expiry.
   Reuse the existing DBA statement mechanism. Specify and test the transport with DBA in
   `^place-proof` once its webhook gate can carry signed evidence.

## Capture and retention for owner review

- Leave the sensors off until a person at the anchor initiates a specific check. Display why they
  will open, what leaves the device and how to stop. A remote request can only show a pending check.
- Frame the interaction at the anchor and process it locally in memory. Discard frames, samples,
  derived media and per-attempt scores at the end of the session. Exclude them from network calls,
  diagnostics, logs, backups and crash reports. Show the proof fields before the phone agrees to send.
- Ask people nearby to move out of frame and microphone range before starting. Cancel when a visitor
  or child cannot consent or avoid capture. Offer a non-recording path. Have the owner obtain a
  jurisdiction-specific review of recording, biometric enrollment, and consent before a pilot.
- Recognition is a later opt-in. Enroll one named person for a specific anchor with explicit consent,
  keep their protected template on that anchor, and let them remove it and withdraw consent. No
  background matching, cross-anchor identity search, remote copy or shared template store.

## Failure, recovery and acceptance

- A photo or prerecorded audio should fail a fresh challenge. A live relay, a convincing generated
  response, or manipulated sensor input can still produce misleading observations. Check challenge
  binding and local capture integrity, and keep independent person confirmation available when the
  relying policy requires it. [NIST identity proofing guidance](https://pages.nist.gov/800-63-4/sp800-63a/ial-general/)
  describes presentation and injection risks.
- A moved, stolen or compromised anchor can attest from the wrong place. Give the owner a way to
  suspend or unpair it, reject future checks from it, and review recent proof issuance. Re-enrollment
  at a place requires the normal owner-controlled process. Avoid collecting GPS to compensate.
- Bad light, noise, disability, permission loss, unavailable sensors and recognition mismatches must
  end the check with a clear explanation. Offer retry and any independent route already authorized
  by the procedure or relying service. Never treat cancellation or failure as a weaker success.
- Before enabling a pilot, verify sensor shutdown and absence of raw media in storage and telemetry.
  Exercise old recordings, session swaps, repeat uses, wrong devices, anchor revocation and truncated
  checks. Measure genuine acceptance, false acceptance and failure to acquire across supported devices
  and realistic room conditions. A recognition pilot also needs independently measured error rates,
  evaluation of spoof resistance and owner-approved thresholds. Treat voice recognition as research
  only for this design because NIST prohibits it for its digital authentication profile.
  [NIST authenticator guidance](https://pages.nist.gov/800-63-4/sp800-63b/authenticators/)
