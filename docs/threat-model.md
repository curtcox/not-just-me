# Threat model

task S7. This expands master plan §4. Requirement, tension and decision IDs are defined in
[`requirements.md`](requirements.md) and [`../status/decisions.md`](../status/decisions.md). The
owner reviews this document before phase 1 closes. It changes whenever a design choice moves a row.

## 1. What is being protected

| Asset | Why it matters | Loss is |
|-------|----------------|---------|
| A secret's value or key | It is the whole point | **Disclosure**, which cannot be revoked (T7) |
| The ability to use a secret | Custodians must be able to reach it when the procedure is met (R9.1) | **Denial**. It is final for non-transferable paths (D8). |
| Procedures and their history | They say what it takes. Silently weakening one is as bad as disclosure. | Integrity |
| Who is a custodian, of what | Existence and relationships are private (R1.9) | Privacy |
| Places, habits, approval times | They tell a coercer where and when to act (T8, T11) | Privacy and safety |

## 2. Parties and what each holds

| Party | Holds | Trusted for |
|-------|-------|-------------|
| Approver device | Its own leaf private keys, ideally non-extractable, and its DBA device key | Releasing its leaf only after its owner's own gates and consent |
| Requester device | An ephemeral key per request. After a reveal it briefly holds the data key and the plaintext. | Showing the value to its owner, re-keying, then wiping |
| Vault Worker (notjustme.us, Cloudflare account A) | Ciphertexts, wrapped leaf shares, its own **policy share**, procedures, requests, the audit chain | Availability, notice delivery, and refusing its share when policy fails. **Not** trusted with confidentiality. |
| Time witness (Cloudflare account B) | Its **time share** per secret, its signing and wrapping keys | Telling the time honestly and refusing its share outside the window (T6) |
| Place anchor | Its **place share** for each secret that uses it | Refusing its share without a proximity proof |
| devicebasedauth.org | Accounts, device credentials, revocation | Saying which device belongs to which person. It holds **no shares**. |
| SubEtha (subetha.us) | Problem reports a person chose to send, sealed to the owner's key ([`problem-reports.md`](problem-reports.md)) | Carrying them. It cannot open one, and **a report holds no secret, name, circle, procedure or vault answer**. |
| Cloudflare, GitHub, app stores | Hosting, code, distribution | Delivering the code we published. Supply chain: see §6. |

## 3. Attackers

| ID | Attacker | Capabilities assumed |
|----|----------|----------------------|
| A1 | Outsider | Network access, phishing, stolen or found devices, floods of requests |
| A2 | One custodian acting alone | Full control of their own devices and accounts, social engineering of the others |
| A3 | Coercer | Physical presence with one or more custodians. Can demand approvals. |
| A4 | Vault operator or insider | Full control of account A: code, storage, logs, DNS for notjustme.us |
| A5 | Witness operator | Full control of account B |
| A6 | DBA compromise | Can issue credentials for any device to any account |
| A7 | Platform account compromise | Takes over a custodian's Apple or Google account, so synced passkeys and email |
| A8 | Supply chain | Malicious dependency, CI, or app-store build |

## 4. Single compromises (R8.2)

The design goal: **no single row is enough to use a secret.** "Missing" lists what the attacker
still needs.

| Compromised | Gets | Still missing | Residual risk |
|-------------|------|---------------|---------------|
| A1 with one stolen device | The device. Its leaf only if the owner's gates are also beaten. | Every other leaf, both witness shares | The device owner disables it at once (R6.7) |
| A2, one custodian | Their own leaves | The others' leaves, witness shares | Can lock others out by strengthening, so P4 limits it to their own part and the satisfiability check refuses dead ends (T4) |
| A3, coercer with one custodian | That custodian's approval | The others. Co-presence procedures put everyone in one room (T11). | Duress answers (P6). Dependency warnings show co-presence. |
| A4, vault operator | Policy share, wrapped shares, metadata | Person leaves, time share | **Metadata** (R1.9 holds only against other users). Can deny service: see §5. |
| A5, witness operator | Time share | Policy share, person leaves | Can deny service, or lie about time, which only defeats the time requirement |
| A6, DBA | Fake device credentials for any person | Leaf private keys, which DBA never had. A fake device holds no share. | A fake device cannot approve, but a transfer (R6.5) to a fake device must not be possible on DBA's word alone: transfers need the delay, announcement and qualified re-share |
| A7, platform account | Synced passkeys, so a PRF-derived leaf key for **backup-eligible** credentials | The other leaves | That is why synced passkeys are labelled transferable and cannot back non-transferable bindings (§3.4 of the plan) |
| A8, supply chain | Code running on devices or servers | One malicious client can exfiltrate what that client sees | The biggest residual risk: §6 |

