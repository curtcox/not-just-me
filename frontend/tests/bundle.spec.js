// The native shells' bundle runs (STATUS M1, spec/native.md §1): served from another origin, as
// Capacitor serves it, it sends every call to the pinned vault origin under its own policy.
import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { readFileSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { bundle } from '../../mobile/bundle.mjs';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

test('the bundled app signs in and makes a hardware key against the pinned vault (M1)', async ({ browser }) => {
  const out = bundle({ origin: 'http://localhost:8790', out: 'test-results/www', build: false, local: true });
  const server = createServer((req, res) => {
    let path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
    if (path.endsWith('/')) path += 'index.html';
    try {
      const file = join(out, path);
      statSync(file);
      res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' });
      res.end(readFileSync(file));
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((done) => server.listen(8793, done));
  try {
    const context = await browser.newContext();
    await context.addInitScript(() => {
      // The shell's Capacitor with a key store whose keys cannot be exported.
      const keys = new Map();
      const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
      window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'ios', Plugins: { NjmKeys: {
        status: async () => ({ available: true, hardware: 'secure-enclave' }),
        async create({ alias }) {
          const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
          keys.set(alias, pair.privateKey);
          return { publicKey: hex(await crypto.subtle.exportKey('raw', pair.publicKey)), hardware: 'secure-enclave' };
        },
      } } };
    });
    const page = await context.newPage();
    const violations = [];
    page.on('console', (m) => /Content Security Policy|Refused/.test(m.text()) && violations.push(m.text()));
    const calls = [];
    page.on('request', (r) => r.url().includes('/api/v1/') && calls.push(new URL(r.url()).origin));
    await page.exposeFunction('njmDevEnroll', async (acct, jwk) => (await (await fetch('http://127.0.0.1:8791/test/enroll', { method: 'POST', body: JSON.stringify({ account: acct, jwk }) })).json()).credential);
    await page.goto('http://localhost:8793/');
    await page.getByLabel('Test account').fill(`acct_bundle_${Date.now().toString(36)}`);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByLabel('Name', { exact: true }).fill('Uma');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByText('secure hardware')).toBeVisible();
    await page.getByRole('button', { name: 'Create key' }).click();
    await expect(page.getByRole('heading', { name: 'Hello, Uma' })).toBeVisible();
    await expect(page.locator('ul.keys')).toContainText('in this device’s secure hardware');
    expect(new Set(calls)).toEqual(new Set(['http://localhost:8790']));
    expect(violations).toEqual([]);
    await context.close();
  } finally {
    server.close();
  }
});
