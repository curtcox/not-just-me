#!/usr/bin/env node
/**
 * Generates the price list from pricing/costs.yaml with SubEtha's generator (vendor/subetha-pricing,
 * ^generated-prices, PRINCIPLES.md §4.2.3): pricing/generated/prices.js, which the Worker imports, and
 * report.md. It fails when a margin is below the floor and warns when one is above the ceiling.
 *
 *   node scripts/generate-prices.mjs          write the files
 *   node scripts/generate-prices.mjs --check  fail if they are stale
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parse } from 'yaml';
import { ceilingWarnings, generatePrices } from '../vendor/subetha-pricing/generate.ts';

const at = (name) => new URL(`../pricing/${name}`, import.meta.url);

/** The two inputs, parsed. */
export const readCosts = () => ({ costs: parse(readFileSync(at('costs.yaml'), 'utf8')), fixed: parse(readFileSync(at('fixed-costs.yaml'), 'utf8')) });

/**
 * The published price table. Prices are whole micro-dollars, rounded up, and each margin is worked
 * out again from the rounded price; costs stay in nano-dollars.
 */
export function priceTable(costs, fixed) {
  const table = generatePrices(costs);
  const skus = Object.fromEntries(Object.entries(table.skus).map(([id, s]) => {
    const price = Math.ceil(s.price_nanos.standard / 1000);
    const kept = price * 1000 * table.kept_factor;
    return [id, { description: s.description, unit: s.unit, charge: s.charge, price_microdollars: price, cost_nanodollars: s.cost_nanos, components_nanodollars: s.components_nanos, margin: Math.round(((kept - s.cost_nanos) / kept) * 1e4) / 1e4 }];
  }));
  return {
    version: table.version, operator: table.operator, platform: table.platform, generated_from: table.generated_from,
    min_margin: table.min_margin, max_margin: costs.policy.max_margin, kept_factor: table.kept_factor, skus,
    fixed_costs_monthly_microdollars: Object.fromEntries(Object.entries(fixed.monthly).map(([k, v]) => [k, Math.round(v * 1e6)])),
  };
}

const usd = (micro) => `$${(micro / 1e6).toFixed(8).replace(/0+$/, '').replace(/\.$/, '')}`;

/** The report people read. */
export function report(table) {
  const fixed = Object.entries(table.fixed_costs_monthly_microdollars);
  const total = fixed.reduce((n, [, v]) => n + v, 0);
  const year = table.skus.secret_year;
  const earned = year.price_microdollars * table.kept_factor - year.cost_nanodollars / 1000;
  return `# Prices and margins

Generated from \`pricing/costs.yaml\` by \`npm run pricing\`. Do not edit. Operator: ${table.operator}.
Platform: ${table.platform}. The margin is on the ${table.kept_factor * 100}% of revenue kept after refunds and
disputes; every price must leave at least ${table.min_margin * 100}%, and should leave at most ${table.max_margin * 100}%.

| What | Unit | Cost | Price | Margin |
|------|------|-----:|------:|-------:|
${Object.values(table.skus).map((s) => `| ${s.description} | ${s.unit} | ${usd(s.cost_nanodollars / 1000)} | ${usd(s.price_microdollars)} | ${(s.margin * 100).toFixed(1)}% |`).join('\n')}

## Fixed costs

| Each month | USD |
|------------|----:|
${fixed.map(([k, v]) => `| ${k.replaceAll('_', ' ')} | $${(v / 1e6).toFixed(2)} |`).join('\n')}
| **Total** | **$${(total / 1e6).toFixed(2)}** |

There is no top-up fee: tally adds what the card costs, at cost. Margin covers the fixed costs
(decision P14). On secrets alone, that takes **${Math.ceil((total * 12) / earned).toLocaleString('en-US')} paid secrets**; until then the owner
pays the difference.
`;
}

/** The files this writes, by name, with the table and any margins above the ceiling. */
export function generated() {
  const { costs, fixed } = readCosts();
  const table = priceTable(costs, fixed);
  return {
    table,
    warnings: ceilingWarnings(generatePrices(costs), costs),
    files: {
      'generated/prices.js': `// Generated from pricing/costs.yaml by \`npm run pricing\`. Do not edit.\nexport const PRICE_TABLE = ${JSON.stringify(table, null, 2)};\n`,
      'generated/report.md': report(table),
    },
  };
}

/** The names of the generated files that differ from what is checked in. */
export function staleFiles(files) {
  return Object.keys(files).filter((name) => {
    try {
      return readFileSync(at(name), 'utf8') !== files[name];
    } catch {
      return true;
    }
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const { files, warnings } = generated();
  const prefix = process.env.GITHUB_ACTIONS ? '::warning title=Margin above the ceiling::' : 'warning: ';
  for (const w of warnings) console.log(`${prefix}${w.sku} keeps ${(w.keptMargin * 100).toFixed(1)}%, above ${w.maxMargin * 100}%: lower it, or give a ceiling_reason in pricing/costs.yaml (PRINCIPLES.md §4.2.2)`);
  const stale = staleFiles(files);
  if (process.argv.includes('--check') && stale.length) {
    console.error(`Stale: ${stale.join(', ')} in pricing/. Run npm run pricing.`);
    process.exit(1);
  }
  for (const name of stale) writeFileSync(at(name), files[name]);
  console.log('✓ prices match pricing/costs.yaml');
}
