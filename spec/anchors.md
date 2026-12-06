# Anchors: places witnessed by a device kept there

**Draft** (STATUS W2). Built in phase 3.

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

## 3. Release

When everyone `who` names has been seen (`mustBePresent`), the anchor re-wraps its share to the
request's ephemeral key and sends a `notjustme-release/1` statement with holder `place:<anchor>`. The
vault then counts the place condition as met.

## 4. Strength and limits

A code shows that someone saw the anchor's screen in the last minute. It does not show that the person
was in the room. Someone there could read the code to them over the phone. The app therefore says
"seen at", not "present at".

- A vault working with a requester could forge presence statements. The anchor would then release its
  share, but only to the requester's ephemeral key. The other conditions still hold.
- Anyone who takes the anchor and can sign in as its owner holds the place share. That is one share
  among several.
- Later work: Bluetooth round-trip timing where browsers allow it, QR codes, and keeping the anchor
  key behind a platform authenticator.
