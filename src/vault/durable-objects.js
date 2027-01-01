/**
 * The vault's Durable Objects. Each wraps one record over its own storage, so every change to a
 * secret (or a person) runs one at a time. Calls come by RPC through `call`, which returns errors as
 * values: custom error fields do not survive RPC. `stubs` turns the bindings back into records for
 * the handlers (src/vault/service.js).
 */
import { DurableObject } from 'cloudflare:workers';
import { dbaSettings } from '../auth.js';
import { PROCEDURE_ONLY } from '../../packages/core/index.js';
import { deliverGateAnswers } from './gate-requests.js';
import { renewAll } from './billing.js';
import { errorCode } from './error-codes.js';
import { PersonRecord } from './person.js';
import { ReminderRecord } from './reminders.js';
import { rpcResult } from './rpc-result.js';
import { SecretRecord } from './secret.js';
import { stubs } from './stubs.js';
import { tallyClient } from './tally.js';
import { countCall } from './use.js';
import { UsageRecord } from './usage.js';
import { vaultKey } from './vault-key.js';
import { witnessClient } from './witness-client.js';

async function envelope(record, method, args) {
  if (typeof record[method] !== 'function' || method.startsWith('_') || method === 'constructor') return { ok: false, ...errorCode('no_method'), message: method };
  return rpcResult(() => record[method](...args));
}

export class SecretDO extends DurableObject {
  record() {
    return new SecretRecord(this.ctx.storage, { now: () => Date.now(), audience: dbaSettings(this.env).audience, vault: vaultKey(this.env), witness: witnessClient(this.env), place_sensors: this.env.PLACE_SENSORS === 'on' });
  }

  /** @param {string} method @param {unknown[]} args */
  async call(method, args) {
    const record = this.record();
    const invoke = async () => {
      const result = await envelope(record, method, args);
      if (result.ok) await countCall(record, method, result.value);
      return result;
    };
    // Serialize gate transitions and the one-use invitation steps against other calls.
    const procedureOnly = (await record.store.readMeta())?.type === PROCEDURE_ONLY;
    return procedureOnly || ['accept', 'confirmAgent'].includes(method) ? this.ctx.blockConcurrencyWhile(invoke) : invoke();
  }

  /** Renews the secret's and its documents' paid years when they end (src/vault/billing.js, P13). */
  async alarm() {
    const record = this.record();
    const renew = () => renewAll(this.env, { ...stubs(this.env), secret: () => record }, '', Date.now());
    if ((await record.store.readMeta())?.type !== PROCEDURE_ONLY) return renew();
    await this.ctx.blockConcurrencyWhile(async () => {
      await deliverGateAnswers(record, { issuer: dbaSettings(this.env).issuer });
      await renew();
    });
  }
}

/** The one registry of dead man's switches to remind about (src/vault/reminders.js). */
export class ReminderDO extends DurableObject {
  /** @param {string} method @param {unknown[]} args */
  async call(method, args) {
    return envelope(new ReminderRecord(this.ctx.storage), method, args);
  }
}

/** The one registry of monthly usage totals (src/vault/usage.js). */
export class UsageDO extends DurableObject {
  /** @param {string} method @param {unknown[]} args */
  async call(method, args) {
    return envelope(new UsageRecord(this.ctx.storage), method, args);
  }
}

export class CustodianDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const tally = tallyClient(env);
    // One meter for the object's life: its locks keep charges for one person in order.
    this.record = new PersonRecord(ctx.storage, { tally, meter: tally.meter(ctx.storage), usage: stubs(env).usage?.() });
  }

  /** @param {string} method @param {unknown[]} args */
  async call(method, args) {
    return envelope(this.record, method, args);
  }

  /** Settles spending with tally (src/vault/billing.js). */
  async alarm() {
    await this.record.settle(Date.now());
  }
}
