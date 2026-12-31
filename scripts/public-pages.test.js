/**
 * The public pages on notjustme.us (task PL2) say what the code does: prices, where money is kept,
 * change waits and duress hold come from the same constants the vault uses.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MICRO, PRICES } from '../src/vault/billing.js';
import { topupUrl } from '../src/vault/tally.js';
import { requiredWaitDays } from '../packages/core/src/changes.js';
import { HANDOFF_WAITS } from '../src/vault/handoff.js';
import { DURESS_HOLD_MS } from '../src/vault/duress.js';

const PAGES = ['pricing', 'terms', 'privacy', 'help', 'changes', 'limits'];
const page = (name) => readFileSync(new URL(`../frontend/${name}.html`, import.meta.url), 'utf8');

/** Formats micro-dollars the way the pages do: cents when whole, else as many digits as needed. */
function dollars(micro) {
  const value = micro / MICRO;
  return `$${Number.isInteger(value * 100) ? value.toFixed(2) : String(value)}`;
}

describe('public pages', () => {
  it('each page links every other page and the app', () => {
    for (const name of PAGES) {
      const html = page(name);
      expect(html, name).toMatch(/<title>[^<]+<\/title>/);
      for (const other of PAGES) expect(html, `${name} links ${other}`).toContain(`href="/${other}"`);
      expect(html, name).toContain('href="/app/"');
    }
    const index = readFileSync(new URL('../frontend/index.html', import.meta.url), 'utf8');
    for (const other of PAGES) expect(index, `index links ${other}`).toContain(`href="/${other}"`);
  });

  it('pricing shows every price, and only the prices the vault charges', () => {
    const html = page('pricing');
    const shown = Object.fromEntries([...html.matchAll(/data-price="(\w+)">([^<]+)</g)].map((m) => [m[1], m[2]]));
    expect(Object.keys(shown).sort()).toEqual(Object.keys(PRICES).sort());
    for (const [key, micro] of Object.entries(PRICES)) expect(shown[key], key).toBe(dollars(micro));
    expect(html).toContain(`href="${topupUrl({})}"`);
  });

  it('the published change waits are the ones the vault applies', () => {
    const html = page('changes');
    expect(html).toContain(`waits\n        <strong>${requiredWaitDays({ class: 'weakening', removed_people: [] })} days</strong>`);
    expect(html).toContain(`waits <strong>${requiredWaitDays({ class: 'weakening', removed_people: ['x'] })} days</strong>`);
    expect(html).toContain(`waits ${HANDOFF_WAITS.weakening_days} days`);
  });

  it('the duress hold described is the one applied', () => {
    expect(DURESS_HOLD_MS).toBe(24 * 3600 * 1000);
    expect(page('help')).toContain('held for a day');
  });

  it('terms and privacy name the operator, how to reach it and when they took effect', () => {
    for (const name of ['terms', 'privacy']) {
      expect(page(name)).toContain('CONCURRENT VIRTUAL ENTERPRISES LLC');
      expect(page(name)).toContain('mailto:');
      expect(page(name)).toMatch(/Effective date: \w+ \d{1,2}, \d{4}/);
    }
  });
});
