/**
 * A person's record (one per DBA account, in a CustodianDO): their display name, their registered
 * leaf keys and the secrets they belong to. Leaf public keys are registered from the device whose
 * authenticator derives them (spec/keys.md §2).
 */
import { check } from './errors.js';
import { MAX_SUBSCRIPTIONS } from './push.js';
import { billingMethods } from './billing.js';
import { pinMethods } from './duress.js';
import { emailMethods, emailView } from './person-email.js';
import { tallyClient } from './tally.js';

const MAX_KEYS = 16;
const HEX_POINT = /^04[0-9a-f]{128}$/;
/** Where a native app's leaf key lives (task M1). Claimed by the app until attestation checks it. */
export const HARDWARE = ['secure-enclave', 'strongbox', 'tee'];
const LABEL = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export class PersonRecord {
  /**
   * @param {{get: Function, put: Function}} storage
   * @param {{tally?: ReturnType<typeof tallyClient>, meter?: any, usage?: {add: Function}}} [money] tally, and this object's
   *   meter (src/vault/tally.js); without them nothing can be charged;
   *   and the registry its usage is reported to (src/vault/usage.js)
   */
  constructor(storage, { tally = tallyClient({}), meter = tally.meter(storage), usage } = {}) {
    this.storage = storage;
    this.tally = tally;
    this.meter = meter;
    this.usage = usage;
  }

  async profile(account) {
    return (await this.storage.get('profile')) || { account, name: null, keys: [], secrets: [] };
  }

  async setName(account, name) {
    check(typeof name === 'string' && name.trim().length >= 1 && name.length <= 80, 400, 'bad_name', 'A name is 1–80 characters');
    const p = await this.profile(account);
    p.name = name.trim();
    await this.storage.put('profile', p);
    return p;
  }

  /**
   * Registers a leaf key.
   * @param {string} account
   * @param {string} device the DBA device that registers it
   * @param {{public_key: string, label: string, backup_eligible: boolean, backup_state: boolean, credential_id?: string, hardware?: string, checked?: any}} key
   *   credential_id is the WebAuthn credential (base64url) that derives the key, so any of the
   *   person's devices can ask for it; for a native app's key it is the key's alias on that device.
   *   hardware names where a native key lives; such a key never leaves its device. checked is the
   *   vault's check of its attestation (src/vault/attestation.js), set by the service, never the client
   * @param {number} now ms
   */
  async addKey(account, device, { public_key, label, backup_eligible, backup_state, credential_id, hardware, checked }, now) {
    check(typeof public_key === 'string' && HEX_POINT.test(public_key), 400, 'bad_key', 'public_key must be an uncompressed P-256 point in hex');
    check(typeof label === 'string' && LABEL.test(label), 400, 'bad_label', 'label must be a lowercase id such as "phone"');
    check(credential_id === undefined || (typeof credential_id === 'string' && /^[A-Za-z0-9_-]{16,1400}$/.test(credential_id)), 400, 'bad_credential_id', 'credential_id must be base64url');
    check(hardware === undefined || HARDWARE.includes(hardware), 400, 'bad_hardware', `hardware must be one of ${HARDWARE.join(', ')}`);
    check(hardware === undefined || (!backup_eligible && !backup_state), 400, 'bad_hardware', 'A hardware key cannot be backed up');
    const p = await this.profile(account);
    check(p.keys.length < MAX_KEYS, 409, 'too_many_keys', `At most ${MAX_KEYS} keys`);
    check(!p.keys.some((k) => k.public_key === public_key), 409, 'key_exists', 'That key is already registered');
    check(!p.keys.some((k) => k.label === label), 409, 'label_exists', `A key labelled ${label} is already registered`);
    // An attested key's hardware is what its attestation says; otherwise it is the app's claim.
    const proof = !hardware ? {} : checked?.attested ? { hardware: checked.hardware, attested: checked.attested } : { hardware, attested: false, ...(checked ? { attestation_problem: checked.attestation_problem } : {}) };
    const key = { key_id: `key_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`, label, public_key, credential_id: credential_id || null, device, backup_eligible: !!backup_eligible, backup_state: !!backup_state, ...proof, created_at: new Date(now).toISOString() };
    p.keys.push(key);
    await this.storage.put('profile', p);
    return key;
  }

  /**
   * Disables a lost or stolen device's key at once (R6.7). Its label stays taken, so no other key can
   * stand in for a binding to it (R6.3).
   * @param {string} account
   * @param {string} keyId
   * @param {number} now ms
   */
  async disableKey(account, keyId, now) {
    const p = await this.profile(account);
    const key = p.keys.find((k) => k.key_id === keyId);
    check(key, 404, 'unknown_key', 'No such key');
    key.disabled_at ||= new Date(now).toISOString();
    await this.storage.put('profile', p);
    return key;
  }

  /**
   * Registers a browser for Web Push notices (an already cleaned PushSubscription).
   * @param {string} account
   * @param {{endpoint: string, keys: {p256dh: string, auth: string}}} subscription
   * @param {string} device the DBA device that registered it
   */
  async addSubscription(account, subscription, device) {
    const p = await this.profile(account);
    p.subscriptions ||= [];
    p.subscriptions = p.subscriptions.filter((s) => s.endpoint !== subscription.endpoint);
    check(p.subscriptions.length < MAX_SUBSCRIPTIONS, 409, 'too_many_subscriptions', `At most ${MAX_SUBSCRIPTIONS} browsers get notices; remove one first`);
    const entry = { id: `sub_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`, ...subscription, device };
    p.subscriptions.push(entry);
    await this.storage.put('profile', p);
    return { id: entry.id };
  }

  /**
   * Erases everything this record holds about the person (task M2): name, keys, notice
   * registrations, PINs and history. Money stays in tally, so what is spent is settled and what
   * is owed is paid back first, or nothing is erased. The caller checks first that no secret still needs them.
   * Records of secrets they took part in stay with those secrets, for as long as P8 keeps them.
   */
  async erase() {
    const { settled } = await this.settle(Date.now(), { all: true });
    check(settled, 503, 'ledger_unavailable', 'Your last charges could not be settled yet. Nothing was erased; try again shortly.');
    await this.storage.deleteAlarm();
    for (const key of (await this.storage.list()).keys()) await this.storage.delete(key);
    return { erased: true };
  }

  async removeSubscription(account, id) {
    const p = await this.profile(account);
    p.subscriptions = (p.subscriptions || []).filter((s) => s.id !== id);
    await this.storage.put('profile', p);
    return { ok: true };
  }

  async addSecret(account, secret) {
    const p = await this.profile(account);
    if (!p.secrets.includes(secret)) p.secrets.push(secret);
    await this.storage.put('profile', p);
  }
}

// The prepaid balance (src/vault/billing.js).
Object.assign(PersonRecord.prototype, billingMethods, pinMethods, emailMethods);

/** What a person is shown of their own record: their address, but never a pending code's hash. */
export function ownProfile({ email, email_pending: pending, email_codes: _, ...profile }) {
  return { ...profile, email: emailView(email), ...(pending ? { email_pending: pending.address } : {}) };
}
