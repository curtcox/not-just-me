#!/usr/bin/env node
/**
 * Compares a month's usage with Cloudflare's invoices, to find costs that pricing/costs.yaml gets
 * wrong (^refunds-disputes, PRINCIPLES.md §4.1.7; docs/ops/runbooks.md §9). It uses SubEtha's reconciler
 * (vendor/subetha-pricing) and changes nothing: edit costs.yaml by hand, then run `npm run pricing`.
 *
 *   npm run pricing:reconcile -- --usage usage.json --invoice vault.csv --invoice witness.csv
 *
 * usage.json is the answer of GET /api/v1/operator/usage?month=YYYY-MM. An invoice is a CSV with a
 * description (or category) column and an amount (or usd, cost, total) column.
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { generatePrices } from '../vendor/subetha-pricing/generate.ts';
import { parseInvoiceCsv, reconcileInvoices, renderReconcileReport } from '../vendor/subetha-pricing/reconcile.ts';
import { readCosts } from './generate-prices.mjs';

const { values } = parseArgs({ options: { usage: { type: 'string' }, invoice: { type: 'string', multiple: true } } });
if (!values.usage || !values.invoice?.length) {
  console.error('usage: npm run pricing:reconcile -- --usage usage.json --invoice file.csv [--invoice file.csv]');
  process.exit(2);
}
const { costs } = readCosts();
const lines = values.invoice.flatMap((file) => parseInvoiceCsv(readFileSync(file, 'utf8'), 'cloudflare'));
console.log(renderReconcileReport(reconcileInvoices(costs, generatePrices(costs), JSON.parse(readFileSync(values.usage, 'utf8')), lines)));
