# Internal security review log

The owner's own review before the family launch (STATUS FL2). The external review is PL5. Its
reviewers start from this log and from [`../threat-model.md`](../threat-model.md).

**Phase 6 exit:** no open item rated high.

**How to add an item:** give it the next `N` number, a severity and a status. Severity is what
happens if it goes wrong:

- **High**: someone uses or sees a secret without its procedure, or a secret is lost.
- **Medium**: the same, but only together with a second failure, such as a compromised server *and*
  a careless approver.
- **Low**: everything else worth writing down.

Status is *open*, *fixed* (with the commit, and the test that checks it), or *accepted* (with the
reason). Incidents (runbooks §5) are logged here too.

## Summary

| Severity | Open | Fixed | Accepted |
|----------|------|-------|----------|
| High | 0 | 2 | 0 |
| Medium | 1 | 3 | 2 |
| Low | 1 | 2 | 5 |

## Items

### N1. A vault that kept sealed nonces could ask for a second signature with them

**Medium · open, for PL5.** spec/inplace.md §3. Each signer's FROST nonces are sealed to its own key
and kept by the vault between rounds. The vault deletes the sealed copy once used. A compromised
vault could keep it and ask the signer to sign a second message with the same nonces, which would
leak that signer's share. The client refuses to sign twice with one sealed copy, but it remembers
that only in the browser's storage, so a signer on a new device or with cleared storage would not
know.

One share is not enough on its own (D2), so this needs a compromised vault and a second leaked
share. Possible fixes for PL5: have the vault sign a statement that it deleted the nonces; or bind
each nonce pair to the message with a commitment the signer checks.

### N2. A contributor to a generated key can bias its public key

**Medium · accepted.** spec/inplace.md §4. A contributor who waits to see the others' commitments
can choose among public keys, but cannot choose the key or learn it. This is the known bias of
Pedersen's key generation, and it does not weaken Schnorr or ECIES keys (Gennaro et al., 2007).

### N3. A decrypt request that names no document is opaque to approvers

**Medium · fixed** (this commit; the app's request page). A decrypt request carries only the
ciphertext's ephemeral point. With a document, the vault checks that the point is that document's,
and approvers see that one document is opened. Without one, approvers cannot tell what they are
decrypting. The request page now warns them to approve only if they know what is being opened.

### N4. A message to sign that is not text could be shown misleadingly

**Medium · fixed** (this commit; the app's request page). The message was decoded as UTF-8 with
replacement characters, so binary bytes, control characters or right-to-left overrides could make
two different messages look alike. A message that is not plain text is now shown as hex, with a
warning.

### N5. Changes involving a time witness or an anchor recover the value in a browser

**Medium · accepted, until L2 is finished.** spec/sharing.md §6. Re-sharing keeps the value hidden
for changes among people. The time witness and anchors cannot contribute to a re-sharing yet, so a
change to a procedure that names them recovers the value in the proposer's browser for a moment, to
deal it again. The app says so before the change is proposed. It needs the change's full approvals,
so it is no weaker than a reveal.

### N6. The vault key and the witness key could not be rotated without stranding secrets

**High · fixed** (vault: commit 074e388, `src/vault/vault-key-flow.test.js`; witness: this commit,
`witness/src/record.test.js`). A server key that may have leaked must be replaceable. Replacing
either key stranded every share wrapped to the old one. Both now keep a *previous* key during a
rotation (runbooks §4). The vault re-wraps its shares as they are used.

### N7. Anyone could sign up and create secrets

**High · fixed** (commit 074e388; this commit adds `closed`; `src/vault/signup.test.js`). An open
service during a family launch, paid by the owner (P7), invites abuse, and lets a stranger create
secrets that look like the family's. With `SIGNUP=invite`, only founders and invited people create
secrets. `SIGNUP=closed` stops all new secrets during an incident.

### N8. Nobody could see a secret's audit chain, so a rewritten history went unnoticed

**Medium · fixed** (this commit; the app's Activity section). The vault keeps a hash chain of
everything done with each secret, but the app never showed it, so the property that a rewritten
history is detected was not used. The Activity section now checks the chain in the browser and
remembers the latest entry, and warns when the chain does not check out or no longer extends what
the browser saw.

### N9. Request body limits counted characters and read whole chunked bodies

**Low · fixed** (this commit; `src/router.test.js`). The limit compared the number of UTF-16
characters, not bytes, and a body with no `content-length` was read in full before it was measured.
It is now counted in bytes as it arrives.

### N10. The approver relies on the vault to match a document to its ciphertext

**Low · open.** A decrypt request names a document by id, and the vault checks that the request's
target is that document's point. A compromised vault could show one document's name while asking to
decrypt another's key. The client could check the match itself from the documents list. Since only
the requester sees the content key, this needs a compromised vault and a requester the approvers
should not trust.

### N11. Dealt and imported keys were held whole for a moment

**Low · accepted, by design.** spec/inplace.md §4. Dealing a key on the owner's device means that
device held it while dealing. Importing a key means whoever held it before may still have it. The
app offers generated keys, which no device ever holds, and explains the difference.

### N12. Browser storage holds request keys and the signing guard

**Low · accepted.** Each request's ephemeral key is kept in IndexedDB until the request is done. A
script running in the app's origin could read it. The content security policy allows scripts only
from the site itself and devicebasedauth.org, and there are no third-party scripts, analytics or
inline scripts other than the hashed import map.

### N13. Logs and errors

**Low · fixed** (phase 5, `src/vault/in-place-flow.test.js`). The instrumented tests search every
request, response, record, R2 object and log line for the key, the content key and the document's
text, in several encodings, and find none.

### N14. A duress answer can be suspected from its hold

**Low · accepted** (spec/requests.md §8). A duress answer adds a 24-hour wait the procedure does not
have, and a stop names who stopped it. A coercer who knows the procedure may suspect a duress
answer, but cannot get the secret sooner. Hiding the hold would mean faking a release, which would
fail visibly.

### N15. Approval PINs are short

**Low · accepted** (PL3). PINs are 4 to 8 digits, so their PBKDF2 hashes could be searched by someone
holding the person's record (the operator, or a stolen Durable Object). That would tell them which
PIN is the duress one, not give them an approval: approving also needs the person's DBA device and
their authenticator. Online guessing is limited to five tries per 15 minutes.

### N16. Notices to the native apps are readable by Google and Apple

**Low · accepted** (STATUS M1, src/vault/native-push.js). Web Push notices are encrypted to the
browser. Notices to the apps go through FCM (and APNs for iOS) as ordinary notifications, so Google
and Apple can read their text: who asks, and which secret's label. Never a purpose, a value or a
link that works without signing in. Encrypting them would need a notification service extension on
iOS and a data-only message on Android, which can be added later if labels prove sensitive.

## Incidents

None.
