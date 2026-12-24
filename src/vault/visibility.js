/**
 * Visibility separate from approval (task L5, R10.3, R10.4). An **observer** sees the secret's
 * procedure, requests and audit chain, but cannot ask, answer, veto or be named in a procedure. The
 * owner can stop anyone the procedure does not name from seeing the secret, at once; removing someone
 * the procedure names is a procedure change (spec/changes.md §2) first.
 */
import { check } from './errors.js';
import { people } from './util.js';

/** Roles a custodian can have. */
export const ROLES = ['approver', 'observer', 'agent'];

/** The protocol holder for a confirmed approver. */
export const holderOf = (meta, id) => `${meta.custodians[id]?.role === 'agent' ? 'agent' : 'person'}:${id}`;

const matchesAgent = (entry, auth) => entry.device === auth?.device && entry.deviceKey === auth?.deviceKey;

/** The requesting device may receive only the wrapped shares it is entitled to read. */
export function visibleHolder(meta, id, auth) {
  const entry = meta.custodians[id];
  return entry.role === 'agent' && !matchesAgent(entry, auth) ? null : holderOf(meta, id);
}

/** The ID of a person or agent holder, or null for an independent witness. */
export const approverId = (holder) => /^(person|agent):(.+)$/.exec(holder)?.[2] ?? null;

/** Shows a pending device binding only to the owner who can confirm it. */
export function custodianView(id, entry, owner) {
  const { role = 'approver', name, account, device, deviceKey, key_id, confirmed } = entry;
  const pending = role === 'agent' && !confirmed;
  return { id, name, role, joined: !!account && !pending, ...(owner && pending && account ? { candidate: { account, device, deviceKey, key_id } } : {}) };
}

/**
 * The caller's person id, refusing observers: for anything but looking.
 * @param {any} record the SecretRecord
 * @param {any} meta
 * @param {string} account
 */
export function actorOf(record, meta, account, auth) {
  const me = record.personOf(meta, account);
  const entry = meta.custodians[me];
  check(entry.role !== 'observer', 'observer', 'You can see this secret, but not ask, approve or stop requests');
  check(entry.role !== 'agent' || (matchesAgent(entry, auth) && !meta.disabled_keys?.includes(entry.key_id)), 'forbidden', 'An agent can act only from its confirmed device and only on existing requests');
  return me;
}

/** Methods of SecretRecord for who can see a secret. */
/**
 * Stops someone seeing the secret at once (R10.3): an observer, or a custodian the procedure in
 * force no longer names. Their invitation, if unused, ends too.
 * @param {import('./secret.js').SecretRecord} record
 * @param {string} account the owner
 * @param {string} person
 */
export async function removeCustodian(record, account, person) {
  const meta = await record.meta();
  check(meta.owner === account, 'owner_only', 'Only the owner removes people');
  const entry = meta.custodians[person];
  check(entry && entry.account !== meta.owner, 'unknown_person', 'No such person, or it is you');
  if (meta.version) {
    const { procedure } = await record.version(meta.version);
    check(!people(procedure).includes(person) && procedure.liveness?.person !== person, 'named_in_procedure', `${entry.name} is named in the procedure; change it first`);
  }
  delete meta.custodians[person];
  await record.log(meta, 'custodian.removed', { person, role: entry.role || 'approver' });
  await record.store.saveMeta(meta);
  return record.view(account);
}
