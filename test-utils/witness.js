/**
 * An in-memory time witness for tests: the real witness router and record over memory storage,
 * reached through the vault's witness client by a fetch that never leaves the process.
 */
import { MemoryStorage } from '../src/vault/memory-storage.js';
import { witnessClient } from '../src/vault/witness-client.js';
import { WitnessRecord } from '../witness/src/record.js';
import { handleWitness, witnessContext } from '../witness/src/router.js';

export const WITNESS_URL = 'https://witness.test';

/**
 * @param {{verifier: any, now: () => number, vaultOrigin?: string, audience?: string, id?: string}} options now in ms
 */
export function localWitness({ verifier, now, vaultOrigin = 'https://notjustme.us', audience = 'notjustme.us', id = 'clock' }) {
  const env = { WITNESS_SECRET: '5a'.repeat(32), WITNESS_ID: id, VAULT_ORIGIN: vaultOrigin, DBA_AUDIENCE: audience, WITNESS_ORIGIN: WITNESS_URL };
  const stores = new Map();
  const context = { ...witnessContext(env, { verifier, now }), audience };
  const record = (secret) => new WitnessRecord(stores.get(secret) || stores.set(secret, new MemoryStorage()).get(secret), context, secret);
  let down = false;
  const fetch = async (request) => {
    if (down) throw new TypeError('network down');
    return handleWitness(request, env, { record });
  };
  return {
    env, fetch, record,
    client: witnessClient({ WITNESSES: JSON.stringify([{ id, url: WITNESS_URL }]) }, { fetch, now }),
    /** Makes the witness unreachable (or reachable again). */
    setDown: (value) => (down = value),
  };
}
