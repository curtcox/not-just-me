# Store forms (task M2)

The answers App Store Connect and Play Console ask for, drawn from what the code does. Check each
against the privacy page (`frontend/privacy.html`) and the code before submitting: if they
disagree, the code is right and the forms and the page change together.

## Data the app collects

"Linked to the person" throughout: every record belongs to a DBA account. Nothing is used for
tracking, advertising or analytics, and nothing is sold.

| Data | Apple category | Google category | Why | Optional |
|------|----------------|-----------------|-----|----------|
| The name a person gives | Contact Info, Name | Personal info, Name | Shown to the people they guard secrets with | No |
| DBA account and device ids | Identifiers, User ID | Personal info, User IDs | Who approves, from which device | No |
| Secret labels, procedures, requests and their purposes | User Content, Other User Content | App activity, Other user-generated content | Running each procedure | No |
| Location, when a procedure needs the person at a place | Location, Precise Location | Location, Precise location | Weak place evidence (spec/anchors.md) | Yes: only for such procedures, and only when asked |
| FCM registration token | Identifiers, Device ID | Device or other IDs | Notices | Yes |
| Balance in tally and spending history | Purchases, Purchase History | Financial info, Purchase history | Charging for secrets and notices | Yes. Balance is bought on the web, never in the app |

Bluetooth and NFC are used only to pass an anchor's on-screen codes between devices at a place
(spec/anchors.md §2), never to find where someone is: Android's Bluetooth scan is declared
`neverForLocation`. Nothing they carry is stored apart from the presence statement the person
confirms.

Problem reports are off in the native apps ([`docs/problem-reports.md`](../problem-reports.md)). Turning
them on there would change the answer on diagnostics below.

Not collected: contacts, photos, health, browsing history, search history, diagnostics or crash
data, and audio. Secrets themselves never reach the vault in readable form (D2), and documents are
encrypted before upload. Neither counts as data the app collects, since nobody but their
custodians can read them.

**Google's other questions:**
- Data is encrypted in transit: yes (HTTPS only).
- People can ask for their data to be deleted: yes, in the app (home screen, "Delete your
  account"), and on the web.
- Data shared with third parties: no. Cloudflare, devicebasedauth.org, tally and Google Firebase
  act as service providers, which Google's form does not count as sharing.

**Apple's questions:**
- Tracking: no.
- Account deletion: in the app (App Store Review Guideline 5.1.1(v)). Deletion waits until the
  person has left or destroyed each secret they are in, so that nobody else loses a secret; the app
  lists those secrets. Say so in the review notes.

## Encryption (export compliance)

Apple asks whether the app uses encryption, and both stores ask about export rules. The facts:

- It uses **only standard algorithms**, from public libraries: HPKE (RFC 9180) with P-256,
  HKDF-SHA256 and AES-256-GCM; Ed25519 (FROST, RFC 9591); ECDSA P-256; SHA-256; PBKDF2; and TLS
  through the operating system.
- Their purpose is **protecting the user's own data and authenticating**, not offering encryption as
  a service to others.
- Its source is public.

These usually make it a mass-market item under the US Export Administration Regulations (5D992.c),
with no licence needed for most countries. This is not legal advice: the owner confirms the
classification, and whether an annual self-classification report to BIS is required, before the
first submission. Then set `ITSAppUsesNonExemptEncryption` in the iOS app's `Info.plist` to match,
so App Store Connect stops asking for every build.

## Content rating

No user-to-user chat, no user-generated content shown to strangers, no gambling, violence or
mature content: the lowest rating in both stores. Custodians see each other's names, labels and
purposes, but only within a secret they were invited to.

## Screenshots

`npm run screenshots` (with `PW_CHROMIUM_PATH` set as for the browser tests) writes, to
`_screenshots/`:

| Folder | Size | For |
|--------|------|-----|
| `iphone-6.9` | 1320 × 2868 | App Store, iPhone 6.9" |
| `ipad-13` | 2064 × 2752 | App Store, iPad 13" |
| `android-phone` | 1080 × 1920 | Play Store, phone |

They come from the real app in a stand-in native shell (`mobile/screenshots/store.spec.js`), with
made-up names and values.

## Review notes

The demo account and how to sign in are in [`store-review.md`](store-review.md). Also tell reviewers:
balance is bought on the web, never in the app, and the app does not link to buying it (Apple 3.1.1,
3.1.3; Google Play Payments policy).
