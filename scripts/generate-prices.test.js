// Prices come from pricing/costs.yaml through SubEtha's generator, inside the margin band
// (^generated-prices, ^sku-ceiling, PRINCIPLES.md §4.2).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ceilingWarnings, generatePrices } from '../vendor/subetha-pricing/generate.ts';
import { parseInvoiceCsv, reconcileInvoices } from '../vendor/subetha-pricing/reconcile.ts';
import { generated, priceTable, readCosts, staleFiles } from './generate-prices.mjs';

describe('generated prices', () => {
  it('are up to date with pricing/costs.yaml (run npm run pricing)', () => {
    expect(staleFiles(generated().files)).toEqual([]);
  });

  it('keep at least 15% and at most 50% of kept revenue, in whole micro-dollars', () => {
    const { table, warnings } = generated();
    expect(table).toMatchObject({ operator: 'notjustme.us', kept_factor: 0.92, min_margin: 0.15, max_margin: 0.5 });
    for (const [id, sku] of Object.entries(table.skus)) {
      expect(Number.isSafeInteger(sku.price_microdollars) && sku.price_microdollars > 0, id).toBe(true);
      const kept = sku.price_microdollars * 1000 * 0.92;
      expect((kept - sku.cost_nanodollars) / kept, id).toBeCloseTo(sku.margin, 4);
      expect(sku.margin, id).toBeGreaterThanOrEqual(0.15);
      expect(sku.margin, id).toBeLessThanOrEqual(0.5);
    }
    expect(warnings).toEqual([]);
  });

  it('leave room for what tally adds to each charge, 0.21% of it (tally PLAN §7)', () => {
    for (const [id, sku] of Object.entries(generated().table.skus)) {
      const kept = sku.price_microdollars * 1000 * 0.92;
      expect((kept - sku.cost_nanodollars - sku.price_microdollars * 2.1) / kept, id).toBeGreaterThanOrEqual(0.15);
    }
  });

  it('refuse a price below the floor, and warn about one above the ceiling without a reason', () => {
    const { costs, fixed } = readCosts();
    const withNotice = (change) => ({ ...costs, skus: { ...costs.skus, notice: { ...costs.skus.notice, ...change } } });
    expect(() => priceTable(withNotice({ markup: 0, floor_usd: 0.0000001 }), fixed)).toThrow(/notice@standard: margin/);
    const dear = withNotice({ markup: 9 });
    expect(ceilingWarnings(generatePrices(dear), dear).map((w) => w.sku)).toEqual(['notice']);
    const explained = withNotice({ markup: 9, ceiling_reason: 'abuse deterrent' });
    expect(ceilingWarnings(generatePrices(explained), explained)).toEqual([]);
  });

  it('come from unmodified copies of the generator and the reconciler', () => {
    const vendored = (name) => readFileSync(new URL(`../vendor/subetha-pricing/${name}`, import.meta.url));
    const readme = vendored('README.md').toString();
    for (const name of ['generate.ts', 'reconcile.ts']) expect(readme).toContain(`| ${name} | \`${createHash('sha256').update(vendored(name)).digest('hex')}\``);
  });

  it('are checked against an invoice, line by line', () => {
    const { costs } = readCosts();
    const csv = 'description,amount\nWorkers Paid subscription,5.00\nWorkers Requests,0.12\nDurable Objects Rows Written,13.20\nMystery,0.50\n';
    // A hundred secret-years: 6.60 of rows were expected, and twice that was billed.
    const usage = { from: '2027-01', to: '2027-01', skus: { secret_year: { events: 100, revenue_micros: 17_000_000 } } };
    const result = reconcileInvoices(costs, generatePrices(costs), usage, parseInvoiceCsv(csv, 'cloudflare'));
    expect(result.total_fixed_invoiced_usd).toBe(5);
    expect(result.components.find((c) => c.component === 'worker_request')).toMatchObject({ needs_adjustment: false });
    expect(result.adjustments.find((a) => a.sku === 'secret_year')).toMatchObject({ component: 'do_rows_written', suggested_usd: 0.132 });
    expect(result.unmapped_lines.map((l) => l.category)).toEqual(['Mystery']);
  });
});
