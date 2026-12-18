# Prices and margins

Generated from `pricing/costs.yaml` by `npm run pricing`. Do not edit. Operator: notjustme.us.
Platform: Cloudflare Workers (Workers Paid). The margin is on the 92% of revenue kept after refunds and
disputes; every price must leave at least 15%, and should leave at most 50%.

| What | Unit | Cost | Price | Margin |
|------|------|-----:|------:|-------:|
| Keep one secret for a year | secret-year | $0.0833 | $0.17 | 46.7% |
| Use one secret more than its year covers (another 3,000 changes or 60,000 reads) | block | $0.0822 | $0.17 | 47.4% |
| Send one notice to one browser or phone | notice | $0.00000895 | $0.000019 | 48.8% |
| Send one notice by email | email | $0.00010895 | $0.000219 | 45.9% |
| Keep one megabyte of a document for a year | MB-year | $0.0003743 | $0.000759 | 46.4% |

## Fixed costs

| Each month | USD |
|------------|----:|
| cloudflare vault account | $5.00 |
| cloudflare witness account | $5.00 |
| domain | $0.75 |
| apple developer | $0.00 |
| **Total** | **$10.75** |

There is no top-up fee: tally adds what the card costs, at cost. Margin covers the fixed costs
(decision P14). On secrets alone, that takes **1,765 paid secrets**; until then the owner
pays the difference.
