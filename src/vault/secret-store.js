/** Storage of one vault secret. Keys and serialized records are shared with existing deployments. */
const META = 'meta';
const AUDIT = 'a:';
const REQUEST = 'r:';
const VERSION = 'v:';
const CONTRIBUTION = 'c:';
const DOCUMENT = 'd:';
const GENERATION = 'g:';
const DURESS = 'duress:';
const GATE_KEY = 'gate-key';
const GATE_ALARM = 'gate-alarm:';

const pad = (number, width) => String(number).padStart(width, '0');
const versionKey = (number) => VERSION + pad(number, 6);
const contributionPrefix = (digest) => `${CONTRIBUTION}${digest}:`;

/**
 * @typedef {{seq: number, hash: string}} AuditHead
 * @typedef {{account: string | null, name: string, invite: string | null, role?: string}} Custodian
 * @typedef {{id: string, label: string, type?: string, owner: string, status: 'draft' | 'active' | 'destroyed',
 *   version: number, head: AuditHead | null, created_at: string, custodians: Record<string, Custodian>,
 *   uses: {at: string, digest: string}[], paid_until?: string, destroyed_at?: string, delete_after?: string,
 *   anchors?: Record<string, {name: string, account: string, device: string, key_id: string, public_key: string, senses?: true}>,
 *   checkins?: Record<string, string>, disabled_keys?: string[], key_announced?: Record<string, number>,
 *   final_loss?: Record<string, Record<string, string>>, final_loss_asked?: Record<string, object>,
 *   place?: {digest: string, seals: Record<string, string>}, health?: Record<string, string>,
 *   handoff?: {from: string, to: string, until: number, digest: string},
 *   generating?: {procedure: any, keys: any, people: string[], contributed: string[], started_at: string, place_seals?: Record<string, string>},
 *   gate?: string, use?: {block: number, units: number, since: number, paid_at?: number}}} SecretMeta
 * @typedef {{id: string, status: 'purged', head: AuditHead | null, destroyed_at?: string, purged_at: string}} PurgedMeta
 * @typedef {{get: Function, put: Function, list: Function, delete: Function, getAlarm: Function, setAlarm: Function}} Storage
 */

/**
 * Initial metadata. Older live records may lack optional fields added by later versions.
 * @param {{id: string, label: string, type: string, account: string, person: string, name: string, now: number}} input
 * @returns {SecretMeta}
 */
export function draftMeta({ id, label, type, account, person, name, now }) {
  return {
    id, label, type, owner: account, status: 'draft', version: 0, head: null, created_at: new Date(now).toISOString(),
    custodians: { [person]: { account, name, invite: null } }, uses: [],
  };
}

/** Named reads and writes over a secret's Durable Object storage. */
export class SecretStore {
  #storage;

  /** @param {Storage} storage */
  constructor(storage) {
    this.#storage = storage;
  }

  /** @returns {Promise<SecretMeta | PurgedMeta | undefined>} */
  readMeta() { return this.#storage.get(META); }

  /** @param {SecretMeta} meta */
  saveMeta(meta) { return this.#storage.put(META, meta); }

  readVersion(number) { return this.#storage.get(versionKey(number)); }
  saveVersion(number, version) { return this.#storage.put(versionKey(number), version); }

  readRequest(digest) { return this.#storage.get(REQUEST + digest); }
  saveRequest(digest, request) { return this.#storage.put(REQUEST + digest, request); }
  async requests() { return [...(await this.#storage.list({ prefix: REQUEST })).values()]; }

  readDocument(id) { return this.#storage.get(DOCUMENT + id); }
  saveDocument(id, document) { return this.#storage.put(DOCUMENT + id, document); }
  async documents() { return [...(await this.#storage.list({ prefix: DOCUMENT })).values()]; }

  readGeneration(person) { return this.#storage.get(GENERATION + person); }
  saveGeneration(person, part) { return this.#storage.put(GENERATION + person, part); }
  deleteGeneration(person) { return this.#storage.delete(GENERATION + person); }

  async contributions(digest) {
    return [...(await this.#storage.list({ prefix: contributionPrefix(digest) })).values()];
  }

  saveContribution(digest, from, contribution) {
    return this.#storage.put(contributionPrefix(digest) + from, contribution);
  }

  readDuressAlert(person) { return this.#storage.get(DURESS + person); }
  saveDuressAlert(person, alert) { return this.#storage.put(DURESS + person, alert); }

  async auditAfter(sequence) {
    return [...(await this.#storage.list({ prefix: AUDIT })).values()].filter((entry) => entry.seq > sequence);
  }

  appendAudit(entry) { return this.#storage.put(AUDIT + pad(entry.seq, 9), entry); }

  gateKey() { return this.#storage.get(GATE_KEY); }
  saveGateKey(key) { return this.#storage.put(GATE_KEY, key); }
  saveGateAlarm(digest, at) { return this.#storage.put(GATE_ALARM + digest, at); }
  clearGateAlarm(digest) { return this.#storage.delete(GATE_ALARM + digest); }
  async gateAlarms() { return new Map([...(await this.#storage.list({ prefix: GATE_ALARM }))].map(([key, at]) => [key.slice(GATE_ALARM.length), at])); }

  renewalAlarm() { return this.#storage.getAlarm(); }
  setRenewalAlarm(at) { return this.#storage.setAlarm(at); }

  /** Retires the shares kept in every version up through the one replaced by a change. */
  async retireShares(through) {
    for (const [key, version] of await this.#storage.list({ prefix: VERSION })) {
      if (version.version <= through && version.shares.length) await this.#storage.put(key, { ...version, shares: [] });
    }
  }

  /** Removes version secrets, contributions and document metadata while retaining tombstones. */
  async destroyContents(at) {
    const versions = [];
    for (const [key, version] of await this.#storage.list({ prefix: VERSION })) {
      versions.push(version.version);
      await this.#storage.put(key, { version: version.version, procedure: version.procedure, created_at: version.created_at, destroyed: true, shares: [] });
    }
    await this.#deletePrefix(CONTRIBUTION);
    for (const [key, document] of await this.#storage.list({ prefix: DOCUMENT })) {
      await this.#storage.put(key, { id: document.id, deleted_at: at });
    }
    return versions;
  }

  /** After retention, removes the remaining records and keeps only audit digests and a tombstone. */
  async purge(meta, now) {
    for (const prefix of [REQUEST, VERSION, CONTRIBUTION, DOCUMENT, GENERATION, GATE_ALARM]) await this.#deletePrefix(prefix);
    for (const [key, entry] of await this.#storage.list({ prefix: AUDIT })) {
      await this.#storage.put(key, { seq: entry.seq, prev: entry.prev, hash: entry.hash });
    }
    await this.#storage.delete(GATE_KEY);
    const tombstone = { id: meta.id, status: 'purged', head: meta.head, destroyed_at: meta.destroyed_at, purged_at: new Date(now()).toISOString() };
    await this.#storage.put(META, tombstone);
  }

  async #deletePrefix(prefix) {
    for (const key of (await this.#storage.list({ prefix })).keys()) await this.#storage.delete(key);
  }
}
