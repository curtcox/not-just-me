# SubEtha's price generator, vendored

An unmodified copy of `pricing/src/generate.ts` from [subetha](https://github.com/curtcox/subetha)
at commit `a31a969`, so that prices here come from the same generator and the same margin checks
(PRINCIPLES.md §4.1.6). `npm run pricing` uses `generatePrices` and `ceilingWarnings`.

**Do not edit it here.** Change it in subetha, copy it again, and update this table;
`scripts/generate-prices.test.js` checks the hash.

| File | SHA-256 |
|------|---------|
| generate.ts | `cbe02d3646e95b4f27f979a34d211770a45e2a5b823041b09d1a50a456af6225` |
