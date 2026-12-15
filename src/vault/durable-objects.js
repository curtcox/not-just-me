/**
 * The vault's Durable Objects. Each wraps one record over its own storage, so every change to a
 * secret (or a person) runs one at a time. Calls come by RPC through `call`, which returns errors as
 * values: custom error fields do not survive RPC. `stubs` turns the bindings back into records for
 * the handlers (src/vault/service.js).
 */
import { DurableObject } from 'cloudflare:workers';
import { dbaSettings } from '../auth.js';
import { VaultError } from './errors.js';
import { PersonRecord } from './person.js';
import { ReminderRecord } from './reminders.js';
import { SecretRecord } from './secret.js';
import { vaultKey } from './vault-key.js';
import { witnessClient } from './witness-client.js';

async function envelope(record, method, args) {
  if (typeof record[method] !== 'function' || method.startsWith('_') || method === 'constructor') return { ok: false, status: 500, code: 'no_method', message: method };
  try {
    return { ok: true, value: await record[method](...args) };
  } catch (error) {
    if (error instanceof VaultError) return { ok: false, status: error.status, code: error.code, message: error.message, details: error.details };
    throw error;
  }
}

export class SecretDO extends DurableObject {
  /** @param {string} method @param {unknown[]} args */
  async call(method, args) {
    const record = new SecretRecord(this.ctx.storage, { now: () => Date.now(), audience: dbaSettings(this.env).audience, vault: vaultKey(this.env), witness: witnessClient(this.env) });
    return envelope(record, method, args);
  }
}

/** The one registry of dead man's switches to remind about (src/vault/reminders.js). */
export class ReminderDO extends DurableObject {
  /** @param {string} method @param {unknown[]} args */
  async call(method, args) {
    return envelope(new ReminderRecord(this.ctx.storage), method, args);
  }
}

export class CustodianDO extends DurableObject {
  /** @param {string} method @param {unknown[]} args */
  async call(method, args) {
    return envelope(new PersonRecord(this.ctx.storage), method, args);
  }
}
