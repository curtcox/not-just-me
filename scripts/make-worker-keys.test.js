import { describe, expect, it } from 'vitest';
import { setUp } from './make-worker-keys.mjs';

const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
const failed = stderr => ({ status: 1, stdout: '', stderr });
const noWorker = failed('✘ [ERROR] Worker "not-just-me-staging" (env: staging) not found.');

/** A Wrangler that holds `secrets` by environment and `buckets`, and records what it is asked to change. */
function stand({ secrets = {}, buckets = [], list } = {}) {
  const changes = [];
  const run = (args, input) => {
    const environment = args[args.indexOf('--env') + 1] || 'production';
    if (args[1] === 'list') return list ?? ok(`banner\n${JSON.stringify((secrets[environment] ?? []).map(name => ({ name })))}`);
    if (args[2] === 'info') return buckets.includes(args[3]) ? ok() : failed('The specified bucket does not exist.');
    changes.push({ what: args[0] === 'secret' ? `${environment} ${args[2]}` : args[3], input });
    return ok();
  };
  const lines = [];
  return { run, changes, lines, log: line => lines.push(line) };
}

const VAULT = ['VAULT_HPKE_SECRET', 'PUSH_VAPID_KEY'];
const BUCKETS = ['notjustme-documents-staging', 'notjustme-documents'];

describe('making the Workers\' keys', () => {
  it('only says what is missing until it is told to run', async () => {
    const w = stand({ list: noWorker });
    await setUp('vault', { apply: false, ...w });
    expect(w.changes).toEqual([]);
    expect(w.lines.filter(line => line.startsWith('✗'))).toHaveLength(6);
  });

  it('makes a different key for each environment, and shows none', async () => {
    const w = stand({ list: noWorker });
    await setUp('vault', { apply: true, ...w });
    expect(w.changes.map(change => change.what)).toEqual(['staging VAULT_HPKE_SECRET', 'staging PUSH_VAPID_KEY', BUCKETS[0], 'production VAULT_HPKE_SECRET', 'production PUSH_VAPID_KEY', BUCKETS[1]]);
    const keys = w.changes.map(change => change.input).filter(Boolean);
    expect(new Set(keys).size).toBe(4);
    expect(keys[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.parse(keys[1])).toMatchObject({ kty: 'EC', crv: 'P-256', d: expect.any(String) });
    for (const key of keys) expect(w.lines.join('\n')).not.toContain(key);
  });

  it('never replaces a key that exists', async () => {
    const w = stand({ secrets: { staging: VAULT, production: ['VAULT_HPKE_SECRET'] }, buckets: BUCKETS });
    await setUp('vault', { apply: true, ...w });
    expect(w.changes.map(change => change.what)).toEqual(['production PUSH_VAPID_KEY']);
  });

  it('stops when it cannot tell what exists', async () => {
    for (const list of [failed('Authentication error [code: 10000]'), ok('not json')]) {
      const w = stand({ list });
      await expect(setUp('vault', { apply: true, ...w })).rejects.toThrow();
      expect(w.changes).toEqual([]);
    }
  });

  it('touches the witness only with the other account named', async () => {
    const w = stand();
    await expect(setUp('witness', { apply: true, env: {}, ...w })).rejects.toThrow('account B');
    await setUp('witness', { apply: true, env: { CLOUDFLARE_API_TOKEN: 't', CLOUDFLARE_ACCOUNT_ID: 'b' }, ...w });
    expect(w.changes.map(change => change.what)).toEqual(['staging WITNESS_SECRET', 'production WITNESS_SECRET']);
  });
});
