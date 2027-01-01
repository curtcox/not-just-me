/**
 * A whole vault in memory for end-to-end tests: real DBA credentials from a fake issuer, records over
 * memory storage, a local time witness, and Me, Wife and Brother with a secret dealt under `procedure`.
 */
import { expect } from 'vitest';
import { fakeDba } from './fake-dba.js';
import { vaultClient } from './vault-client.js';
import { localWitness } from './witness.js';
import { verifierFor } from '../src/auth.js';
import { handle } from '../src/router.js';
import { MemoryStorage } from '../src/vault/memory-storage.js';
import { MemoryBucket } from './memory-bucket.js';
import { fakeTally, FAKE_TALLY_KEY } from './fake-tally.js';
import { tallyClient } from '../src/vault/tally.js';
import { PersonRecord } from '../src/vault/person.js';
import { SecretRecord } from '../src/vault/secret.js';
import { vaultKey } from '../src/vault/vault-key.js';

const env = { ENVIRONMENT: 'production', DBA_ISSUER: 'https://dba.test', VAULT_HPKE_SECRET: '42'.repeat(32) };
const people = (...ids) => ids.map((person) => ({ person }));
const twoOfThree = { format: 'notjustme-procedure/1', id: 'main', require: { threshold: 2, of: people('me', 'wife', 'brother') } };

/**
 * @param {any} [procedure] the first version's procedure; 2 of Me, Wife and Brother by default
 * @param {string} [start] the clock's start
 */
export async function world(procedure = twoOfThree, start = '2026-12-07T16:00:00Z') {
  let clock = Date.parse(start);
  const seconds = () => Math.floor(clock / 1000);
  const dba = await fakeDba({ now: seconds });
  const verifier = verifierFor(env, { fetch: dba.fetch, now: seconds });
  const witness = localWitness({ verifier, now: () => clock });
  const stores = new Map();
  const store = (key) => stores.get(key) || stores.set(key, new MemoryStorage()).get(key);
  let vault = vaultKey(env);
  const tally = fakeTally({ now: () => clock });
  const ledger = tallyClient({ TALLY: tally, TALLY_KEY: FAKE_TALLY_KEY });
  const deps = {
    secret: (id) => new SecretRecord(store(`s:${id}`), { now: () => clock, audience: 'notjustme.us', vault, witness: witness.client, place_sensors: true }),
    person: (account) => new PersonRecord(store(`p:${account}`), { tally: ledger, meter: ledger.meter(store(`p:${account}`), () => clock) }),
    vault,
    witness: witness.client,
    documents: new MemoryBucket(),
  };
  // Every body that crosses the API, for tests that check what the vault ever saw (spec/inplace.md §6).
  const traffic = [];
  /** Settings a test adds to the Worker's env, such as attestation roots. */
  const extraEnv = {};
  const transport = async (request) => {
    traffic.push(await request.clone().text());
    const response = await handle(request, { ...env, ...extraEnv }, { verifier, deps, now: () => clock });
    traffic.push(await response.clone().text());
    return response;
  };
  const c = vaultClient({ dba, origin: 'https://notjustme.us', transport, audience: 'notjustme.us', now: seconds });
  const p = { me: await c.person('acct_me', 'Me'), wife: await c.person('acct_wife', 'Wife'), brother: await c.person('acct_brother', 'Brother') };
  const { id, committed } = await c.createSecret(p.me, { wife: p.wife, brother: p.brother }, { procedure, value: '4921' });
  expect(committed.status, JSON.stringify(committed.body)).toBe(200);
  /** Moves the clocks on; DBA credentials last a day, so everyone's device signs in again. */
  const later = async (ms) => {
    clock += ms;
    for (const [k, who] of Object.entries(p)) {
      const device = await dba.device(who.account);
      p[k] = { ...who, device, call: (...args) => c.call(device, ...args) };
    }
  };
  const view = async (digest, who = 'me') => (await p[who].call('GET', `/api/v1/secrets/${id}/requests/${digest}`)).body;
  const veto = (who, digest) => c.statement(p[who], id, digest, { typ: 'notjustme-veto/1', person: who });
  /** Changes the vault's key settings, as a deploy with new Worker secrets would. */
  const setVaultKeys = (keys) => {
    vault = vaultKey({ ...env, ...keys });
    deps.vault = vault;
  };
  return { ...c, p, id, later, view, veto, stores, deps, tally, traffic, setVaultKeys, env: extraEnv, transport, witness, dba, now: seconds };
}
