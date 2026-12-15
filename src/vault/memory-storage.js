/**
 * The subset of Durable Object storage the vault records use (get, put, delete, list by prefix),
 * in memory. Values are cloned on the way in and out, as DO storage does, so tests catch code that
 * mutates a stored object without putting it back.
 */
export class MemoryStorage {
  constructor() {
    /** @type {Map<string, unknown>} */
    this.data = new Map();
  }

  async get(key) {
    return this.data.has(key) ? structuredClone(this.data.get(key)) : undefined;
  }

  async put(key, value) {
    this.data.set(key, structuredClone(value));
  }

  async delete(key) {
    return this.data.delete(key);
  }

  async getAlarm() {
    return this.alarm ?? null;
  }

  async setAlarm(at) {
    this.alarm = at;
  }

  async deleteAlarm() {
    this.alarm = null;
  }

  /** @param {{prefix?: string, startAfter?: string, limit?: number}} [options] */
  async list({ prefix = '', startAfter, limit } = {}) {
    const keys = [...this.data.keys()].filter((k) => k.startsWith(prefix) && (startAfter === undefined || k > startAfter)).sort().slice(0, limit ?? Infinity);
    return new Map(keys.map((k) => [k, structuredClone(this.data.get(k))]));
  }
}
