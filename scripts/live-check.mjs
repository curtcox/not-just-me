#!/usr/bin/env node
/**
 * Checks each environment and appends the results to the history the status site keeps (master
 * plan §10). An environment is **up** when /health answers for it; it is **ok** (green, for the
 * phase 6 exit and the web gate) when, besides, its config names a vault key and a time witness, the
 * witness answers, the app page carries its content security policy, and DBA can read the domain
 * file (docs/ops/runbooks.md §6).
 *
 *   node scripts/live-check.mjs [--history-url URL] [--out build-reports/live.json]
 *   node scripts/live-check.mjs --expect staging=<sha>     exit 1 unless staging serves that commit
 *
 * The earlier history is read from the deployed status site's live.json, since Pages builds keep no
 * state. Reading nothing (first run, site down) starts a new history.
 */
import { SECOND_MS } from '../packages/core/src/durations.js';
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
export async function checkEnvironment(environment, origin, { fetcher = fetch, now = Date.now, timeoutMs = 10 * SECOND_MS } = {}) {
  const started = now();
  const entry = { environment, url: origin, checked_at: new Date(started).toISOString(), up: false, ok: false, status: 0, ms: 0, git_sha: null, failed: [] };
  try {
    const health = await fetcher(`${origin}/health`, { signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
    entry.status = health.status;
    const body = health.ok ? await health.json().catch(() => null) : null;
    entry.up = health.ok && body?.ok === true && body?.environment === environment;
    if (health.ok && !entry.up) entry.error = 'unexpected health response';
    if (entry.up) {
      const version = await fetcher(`${origin}/version`, { signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
      entry.git_sha = version.ok ? ((await version.json().catch(() => null))?.git_sha ?? null) : null;
      entry.failed = await deepChecks(environment, origin, { fetcher, timeoutMs });
      entry.ok = !entry.failed.length;
    }
  } catch (error) {
    entry.error = error?.name === 'TimeoutError' ? 'timeout' : String(error?.cause?.code || error?.message || error).slice(0, 120);
  }
  entry.ms = now() - started;
  return entry;
}

/**
 * What an up environment must also serve. Returns the names of the checks that failed.
 * @param {string} environment
 * @param {string} origin
 * @param {{fetcher: typeof fetch, timeoutMs: number}} options
 */
export async function deepChecks(environment, origin, { fetcher, timeoutMs }) {
  const get = async (url) => {
    try {
      return await fetcher(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
    } catch {
      return null;
    }
  };
  const failed = [];
  const configResponse = await get(`${origin}/api/v1/config`);
  const config = configResponse?.ok ? await configResponse.json().catch(() => null) : null;
  if (!(config?.environment === environment && /^vault_[0-9a-f]{16}$/.test(config?.vault?.key_id || ''))) failed.push('config');
  const witnesses = Array.isArray(config?.witnesses) ? config.witnesses : [];
  if (!witnesses.length) failed.push('witness configured');
  for (const w of witnesses) {
    const answer = typeof w?.url === 'string' ? await get(`${w.url}/health`) : null;
    if (!answer?.ok) failed.push(`witness ${w?.id}`);
  }
  const app = await get(`${origin}/app/`);
  if (!app?.ok || !app.headers.get('content-security-policy')) failed.push('app page');
  const domain = await get(`${origin}/.well-known/devicebasedauth.json`);
  if (!domain?.ok || !(await domain.json().catch(() => null))?.account) failed.push('dba domain file');
  return failed;
}

/** Reads a status history from the published site, or starts empty if unavailable. */
export async function readHistory(url, fetcher = fetch) {
  try {
    const response = await fetcher(url, { signal: AbortSignal.timeout(10 * SECOND_MS) });
    const history = response.ok ? (await response.json())?.history : null;
    return Array.isArray(history) ? history : [];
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
    if (!entry.up || entry.git_sha !== sha) {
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
  for (const entry of added) console.log(`${entry.ok ? '✓' : '✗'} ${entry.environment} ${entry.url} ${entry.up ? `up (${entry.git_sha || 'no sha'})${entry.failed.length ? `, failing: ${entry.failed.join(', ')}` : ''}` : entry.error || `HTTP ${entry.status}`}`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main(process.argv.slice(2)).then((code) => (process.exitCode = code));
}
