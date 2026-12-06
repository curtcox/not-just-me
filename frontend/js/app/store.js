/**
 * Ephemeral request keys, kept in this browser's IndexedDB between opening a request and revealing
 * it (approvers may take hours). Each opens only the shares released for its own request, and is
 * deleted after the reveal.
 */
const DB = 'notjustme';
const STORE = 'request-keys';

function db() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run(mode, fn) {
  const d = await db();
  try {
    return await new Promise((resolve, reject) => {
      const tx = d.transaction(STORE, mode);
      const request = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request?.result);
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    d.close();
  }
}

/** @param {string} digest @param {Uint8Array} secretKey */
export const saveRequestKey = (digest, secretKey) => run('readwrite', (s) => s.put(secretKey, digest));
/** @param {string} digest @returns {Promise<Uint8Array | undefined>} */
export const loadRequestKey = (digest) => run('readonly', (s) => s.get(digest));
/** @param {string} digest */
export const deleteRequestKey = (digest) => run('readwrite', (s) => s.delete(digest));
