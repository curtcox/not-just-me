/**
 * Records behind Durable Object bindings, with the same methods as SecretRecord and PersonRecord:
 * each method call becomes one RPC to `call`, and an error envelope becomes a VaultError again.
 */
import { VaultError } from './errors.js';
import { vaultKey } from './vault-key.js';
import { witnessClient } from './witness-client.js';

function record(stub) {
  return new Proxy({}, {
    get: (_, method) => async (...args) => {
      const result = await stub.call(method, args);
      if (!result.ok) throw new VaultError(result.status, result.code, result.message, result.details);
      return result.value;
    },
  });
}

/**
 * @param {Record<string, any>} env with SECRETS and CUSTODIANS bindings
 * @returns {import('./service.js').Deps}
 */
export function stubs(env) {
  return {
    secret: (id) => record(env.SECRETS.get(env.SECRETS.idFromName(id))),
    person: (account) => record(env.CUSTODIANS.get(env.CUSTODIANS.idFromName(account))),
    vault: vaultKey(env),
    witness: witnessClient(env),
    documents: env.DOCUMENTS,
    ...(env.USAGE ? { usage: () => record(env.USAGE.get(env.USAGE.idFromName('usage'))) } : {}),
    // One registry for every check-in reminder (src/vault/reminders.js).
    ...(env.REMINDERS ? { reminders: () => record(env.REMINDERS.get(env.REMINDERS.idFromName('reminders'))) } : {}),
  };
}
