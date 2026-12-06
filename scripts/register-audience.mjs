#!/usr/bin/env node
/**
 * Registers (or updates) the notjustme.us audience at devicebasedauth.org (STATUS F5).
 *
 *   DBA_API_KEY=dbak_… node scripts/register-audience.mjs --env production [--dry-run] [--update]
 *
 * The key needs the audiences:write scope (DBA dashboard → API keys). Registration is billed by DBA
 * and needs the domain to serve {"account": "<DBA account id>"} at /.well-known/devicebasedauth.json,
 * which the Worker does once the DBA_ACCOUNT variable is set and deployed (docs/ops/setup.md).
 * --update sends a PATCH with the catalog and description instead of registering.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const ACTION = /^[a-z0-9-]{1,32}:[a-z0-9_.-]{1,64}$/;

/**
 * Checks an audience definition against the rules DBA enforces (DBA src/api/audiences.js), so a
 * mistake is caught in CI instead of by a billed call.
 * @param {any} audience
 * @returns {string[]} problems
 */
export function validateAudience(audience) {
  const problems = [];
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(audience?.name || '')) problems.push('name must be a lower-case domain');
  if (!/^[a-z0-9-]{1,32}$/.test(audience?.namespace || '')) problems.push('namespace must be 1–32 of a-z, 0-9 and "-"');
  const catalog = audience?.catalog;
  if (!Array.isArray(catalog) || catalog.length < 1 || catalog.length > 200) problems.push('catalog must list 1–200 actions');
  const seen = new Set();
  for (const [i, entry] of (Array.isArray(catalog) ? catalog : []).entries()) {
    if (!ACTION.test(entry.action) || !entry.action.startsWith(`${audience.namespace}:`)) problems.push(`catalog[${i}].action must look like "${audience.namespace}:verb"`);
    if (seen.has(entry.action)) problems.push(`catalog[${i}] duplicates ${entry.action}`);
    seen.add(entry.action);
    for (const key of Object.keys(entry.gates || {})) if (!['require', 'kinds', 'fail_open'].includes(key)) problems.push(`catalog[${i}].gates.${key} is not a gate policy member`);
    if (entry.gates?.kinds && entry.gates.require !== true) problems.push(`catalog[${i}].gates.kinds only applies with require: true`);
  }
  return problems;
}

/**
 * The request to send.
 * @param {any} audience
 * @param {{origin: string, apiKey: string, update?: boolean}} options
 */
export function buildRequest(audience, { origin, apiKey, update = false }) {
  const body = update ? { description: audience.description, catalog: audience.catalog } : { name: audience.name, namespace: audience.namespace, description: audience.description, catalog: audience.catalog };
  return {
    url: update ? `${origin}/api/v1/audiences/${audience.name}` : `${origin}/api/v1/audiences`,
    init: { method: update ? 'PATCH' : 'POST', headers: { authorization: `ApiKey ${apiKey}`, 'content-type': 'application/json' }, body: JSON.stringify(body) },
  };
}

async function main(argv) {
  const index = argv.indexOf('--env');
  const env = index >= 0 ? argv[index + 1] : '';
  const audience = JSON.parse(readFileSync('config/dba-audience.json', 'utf8'))[env];
  if (!audience) {
    console.error('Usage: DBA_API_KEY=dbak_… node scripts/register-audience.mjs --env production|staging [--dry-run] [--update]');
    return 2;
  }
  const problems = validateAudience(audience);
  if (problems.length) {
    for (const problem of problems) console.error(`✗ ${problem}`);
    return 1;
  }
  const apiKey = process.env.DBA_API_KEY || '';
  const request = buildRequest(audience, { origin: process.env.DBA_ORIGIN || 'https://devicebasedauth.org', apiKey: apiKey || 'dbak_…', update: argv.includes('--update') });
  if (argv.includes('--dry-run') || !apiKey) {
    if (!apiKey && !argv.includes('--dry-run')) console.error('DBA_API_KEY is not set; showing the request instead.');
    console.log(`${request.init.method} ${request.url}\n${JSON.stringify(JSON.parse(request.init.body), null, 2)}`);
    return apiKey || argv.includes('--dry-run') ? 0 : 1;
  }
  const response = await fetch(request.url, request.init);
  const text = await response.text();
  console.log(`${response.status} ${text}`);
  return response.ok ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main(process.argv.slice(2)).then((code) => (process.exitCode = code));
}
