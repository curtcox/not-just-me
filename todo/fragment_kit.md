# Requests from the Fragment Kit (task K1–K5)

Requested 2026-12-06 by the Fragment Kit (`Tools-for-pages-with-state-in-URL-fragments`:
`todo/p2pmfa_notjustme_plan.md`, asks V-1…V-5; contract draft in its `docs/contracts.md`,
"Services, Slice C"). **K1–K4 are implemented. See TASKS.md for deployment status.** The owner cancelled K5. The kit's owner accepted its decisions N1–N5 on
2026-12-06. These requests fit D1–D4 and change none of them; anything that would is called
out. Written to be picked up cold.

## Why

Kit apps are static web apps on their own origins (Pages Online first, at
`https://pages.hashbin.page/`). They reach services through DBA's embeddable frame
(`https://devicebasedauth.org/frame/v1.2/`), which signs requests with a device key per app
origin; the app never sees a credential. The kit wants an app to:

1. open a request under a secret's procedure, follow its state, cancel it, and send the user to
   notjustme.us to approve (approvals stay here: they are device-signed statements, D3);
2. make a paid action elsewhere (a HashBin publish, a cronly run) wait for a procedure (kit N2);
3. for apps that opt in, receive a revealed short value once (kit N1).

## Requests

### K1 (V-1): CORS for frame requests

Answer OPTIONS on `/api/v1/*` with an explicit `access-control-allow-headers` list
(`Authorization`, `DPoP`, `DBA-Confirmation`, `Content-Type`, `Idempotency-Key`) and the
allowed methods; expose any cost headers. Today no OPTIONS handler exists, so a DPoP request
from `devicebasedauth.org` fails its preflight. Test from another origin.

### K2 (V-2): show approvers which app asks

A request opened through the frame carries a DBA credential whose enrollment recorded
`requested_by` (the embedding app's origin). Show that origin on the approval screen and in the
audit chain beside the requester and purpose (R3.5), so "Pages Online asks to use X" is never
shown as a bare request. Purpose stays plain text, at most 280 characters.

### K3 (V-3): grant resources `secret:<id>` for `notjustme:request`

The user picks at DBA consent which secrets an app may request. Honour grant resources
`secret:<id>` (and refuse `notjustme:request` for other secrets) in `src/auth.js` and the
request routes. A grant without resources keeps today's meaning.

### K4 (V-4): procedure-only secrets as a DBA `webhook` gate

A secret with no value, only a procedure, whose release means "allow this one action". DBA
calls the vault's webhook with the protected request's digest and gate request id (DBA B20
FK3); the vault opens a request bound to that digest, custodians approve as usual, and the
vault answers DBA allow on `released`, deny on `vetoed`/`denied`/`expired`/`cancelled`. The
vault, the witness and DBA each check independently (D3); DBA's allow alone is still not
enough for anything the vault holds. Check against R2.9 (digest binding) and the change
classifier: attaching or removing such a gate is a strengthening or weakening like any other.

### K5 (V-5, kit N1): embeddable requester frame

A versioned, immutable page (for example `/frame/requester/v1/`) that a kit app embeds to act
as the **requester** for one request, modelled on DBA's `spec/frame.md`: exact embedder
origin from the first message, per-embedder consent naming that origin and that it will see the
value, a fresh `E` per request, collecting released shares, reconstructing with
`packages/core` (still the only implementation), **re-keying immediately**, then posting the
value once to the exact embedder origin and wiping it. Short values only (≤ 4 KiB). Refused on
shared hosts (`github.io` and the like). Marked for rotation as every reveal is (T7, R1.6).
This is the only place a value leaves notjustme.us for another origin; the kit side forbids
storing, logging or putting it in URLs. Owner decision here before building: does revealing
into another origin fit D2/T-items, and with what extra warnings?

## As built

- K1: `preflight()` in `src/router.js`. Responses already send `access-control-allow-origin: *` and the vault
  uses no cookies, so authority still comes only from the DBA credential and DPoP proof.
- K3: `scopedResources()` and `authorize(…, {secret, app})` in `src/auth.js`; `APP_HANDLERS` in
  `src/router.js`; drills only for scoped credentials in `request-open`. A scoped (app) credential cannot
  reach `me`, billing, keys, check-in, consent, duress, documents, audit, statements or release.
- **Remaining gap:** a frame credential for `notjustme:request` *without* resources looks exactly like the
  person's own device, so it keeps every `person` route (account settings, check-in, consent, duress PINs,
  billing) and may open reveals. The kit currently asks for no resources and relies on the owner narrowing
  at DBA consent. **Closed on the kit side (2026-12-06):** the kit now requires each app to list its secrets
  and always asks for `secret:<id>` resources. Any other DBA client that asks for `notjustme:request` without
  resources is still treated as the person's own device.
- K2: the vault reads the signed `requested_by` origin from the verified opening credential (DBA B20 FK5).
  It records the origin in the request view and `request.opened` audit event. The approver screen shows it
  as text beside the requester and purpose.

- K4: procedure-only secrets accept signed, request-bound DBA webhook events and return signed
  terminal decisions. Custodian approvals bind the action digest, and any configured time witness
  checks the same approval evidence independently. See [the setup and protocol](../spec/requests.md#9-procedure-only-dba-gates-k4).

Live acceptance waits for F4/F5, which deploy the vault and register its DBA audience.
