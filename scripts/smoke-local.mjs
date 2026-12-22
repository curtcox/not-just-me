#!/usr/bin/env node
/**
 * Runs the reveal flow against the real Workers runtime: a fake DBA issuer on 127.0.0.1:8790,
 * `wrangler dev --env local` on :8787 and the time witness (witness/wrangler.toml) on :8788, both
 * pointed at it, and three scripted people (test-utils/vault-client.js). It proves the Durable
 * Objects, RPC, bindings, alarms (settling charges with a fake tally on :8792) and the vault-to-witness calls work, which the Vitest suite replaces with
 * memory storage. Exit 0 on success.
 *
 *   node scripts/smoke-local.mjs            start the servers, run, stop them
 *   node scripts/smoke-local.mjs --running  both Workers are already running with DBA_ISSUER set
 */
import { MINUTE_MS } from '../packages/core/src/durations.js';
import { spawn } from 'node:child_process';
import { startFakeDba } from './fake-dba-server.mjs';
import { startFakeTally } from './fake-tally-server.mjs';
import { FAKE_TALLY_KEY } from '../test-utils/fake-tally.js';
import { PRICES } from '../src/vault/billing.js';
import { vaultClient } from '../test-utils/vault-client.js';

const ISSUER = 'http://127.0.0.1:8790';
const ORIGIN = 'http://localhost:8787';
const TALLY_PORT = 8792;
const OPERATOR_TOKEN = crypto.randomUUID();
const WITNESS = 'http://localhost:8788';

async function waitFor(url, ms = MINUTE_MS) {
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
  const issuer = await startFakeDba({ port: 8790 });
  const { dba } = issuer;
  const ledger = await startFakeTally({ port: TALLY_PORT, settle_count: 1 });
  const { tally } = ledger;

  const workers = [];
  if (!argv.includes('--running')) {
    for (const args of [
      ['--env', 'local', '--port', '8787', '--inspector-port', '9230', '--var', `TALLY_ORIGIN:http://127.0.0.1:${TALLY_PORT}`, '--var', `TALLY_KEY:${FAKE_TALLY_KEY}`, '--var', 'BILLING:on', '--var', `OPERATOR_TOKEN:${OPERATOR_TOKEN}`],
      ['-c', 'witness/wrangler.toml', '--env', 'local', '--port', '8788', '--inspector-port', '9231'],
    ]) {
      const child = spawn('npx', ['wrangler', 'dev', ...args, '--var', `DBA_ISSUER:${ISSUER}`], { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
      child.stderr.on('data', (d) => process.env.SMOKE_VERBOSE && process.stderr.write(d));
      workers.push(child);
    }
  }
  try {
    await waitFor(`${ORIGIN}/health`);
    await waitFor(`${WITNESS}/health`);
    const config = await (await fetch(`${ORIGIN}/api/v1/config`)).json();
    if (config.dba_issuer !== ISSUER) throw new Error(`wrangler dev is not using the fake issuer: ${JSON.stringify(config)}`);
    // The Worker sees a Host of localhost:8787; DPoP proofs must name the URL it sees.
    const c = vaultClient({ dba, origin: ORIGIN, transport: (request) => fetch(request), audience: config.audience });
    // wrangler dev keeps Durable Object state between runs, so each run uses new accounts.
    const run = Date.now().toString(36);
    const me = await c.person(`acct_me_${run}`, 'Me');
    const wife = await c.person(`acct_wife_${run}`, 'Wife');
    const brother = await c.person(`acct_brother_${run}`, 'Brother');
    // Billing is on: only the creator pays, from an allowance in the fake tally.
    const unpaid = await me.call('POST', '/api/v1/secrets', { body: { label: 'Unpaid', person: 'me' } });
    if (unpaid.status !== 402) throw new Error(`a secret without an allowance: ${unpaid.status} ${JSON.stringify(unpaid.body)}`);
    tally.fund(me.account, 2 * PRICES.secret_year);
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

    // The same with a time condition: the witness Worker must sign the receipt and release its share.
    const timed = { ...procedure, id: 'any-hour', time: { witness: 'clock', tz: 'America/Chicago', windows: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], from: '00:00', to: '23:59' }] } };
    const second = await c.createSecret(me, { wife, brother }, { procedure: timed, value: 'battery staple' });
    if (second.committed.status !== 200) throw new Error(`commit with witness: ${JSON.stringify(second.committed.body)}`);
    const asked = await c.openRequest(me, second.id, { purpose: 'Smoke test with the witness' });
    if (!asked.body.witness) throw new Error(`no witness receipt: ${JSON.stringify(asked.body)}`);
    for (const who of [wife, brother]) await c.approve(who, second.id, asked.body.digest);
    const withWitness = await c.reveal(me, second.id, asked);
    // 23:59–00:00 in Chicago is outside the window; anything else must reveal.
    if (withWitness.value !== 'battery staple') throw new Error(`reveal with witness: ${JSON.stringify(withWitness.released.body)}`);
    console.log(`✓ revealed with the time witness's share (${second.id})`);

    // Both first years were charged, and the Durable Object's alarm settled them with tally.
    for (let i = 0; i < 40 && tally.revenue < 2 * PRICES.secret_year; i += 1) await new Promise((r) => setTimeout(r, 250));
    const billing = (await me.call('GET', '/api/v1/me/billing')).body;
    if (tally.revenue !== 2 * PRICES.secret_year || billing.balance !== 0) throw new Error(`settlement: revenue ${tally.revenue}, ${JSON.stringify(billing)}`);
    console.log(`✓ two secrets charged and settled with tally (${tally.revenue} micro-dollars)`);
    // Their usage reached the monthly totals (wrangler dev keeps those between runs).
    const month = new Date().toISOString().slice(0, 7);
    const usage = await (await fetch(`${ORIGIN}/api/v1/operator/usage?month=${month}`, { headers: { 'x-operator-token': OPERATOR_TOKEN } })).json();
    if (!(usage.skus?.secret_year?.events >= 2)) throw new Error(`usage: ${JSON.stringify(usage)}`);
    console.log(`✓ usage counted for ${month} (${usage.skus.secret_year.events} secret-years)`);
    return 0;
  } finally {
    await issuer.close();
    await ledger.close();
    for (const child of workers) process.kill(-child.pid, 'SIGTERM');
  }
}

main(process.argv.slice(2)).then((code) => process.exit(code), (error) => {
  console.error(`✗ ${error.message}`);
  process.exit(1);
});
