/** Small helpers shared by the secret record's modules. */
/** The people a procedure names, once each. */
export { approversOf as people } from '../../packages/core/index.js';

import { PROCEDURE_ONLY } from '../../packages/core/index.js';

/** The supported kinds of vault secret. */
export const TYPES = ['value', 'decryption-key', 'signing-key', PROCEDURE_ONLY];

/** The group a secret's shares live in: Ed25519 for signing keys, P-256 otherwise. */
export const groupOf = (meta) => (meta.type === 'signing-key' ? 'ed25519' : 'p256');
