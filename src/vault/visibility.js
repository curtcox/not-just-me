/**
 * Visibility separate from approval (task L5, R10.3, R10.4). An **observer** sees the secret's
 * procedure, requests and audit chain, but cannot ask, answer, veto or be named in a procedure. The
 * owner can stop anyone the procedure does not name from seeing the secret, at once; removing someone
 * the procedure names is a procedure change (spec/changes.md §2) first.
 */
import { check } from './errors.js';
import { people } from './util.js';

/** Roles a custodian can have. */
export const ROLES = ['approver', 'observer'];

/**
 * The caller's person id, refusing observers: for anything but looking.
 * @param {any} record the SecretRecord
 * @param {any} meta
 * @param {string} account
 */
export function actorOf(record, meta, account) {
  const me = record.personOf(meta, account);
  check(meta.custodians[me].role !== 'observer', 'observer', 'You can see this secret, but not ask, approve or stop requests');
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
