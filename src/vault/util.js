/** Small helpers shared by the secret record's modules. */
import { effectiveTree } from '../../packages/core/src/procedure.js';
import { leaves } from '../../packages/core/src/sharing.js';

/** A number zero-padded to a width, for storage keys that sort. */
export const pad = (n, width) => String(n).padStart(width, '0');

/** The people a procedure names, once each. */
export const people = (procedure) => [...new Set(leaves(effectiveTree(procedure)).filter((l) => l.holder.startsWith('person:')).map((l) => l.holder.slice(7)))];
