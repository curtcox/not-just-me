#!/usr/bin/env node
/**
 * Bundles the web app into the native shells (task M1, spec/native.md §1): copies frontend/ (after
 * scripts/build-frontend.mjs) into mobile/www, which Capacitor serves inside the app, and pins the
 * vault's origin. The app page gets
 *   - <meta name="njm-origin">, which vaultOrigin() sends every API call to, and
 *   - a Content-Security-Policy <meta>, since the shell serves no _headers: the web app's own policy,
 *     with the vault's origin allowed for connections, and the problem report service not.
 * The page is also the shell's start page (www/index.html).
 *
 *   node mobile/bundle.mjs [--origin https://notjustme.us]
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** Problem reports are sent from the web app only (docs/problem-reports.md), so the shell need not reach this. */
const WEB_ONLY = ' https://subetha.us';
const SKIP = new Set(['tests', '_headers', 'robots.txt']);

/** The web app's policy for /app/* from frontend/_headers. */
function appPolicy() {
  const headers = readFileSync(join(ROOT, 'frontend/_headers'), 'utf8');
  const block = headers.slice(headers.indexOf('/app/*'));
  const policy = block.match(/^\s+Content-Security-Policy: (.+)$/m)?.[1];
  if (!policy) throw new Error('frontend/_headers has no policy for /app/*');
  return policy;
}

/**
 * The app page for the shell: the origin pinned, and the policy as a <meta>. frame-ancestors is
 * left out, as a <meta> policy cannot carry it (the shell is not framed).
 * @param {string} html frontend/app/index.html
 * @param {string} origin
 */
export function shellPage(html, origin) {
  const policy = appPolicy()
    .split(';').map((d) => d.trim()).filter((d) => d && !d.startsWith('frame-ancestors'))
    .map((d) => (d.startsWith('connect-src') ? `${d.replace(WEB_ONLY, '')} ${origin}` : d))
    .join('; ');
  const tags = `  <meta name="njm-origin" content="${origin}">\n  <meta http-equiv="Content-Security-Policy" content="${policy}">\n`;
  if (!html.includes('<meta name="viewport"')) throw new Error('unexpected app page');
  return html.replace(/(<meta name="viewport"[^>]*>\n)/, `$1${tags}`);
}

/**
 * Builds mobile/www (or `out`).
 * @param {{origin?: string, out?: string, build?: boolean, local?: boolean}} [options] local allows an
 *   http://localhost origin, for the browser tests only
 */
export function bundle({ origin = 'https://notjustme.us', out = join(ROOT, 'mobile/www'), build = true, local = false } = {}) {
  const url = new URL(origin);
  const allowed = url.protocol === 'https:' || (local && url.protocol === 'http:' && url.hostname === 'localhost');
  if (!allowed || url.origin !== origin) throw new Error(`origin must be an https origin, such as https://notjustme.us, not ${origin}`);
  if (build) execFileSync(process.execPath, [join(ROOT, 'scripts/build-frontend.mjs')], { stdio: 'inherit' });
  if (!existsSync(join(ROOT, 'frontend/lib'))) throw new Error('frontend/lib is missing: run node scripts/build-frontend.mjs');
  rmSync(out, { recursive: true, force: true });
  cpSync(join(ROOT, 'frontend'), out, { recursive: true, filter: (src) => !SKIP.has(src.slice(join(ROOT, 'frontend').length + 1).split('/')[0]) });
  const page = shellPage(readFileSync(join(ROOT, 'frontend/app/index.html'), 'utf8'), origin);
  writeFileSync(join(out, 'app/index.html'), page);
  writeFileSync(join(out, 'index.html'), page);
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf('--origin');
  console.log(`Bundled into ${bundle({ origin: at > 0 ? process.argv[at + 1] : undefined })}`);
}
