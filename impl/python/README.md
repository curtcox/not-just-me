# A second implementation (Python)

`notjustme_check.py` is an independent implementation of the request evaluator, the request
lifecycle and the audit-chain checker (R8.7, STATUS PL4). It shares no code with `packages/core`,
uses only the Python standard library (3.11 or later, for `zoneinfo` and ISO parsing), and must
reproduce `spec/vectors/evaluate.json`, `requests.json` and `audit.json` exactly.

```bash
npm run test:python
```

To check a secret's audit chain yourself, save the entries from the app's API
(`GET /api/v1/secrets/<id>/audit`) and run:

```bash
python3 impl/python/notjustme_check.py < audit.json
```

When the two implementations disagree on a new vector, the specification decides, and whichever
implementation is wrong is fixed. Neither is the reference for the other.
