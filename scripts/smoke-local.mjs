#!/usr/bin/env node
/**
 * Runs the phase 2 flow against the real Workers runtime: a fake DBA issuer on 127.0.0.1:8790,
 * `wrangler dev --env local` on :8787 pointed at it, and three scripted people (test-utils/vault-client.js).
 * It proves the Durable Objects, RPC and bindings work, which the Vitest suite replaces with memory
 * storage. Exit 0 on success.
 *
 *   node scripts/smoke-local.mjs            start both servers, run, stop them
 *   node scripts/smoke-local.mjs --running  wrangler dev is already running with DBA_ISSUER set
 */
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { fakeDba } from '../test-utils/fake-dba.js';
import { vaultClient } from '../test-utils/vault-client.js';

const ISSUER = 'http://127.0.0.1:8790';
const ORIGIN = 'http://localhost:8787';

async function waitFor(url, ms = 60000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${url} did not come up`);
}

async function main(argv) {
  const config0 = { audience: 'localhost', namespace: 'notjustme-local' };
  const dba = await fakeDba({ issuer: ISSUER, ...config0 });
  const issuer = createServer(async (req, res) => {
    const response = await dba.fetch(`${ISSUER}${req.url}`);
    res.writeHead(response.status, { 'content-type': response.headers.get('content-type') || 'text/plain' });
    res.end(Buffer.from(await response.arrayBuffer()));
  }).listen(8790, '127.0.0.1');

  let wrangler = null;
  if (!argv.includes('--running')) {
    wrangler = spawn('npx', ['wrangler', 'dev', '--env', 'local', '--port', '8787', '--var', `DBA_ISSUER:${ISSUER}`], { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    wrangler.stderr.on('data', (d) => process.env.SMOKE_VERBOSE && process.stderr.write(d));
  }
  try {
    await waitFor(`${ORIGIN}/health`);
    const config = await (await fetch(`${ORIGIN}/api/v1/config`)).json();
    if (config.dba_issuer !== ISSUER) throw new Error(`wrangler dev is not using the fake issuer: ${JSON.stringify(config)}`);
    // The Worker sees a Host of localhost:8787; DPoP proofs must name the URL it sees.
    const c = vaultClient({ dba, origin: ORIGIN, transport: (request) => fetch(request), audience: config.audience });
    const me = await c.person('acct_me', 'Me');
    const wife = await c.person('acct_wife', 'Wife');
    const brother = await c.person('acct_brother', 'Brother');
    const procedure = { format: 'notjustme-procedure/1', id: 'everyday', require: { threshold: 2, of: [{ person: 'me' }, { person: 'wife' }, { person: 'brother' }] } };
    const { id, committed } = await c.createSecret(me, { wife, brother }, { procedure, value: 'correct horse' });
    if (committed.status !== 200) throw new Error(`commit: ${JSON.stringify(committed.body)}`);
    const opened = await c.openRequest(me, id, { purpose: 'Smoke test' });
    for (const who of [wife, brother]) {
      const r = await c.approve(who, id, opened.body.digest);
      if (r.status !== 200) throw new Error(`approve: ${JSON.stringify(r.body)}`);
    }
    const { released, value } = await c.reveal(me, id, opened);
    if (value !== 'correct horse') throw new Error(`reveal: ${JSON.stringify(released.body)}`);
    const audit = (await wife.call('GET', `/api/v1/secrets/${id}/audit`)).body.entries;
    console.log(`✓ revealed through wrangler dev (${id}, ${audit.length} audit entries)`);
    return 0;
  } finally {
    issuer.close();
    if (wrangler) process.kill(-wrangler.pid, 'SIGTERM');
  }
}

main(process.argv.slice(2)).then((code) => process.exit(code), (error) => {
  console.error(`✗ ${error.message}`);
  process.exit(1);
});
