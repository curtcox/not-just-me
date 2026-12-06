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

/**
 * An anchor's private key, kept in this browser so the anchor can release its share unattended.
 * The device is dedicated to the place; anyone who takes it and signs in as its owner holds the place
 * share, which is one share among several (master plan §3.3).
 * @param {string} secret @param {string} anchor @param {Uint8Array} secretKey
 */
export const saveAnchorKey = (secret, anchor, secretKey) => run('readwrite', (s) => s.put(secretKey, `anchor:${secret}:${anchor}`));
/** @param {string} secret @param {string} anchor @returns {Promise<Uint8Array | undefined>} */
export const loadAnchorKey = (secret, anchor) => run('readonly', (s) => s.get(`anchor:${secret}:${anchor}`));
