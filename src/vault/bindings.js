/**
 * Bindings (task L3, R6, D8). A share for a person-level leaf goes to every key the person has, so
 * it is *transferable*: a new key receives it from the next version, once the key's announcement
 * has waited TRANSFER_DELAY_MS (R6.5). A leaf bound to a key label (`person:x#phone`) is
 * *non-transferable* when that key is device-bound: labels are never reused, even after a key is
 * disabled, so no other key can take its place (R6.3). Disabling a key takes effect at once (R6.7):
 * the vault stops serving shares wrapped to it and leaves it out of new versions. A procedure that
 * only non-transferable paths can satisfy may lose the secret for good, so every custodian it names
 * must first consent (D8).
 */
import { DAY_MS } from '../../packages/core/src/durations.js';
import { effectiveTree } from '../../packages/core/src/procedure.js';
import { coefficients, leaves } from '../../packages/core/src/sharing.js';
import { receiversOf } from '../../packages/core/src/vault-crypto.js';
import { digestOf } from '../../packages/core/src/witness-protocol.js';
import { check } from './errors.js';
import { people } from './util.js';
import { actorOf } from './visibility.js';

/** How long a new key is announced before it receives shares of a secret its owner already holds. */
export const TRANSFER_DELAY_MS = 7 * DAY_MS;

/**
 * The keys that may receive shares in the next version: a person's keys that already receive shares
 * of `current`, and others only once announced on this secret for the transfer delay. A person new
 * to the secret receives on all their keys at once.
 * @param {Record<string, any[]>} peopleKeys each person's enabled keys
 * @param {any} current the version in force, or null for the first
 * @param {number} now ms
 * @param {Record<string, number>} [announced] key id -> when this secret announced it (ms)
 */
export function receivingKeys(peopleKeys, current, now, announced = {}) {
  if (!current) return peopleKeys;
  const out = {};
  for (const [person, keys] of Object.entries(peopleKeys)) {
    const held = new Set(current.shares.filter((s) => s.holder === `person:${person}`).map((s) => s.key_id));
    out[person] = held.size ? keys.filter((k) => held.has(k.key_id) || now - (announced[k.key_id] ?? -Infinity) >= TRANSFER_DELAY_MS) : keys;
  }
  return out;
}

/**
 * Whether only non-transferable paths satisfy a procedure, so that losing devices loses the secret.
 * @param {any} procedure
 * @param {Record<string, any[]>} peopleKeys
 */
export function canBeLost(procedure, peopleKeys) {
  const tree = effectiveTree(procedure);
  const all = leaves(tree);
  const bound = (leaf) => leaf.key.includes('#') && receiversOf(leaf, { people: peopleKeys }).every((k) => !k.backup_eligible);
  return !coefficients(tree, all.filter((l) => !bound(l)).map((l) => l.path));
}

/**
 * Refuses a procedure that could lose the secret for good unless everyone it names consented (D8).
 * @param {any} meta with final_loss: {procedure digest: {person: ISO time}}
 * @param {any} procedure
 * @param {Record<string, any[]>} peopleKeys
 */
export function checkFinalLoss(meta, procedure, peopleKeys) {
  if (!canBeLost(procedure, peopleKeys)) return;
  const consented = meta.final_loss?.[digestOf(procedure)] || {};
  const missing = people(procedure).filter((p) => !consented[p]);
  check(!missing.length, 409, 'final_loss_consent', `Only device-bound keys can open this, so losing them loses the secret for good. Everyone named must agree first; waiting for ${missing.join(', ')}`, { missing });
}

/** At most this many procedures wait for final-loss consent at once; older ones are dropped. */
const MAX_ASKED = 4;

/**
 * Procedures waiting for everyone's final-loss consent (D8), so each person they name can read what
 * they are agreeing to and agree from their own device. A procedure in force is no longer waiting.
 * @param {any} meta
 * @param {any} current the procedure in force, if any
 */
export function finalLossView(meta, current) {
  const inForce = current ? digestOf(current) : null;
  return Object.entries(meta.final_loss_asked || {}).filter(([digest]) => digest !== inForce).map(([digest, procedure]) => {
    const consented = Object.keys(meta.final_loss?.[digest] || {});
    return { digest, procedure, consented, missing: people(procedure).filter((p) => !consented.includes(p)) };
  });
}

/** Methods of SecretRecord for keys and bindings. */
/** @type {ThisType<import('./secret.js').SecretRecord> & Record<string, Function>} */
export const binding = {
  /**
   * A custodian agrees that a procedure may lose the secret for good (D8, R6.8).
   * @param {string} account
   * @param {any} procedure
   */
  async consentFinalLoss(account, procedure) {
    const meta = await this.meta();
    const me = actorOf(this, meta, account);
    check(procedure && typeof procedure === 'object', 400, 'bad_procedure', 'Send the procedure you agree to');
    const digest = digestOf(procedure);
    meta.final_loss = { ...meta.final_loss, [digest]: { ...meta.final_loss?.[digest], [me]: new Date(this.context.now()).toISOString() } };
    // Kept so the others can see what they are asked to agree to (finalLossView).
    const asked = Object.entries({ ...meta.final_loss_asked, [digest]: procedure });
    meta.final_loss_asked = Object.fromEntries(asked.slice(-MAX_ASKED));
    await this.log(meta, 'custodian.consented_final_loss', { person: me, procedure: digest });
    await this.storage.put('meta', meta);
    return this.view(account);
  },

  /**
   * Announces a custodian's new key to everyone on the secret, and when it may start receiving
   * shares (R6.5). Called by the router when a person registers a key.
   * @param {string} account
   * @param {{key_id: string, label: string, backup_eligible: boolean}} key
   */
  async keyAdded(account, key) {
    const meta = await this.meta();
    const me = this.personOf(meta, account);
    const now = this.context.now();
    meta.key_announced = { ...meta.key_announced, [key.key_id]: now };
    const from = new Date(now + TRANSFER_DELAY_MS).toISOString();
    await this.log(meta, 'custodian.key_added', { person: me, key_id: key.key_id, label: key.label, transferable: !!key.backup_eligible, receives_from: from });
    await this.storage.put('meta', meta);
  },

  /**
   * Stops serving shares wrapped to a key at once, and records it (R6.7). Called by the router when
   * a person disables a key.
   * @param {string} account
   * @param {string} keyId
   */
  async keyDisabled(account, keyId) {
    const meta = await this.meta();
    const me = this.personOf(meta, account);
    meta.disabled_keys = [...new Set([...(meta.disabled_keys || []), keyId])];
    await this.log(meta, 'custodian.key_disabled', { person: me, key_id: keyId });
    await this.storage.put('meta', meta);
  },

  /**
   * The keys a client should deal to for this secret's next version.
   * @param {string} account
   * @param {Record<string, any[]>} peopleKeys
   */
  async receivers(account, peopleKeys) {
    const meta = await this.meta();
    this.personOf(meta, account);
    return receivingKeys(peopleKeys, meta.version ? await this.version(meta.version) : null, this.context.now(), meta.key_announced);
  },
};
