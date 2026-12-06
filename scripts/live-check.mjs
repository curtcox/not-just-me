#!/usr/bin/env node
/**
 * Checks each environment's public /health and /version and appends the results to the history
 * the status site keeps (master plan §10).
 *
 *   node scripts/live-check.mjs [--history-url URL] [--out build-reports/live.json]
 *   node scripts/live-check.mjs --expect staging=<sha>     exit 1 unless staging serves that commit
 *
 * The earlier history is read from the deployed status site's live.json, since Pages builds keep no
 * state. Reading nothing (first run, site down) starts a new history.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mergeHistory } from './status-data.mjs';

export const ENVIRONMENTS = {
  production: 'https://notjustme.us',
  staging: 'https://staging.notjustme.us',
};
export const DEFAULT_HISTORY_URL = 'https://curtcox.github.io/not-just-me/live.json';

/**
 * Checks one environment. Never throws.
 * @param {string} environment
 * @param {string} origin
 * @param {{fetcher?: typeof fetch, now?: () => number, timeoutMs?: number}} [options]
 */
export async function checkEnvironment(environment, origin, { fetcher = fetch, now = Date.now, timeoutMs = 10000 } = {}) {
  const started = now();
  const entry = { environment, url: origin, checked_at: new Date(started).toISOString(), ok: false, status: 0, ms: 0, git_sha: null };
  try {
    const health = await fetcher(`${origin}/health`, { signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
    entry.status = health.status;
    const body = health.ok ? await health.json().catch(() => null) : null;
    entry.ok = health.ok && body?.ok === true && body?.environment === environment;
    if (health.ok && !entry.ok) entry.error = 'unexpected health response';
    if (entry.ok) {
      const version = await fetcher(`${origin}/version`, { signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
      entry.git_sha = version.ok ? ((await version.json().catch(() => null))?.git_sha ?? null) : null;
    }
  } catch (error) {
    entry.error = error?.name === 'TimeoutError' ? 'timeout' : String(error?.cause?.code || error?.message || error).slice(0, 120);
  }
  entry.ms = now() - started;
  return entry;
}

async function readHistory(url, fetcher = fetch) {
  try {
    const response = await fetcher(url, { signal: AbortSignal.timeout(10000) });
    return response.ok ? ((await response.json())?.history ?? []) : [];
  } catch {
    return [];
  }
}

async function main(argv) {
  const option = (name, fallback) => {
    const index = argv.indexOf(name);
    return index >= 0 ? argv[index + 1] : fallback;
  };
  const expect = option('--expect');
  if (expect) {
    const [environment, sha] = expect.split('=');
    const entry = await checkEnvironment(environment, ENVIRONMENTS[environment]);
    console.log(JSON.stringify(entry));
    if (!entry.ok || entry.git_sha !== sha) {
      console.error(`✗ ${environment} is not healthy at ${sha}.`);
      return 1;
    }
    console.log(`✓ ${environment} serves ${sha}.`);
    return 0;
  }
  const out = option('--out', 'build-reports/live.json');
  const previous = await readHistory(option('--history-url', DEFAULT_HISTORY_URL));
  const added = await Promise.all(Object.entries(ENVIRONMENTS).map(([environment, origin]) => checkEnvironment(environment, origin)));
  const history = mergeHistory(previous, added);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify({ history })}\n`);
  for (const entry of added) console.log(`${entry.ok ? '✓' : '✗'} ${entry.environment} ${entry.url} ${entry.ok ? `up (${entry.git_sha || 'no sha'})` : entry.error || `HTTP ${entry.status}`}`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main(process.argv.slice(2)).then((code) => (process.exitCode = code));
}
