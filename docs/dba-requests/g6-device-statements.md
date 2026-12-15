# Request to DBA: device-signed statements over a caller's digest (G6)

**Built 2026-12-15** in DBA (task `^g6-statements`; its spec/credential.md §10, SDK v1.8.0), with
the key in the header (`cid`, `jwk`) rather than `kid`. The vault signs every statement with it
(spec/statements.md §2); the fallback below is retired.

Draft for device-based-auth's `status/backlog.md` and a `todo/` plan. It is filed by the owner, who
works on both repositories (task F5). The gap G6 is defined in
[`docs/requirements.md`](../requirements.md) §5.

## Need

Not Just Me checks every approval itself (D3) instead of trusting a DBA "allow". An approval is a
statement that the approver's **own device** signs over one specific request:

```json
{ "typ": "notjustme-approval/1", "aud": "notjustme.us", "request": "<base64url SHA-256 of the request>",
  "answer": "approve", "iat": 1796570000, "jti": "<random>" }
```

The vault verifies the signature offline against the device key in the approver's readable DBA
credential (`cnf`), and checks that the credential is unrevoked through the status list.

Today `dba-device` gate answers are device-signed, but owner, TOTP and circle answers are only DBA's
record, and the browser SDK and CLI have no general way to sign a caller-supplied payload.

## Proposed DBA change

1. **Browser SDK and CLI:** `dba.signStatement({ aud, payload })` returns a compact JWS signed by the
   device key. Its protected header carries `typ: "dba-statement+jwt"` and the credential's `jti`.
   The SDK refuses unless `aud` is one of the credential's audiences, and shows no UI of its own: the
   calling site supplies the context.
2. **`@devicebasedauth/verify`:** `verifyStatement(jws, { credential, audience, maxAgeSeconds })`
   checks the signature, `aud`, `iat` freshness and the credential's status. Conformance vectors are
   added for it.
3. **Optional gates:** a credential's grant may require that a statement for an action be preceded by
   a fresh online decision (TOTP, webhook), with the decision id included in the signed header. This
   lets a relying party check both.

## Why it belongs in DBA

Any relying party that wants evidence it can verify itself, rather than DBA's word, needs this.
P2PMFA's circle approvals can use it too. It keeps DBA's principle: device keys never leave devices,
and DBA holds nothing worth stealing.

## Fallback until it lands

A DPoP proof whose `nonce` is the request digest, sent to a vault endpoint (`htu`) dedicated to that
request. The vault verifies it with the existing `verifyRequest`. It is uglier, but it needs no DBA
change.
