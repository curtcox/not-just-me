# Your data: the account export

A person can export everything the vault holds about them without the operator (PRINCIPLES §3.1.1).
**Download your data** on the app's home screen saves it as one JSON file; the routes below are what
it calls. Each needs the person's own device credential and costs nothing. An app's credential
(limited to some secrets) cannot use them.

The export is made of the views the person can already read, so it shows nothing more: only their
own locked pieces, and no duress hold they were not told of. Amounts are integer micro-dollars
(1,000,000 = $1). Times are ISO 8601 in UTC, except inside requests and statements, which use Unix
seconds as signed.

| Route | Returns |
|-------|---------|
| `GET /api/v1/me/export` | The index: `format` (`notjustme-export/1`), `exported_at`, `account`, the ids of `secrets`, and the ledger's first page as `billing` |
| `GET /api/v1/me/billing/ledger?after=<seq>` | The next page of the ledger, up to 1,000 entries, oldest first. `next_after` is `null` on the last page |
| `GET /api/v1/me/export/secrets/<id>` | One secret, or `{ id, left: true }` once the person is no longer in it |
| `GET /api/v1/secrets/<id>/documents/<doc>` | A document's content, encrypted as it is stored (base64) |

The saved file is the index with every ledger page joined in `billing.entries` and each id in
`secrets` replaced by that secret.

- **`account`**: the devicebasedauth.org account id, `name`, `keys` (public keys and their devices),
  `subscriptions` (where notices go) and `pins_set`. PINs are kept only as hashes, which are not
  exported.
- **`billing`**: `balance` and `entries`. Each entry has `seq` (from 1, without gaps), `at`, `kind`,
  `ref`, `amount` (negative for a charge) and the `balance` after it: what was left of
  the allowance in tally. Every entry is kept. Money added is on tally's own export, not here.
- **Each secret**: `secret` (label, people, procedure, the person's own locked pieces), `requests`
  (with their answers), `documents` (with `content`, the route to fetch each from) and `audit`, the
  full audit chain, which `impl/python/` can check independently.

`format` changes if a field is removed or changes meaning; new fields may appear without it.