**Two-party combinations** are out of scope for "no single compromise", but the app makes them
visible: the dependency warnings (R8.3) show when two requirements share a device, an account, a
network or a room.

## 5. Denial (losing access)

| Cause | Mitigation |
|-------|-----------|
| Witness down (T6) | Health checks, and procedures may name alternative witnesses in an `any` node. The break-glass path (D8) uses a different witness. |
| Vault down or gone (R9.2) | Phase 7 open question: an export of wrapped shares and ciphertexts that custodians keep, so a re-implementation (R8.7) can run the protocol without notjustme.us |
| A custodian strengthens maliciously (T4) | P4: only their own part, a satisfiability check, and the audit chain shows it |
| Flooding requests (R8.6) | Rate limits per requester and secret. A refused request changes no state that could lock anyone out. |
| Balance runs out (T14) | P7: never destroys a secret, never lets a request through |
| Device loss | Transferable bindings re-share after a delay. Non-transferable ones are final by design and consent (D8). |
| Browser evicts storage | Leaf keys come from authenticators (PRF), not IndexedDB, and the app warns about evictable paths |

## 6. Code integrity (A8)

A client that sees a share or a plaintext can leak it. The vault's server cannot read secrets, but
it **serves the web client**, so a malicious vault operator (A4) could ship a malicious client.
This is the most important weakness of a web-first design. Mitigations, in order of arrival:

1. Reproducible builds and published hashes of every frontend release (phase 2), with
   Subresource Integrity on every script.
2. The audit chain records the client version that produced each statement (phase 2).
3. A release-pinning option: custodians' clients refuse to act when the served frontend's hash is
   not one of the published releases (phase 4), checked by a small, rarely changing loader.
4. The native apps (phase 8) ship code through the app stores, signed and reviewable. That gives
   custodians who want it a client the vault operator cannot change silently.
5. The external review (phase 7) covers the build and release path, not only the crypto.

## 7. Out of scope

- An attacker who controls *all* custodians, or enough of them to satisfy a procedure. That is a
  legitimate use, by definition.
- Malware on the requester's device during a reveal. The value is shown there (T7).
- Side channels on custodians' devices beyond what the platform protects.
- Legal compulsion of custodians. Compulsion of the operator yields nothing readable (R10.8).

## 8. Camera and microphone anchors

Built by the rules in the [camera and microphone plan](../todo/place_senses.md), and off everywhere but
local development until the owner runs a pilot (spec/anchors.md §5).
The anchor is trusted to use its own sensors, stay installed at its registered place, and limit
capture to a locally started check. A `sensed` result attests to its observations of a fresh,
request-bound device response. Human recognition and approval remain independent conditions.

| Risk | Design response and residual risk |
|------|-----------------------------------|
| Old photo or recording | Check a fresh, single-use challenge tied to the exact request. |
| Live relay, deepfake or manipulated capture | Local checks raise the cost of replay. A live relay or compromised capture path may still give a misleading result. |
| Stolen or moved anchor | A valid signature can come from the wrong place. Support suspension, unpairing and controlled re-enrollment. |
| Visitor or child nearby | Capture starts locally with an indicator. Cancel when someone cannot avoid capture or give consent. Keep raw samples local and ephemeral. |
| A service relies on a proof of place | The evidence names the requester's phone, a place id and a strength that is never `high`. It rests on the vault and the anchor (spec/anchors.md §6). A vault that lies can forge it, as it can forge the approval it comes with. |
| Recognition or sensor failure | Refuse the check. Offer a different path only when the procedure already permits it. |
