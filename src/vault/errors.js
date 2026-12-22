import { errorCode } from './error-codes.js';

/** An error the API returns as JSON with a status and a stable code. */
export class VaultError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/**
 * Creates a local error with the status and public code declared for `key`.
 * @param {string} key
 * @param {string} message
 * @param {Record<string, unknown>} [details]
 */
export function apiError(key, message, details) {
  const { status, code } = errorCode(key);
  return new VaultError(status, code, message, details);
}

/**
 * Writes a declared error using the router's JSON responder.
 * @param {(body: object, status: number) => Response} json
 * @param {string} key
 * @param {string} message
 */
export function respondError(json, key, message) {
  const { code, status } = errorCode(key);
  return json({ error: message, code }, status);
}

/**
 * Throws the declared API error unless `condition` holds.
 * @param {unknown} condition
 * @param {string} key
 * @param {string} message
 * @param {Record<string, unknown>} [details]
 */
export function check(condition, key, message, details) {
  if (!condition) throw apiError(key, message, details);
}
