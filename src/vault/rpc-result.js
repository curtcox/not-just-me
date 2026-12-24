import { VaultError } from './errors.js';

/**
 * Preserve application errors as data across the Durable Object RPC boundary.
 * @param {() => Promise<unknown>} invoke
 */
export async function rpcResult(invoke) {
  try {
    return { ok: true, value: await invoke() };
  } catch (error) {
    if (error instanceof VaultError) return { ok: false, status: error.status, code: error.code, message: error.message, details: error.details };
    throw error;
  }
}
