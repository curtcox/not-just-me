# SubEtha's price generator and invoice reconciler, vendored

Unmodified copies of two files of `pricing/src/` from [subetha](https://github.com/curtcox/subetha)
(`generate.ts` at commit `a31a969`, `reconcile.ts` at `0969225`), so that prices here come from the same generator and the same margin checks
(PRINCIPLES.md §4.1.6). `npm run pricing` uses the first, `npm run pricing:reconcile` the second.

**Do not edit them here.** Change them in subetha, copy them again, and update this table;
`scripts/generate-prices.test.js` checks the hashes.

| File | SHA-256 |
|------|---------|
| reconcile.ts | `267b78927369223f59a9d980210acf03a9fb895afd996861d6e4f25a96083317` |
| generate.ts | `cbe02d3646e95b4f27f979a34d211770a45e2a5b823041b09d1a50a456af6225` |
