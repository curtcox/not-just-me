/**
 * The time witness Worker entry point (spec/witness.md). Deployed to Cloudflare account B with
 * witness/wrangler.toml, never with the vault.
 */
import { DurableObject } from 'cloudflare:workers';
import { VaultError } from '../../src/vault/errors.js';
import { errorCode } from '../../src/vault/error-codes.js';
import { WitnessRecord } from './record.js';
import { handleWitness, witnessContext } from './router.js';

export class WitnessSecretDO extends DurableObject {
  /** @param {string} secret @param {string} method @param {unknown[]} args */
  async call(secret, method, args) {
    const record = new WitnessRecord(this.ctx.storage, witnessContext(this.env), secret);
    if (!['acceptVersion', 'receipt', 'statement', 'release', 'contribute'].includes(method)) return { ok: false, ...errorCode('no_method'), message: method };
    try {
      return { ok: true, value: await record[method](...args) };
    } catch (error) {
      if (error instanceof VaultError) return { ok: false, status: error.status, code: error.code, message: error.message, details: error.details };
      throw error;
    }
  }
}

export default {
  /** @param {Request} request @param {Record<string, any>} env */
  fetch: (request, env) => handleWitness(request, env),
};
