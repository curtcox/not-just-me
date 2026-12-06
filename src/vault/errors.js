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

/** Throws a VaultError unless `condition` holds. */
export function check(condition, status, code, message, details) {
  if (!condition) throw new VaultError(status, code, message, details);
}
