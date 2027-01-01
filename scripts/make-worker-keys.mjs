#!/usr/bin/env node
/**
 * Makes the keys and buckets that the Workers need, and only those they lack (task F4,
 * docs/ops/setup.md §2):
 *
 *   node scripts/make-worker-keys.mjs vault [--run]     account A: VAULT_HPKE_SECRET, PUSH_VAPID_KEY, the document buckets
 *   node scripts/make-worker-keys.mjs witness [--run]   account B: WITNESS_SECRET
 *
 * Without --run it only says what is missing. A key goes straight to its Worker and is never shown or
 * written to a file. A key that exists is never replaced: a new vault or witness key would make the
 * shares wrapped to the old one unreadable. Whatever cannot be read for certain stops the script.
 *
 * The witness lives in another Cloudflare account, so it takes that account from the environment
 * (CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID) and never from the account Wrangler is logged in to.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes, webcrypto } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** A 32-byte private key in hex, as the vault and the witness read theirs. */
const hexKey = async () => randomBytes(32).toString('hex');

/** A private P-256 key as a JWK, for Web Push. */
async function vapidKey() {
  const { privateKey } = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  return JSON.stringify(await webcrypto.subtle.exportKey('jwk', privateKey));
}

const WORKERS = {
  vault: { config: 'wrangler.toml', keys: { VAULT_HPKE_SECRET: hexKey, PUSH_VAPID_KEY: vapidKey }, buckets: { staging: 'notjustme-documents-staging', production: 'notjustme-documents' } },
  witness: { config: 'witness/wrangler.toml', keys: { WITNESS_SECRET: hexKey }, buckets: {} }
};

/** @typedef {{ status: number | null, stdout: string, stderr: string }} Result */
/** @typedef {(args: string[], input?: string) => Result} Wrangler */

/** @type {Wrangler} */
const wrangler = (args, input) => spawnSync('npx', ['wrangler', ...args], { cwd: ROOT, encoding: 'utf8', input: input ?? '' });

/** Production is the configuration's top level; an empty --env says so without a warning. */
const target = (config, environment) => ['--config', config, '--env', environment === 'production' ? '' : environment];

/** The names of a Worker's secrets; none when there is no such Worker yet. */
function secretNames(run, config, environment) {
  const { status, stdout, stderr } = run(['secret', 'list', '--format', 'json', ...target(config, environment)]);
  if (status === 0) return JSON.parse(stdout.slice(stdout.indexOf('['))).map(secret => secret.name);
  if (/Worker "[^"]+"[^\n]* not found/.test(stdout + stderr)) return [];
  throw new Error(`Could not list the ${environment} secrets:\n${stderr || stdout}`);
}

async function addKeys(run, { config, keys }, environment, { apply, log }) {
  const present = secretNames(run, config, environment);
  for (const [name, make] of Object.entries(keys)) {
    if (present.includes(name)) { log(`✓ ${environment}: ${name} is there; left alone`); continue; }
    if (!apply) { log(`✗ ${environment}: ${name} is missing`); continue; }
    const { status, stderr } = run(['secret', 'put', name, ...target(config, environment)], await make());
    if (status !== 0) throw new Error(`Could not store ${name} for ${environment}:\n${stderr}`);
    log(`✓ ${environment}: made ${name}`);
  }
}

function addBucket(run, name, { apply, log }) {
  if (run(['r2', 'bucket', 'info', name]).status === 0) return log(`✓ bucket ${name} is there`);
  if (!apply) return log(`✗ bucket ${name} was not found`);
  const { status, stderr } = run(['r2', 'bucket', 'create', name]);
  if (status !== 0) throw new Error(`Could not create the bucket ${name}:\n${stderr}`);
  return log(`✓ made the bucket ${name}`);
}

/**
 * @param {'vault' | 'witness'} which
 * @param {{ apply: boolean, run?: Wrangler, env?: Record<string, string | undefined>, log?: (line: string) => void }} options
 */
export async function setUp(which, { apply, run = wrangler, env = process.env, log = console.log }) {
  const worker = WORKERS[which];
  if (which === 'witness' && !(env.CLOUDFLARE_API_TOKEN && env.CLOUDFLARE_ACCOUNT_ID)) {
    throw new Error('Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID for account B first (docs/ops/setup.md §2, step 10).');
  }
  for (const environment of ['staging', 'production']) {
    await addKeys(run, worker, environment, { apply, log });
    if (worker.buckets[environment]) addBucket(run, worker.buckets[environment], { apply, log });
  }
}

async function main(args) {
  const [which, flag, ...rest] = args;
  if (!Object.hasOwn(WORKERS, which ?? '') || (flag && flag !== '--run') || rest.length) throw new Error('Usage: node scripts/make-worker-keys.mjs vault|witness [--run]');
  await setUp(/** @type {'vault' | 'witness'} */ (which), { apply: flag === '--run' });
  if (!flag) console.log('Nothing was changed. Add --run to make what is missing.');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try { await main(process.argv.slice(2)); } catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }
}
