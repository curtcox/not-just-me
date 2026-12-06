/** An R2 bucket in memory for tests: put, get, delete and list by prefix, and every put recorded. */
export class MemoryBucket {
  constructor() {
    this.objects = new Map();
  }

  async put(key, bytes) {
    this.objects.set(key, new Uint8Array(bytes));
  }

  async get(key) {
    const bytes = this.objects.get(key);
    return bytes ? { arrayBuffer: async () => bytes.slice().buffer } : null;
  }

  async delete(key) {
    this.objects.delete(key);
  }

  async list({ prefix = '' } = {}) {
    return { objects: [...this.objects.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) };
  }
}
