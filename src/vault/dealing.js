/**
 * Checking a dealing before it is stored as a version (spec/keys.md §3, §6). The vault cannot see the
 * value or the data key, but it checks everything it can: the procedure, a wrapped share for every
 * receiving key of every leaf and nothing else, Feldman commitments that describe one consistent
 * dealing, its own share against them, and a fingerprint that every later version keeps.
 */
import { hexToBytes } from '@noble/hashes/utils.js';
import { effectiveTree, validateProcedure } from '../../packages/core/src/procedure.js';
import { leaves } from '../../packages/core/src/sharing.js';
import { unwrapShare } from '../../packages/core/src/keys.js';
import { receiversOf } from '../../packages/core/src/vault-crypto.js';
import { GROUPS, commitmentsFromJson, verifyDealing, verifyShare } from '../../packages/core/src/vss.js';
import { groupOf } from './util.js';
import { check, VaultError } from './errors.js';

const HEX = /^[0-9a-f]+$/;
const MAX_VALUE_HEX = 2 * 8192;
const MAX_COMMITMENTS_CHARS = 64 * 1024;

/**
 * Checks a procedure for a new version of this secret: valid, and naming only joined approvers and
 * paired anchors.
 * @param {any} meta
 * @param {any} procedure
 * @param {(procedure: any) => string[]} people
 */
export function checkProcedureFor(meta, procedure, people) {
  const problems = validateProcedure(procedure);
  check(!problems.length, 400, 'bad_procedure', 'The procedure is not valid', { problems });
  if (procedure.place?.strength === 'witnessed') check(meta.anchors?.[procedure.place.anchor], 400, 'unknown_anchor', `Pair the anchor ${procedure.place.anchor} first`);
  if (procedure.liveness) check(meta.custodians[procedure.liveness.person]?.account, 400, 'not_custodian', `${procedure.liveness.person} has not joined this secret`);
  for (const p of people(procedure)) check(meta.custodians[p]?.account && meta.custodians[p].role !== 'observer', 400, 'not_custodian', `${p} has not joined this secret as an approver`);
}

/**
 * The receiving keys each leaf must have a wrapped share for, as "path holder key key_id" lines.
 * @param {any} procedure
 * @param {any} keys as for receiversOf
 */
export const expectedShares = (procedure, keys) => leaves(effectiveTree(procedure)).flatMap((leaf) => receiversOf(leaf, keys).map((k) => `${leaf.path} ${leaf.holder} ${leaf.key} ${k.key_id}`));

/**
 * Checks a dealing and returns the shares to store.
 * @param {{rotation?: boolean, meta: any, version: number, dealing: {procedure: any, ciphertext: any, shares: any[], commitments: any, fingerprint: string}, keys: {vault: {key_id: string, public_key: string, secretKey: Uint8Array}, people: Record<string, any[]>, witnesses: Record<string, any>, anchors: Record<string, any>}, previous: any, people: (procedure: any) => string[]}} input
 *   keys: the receiving keys, with the vault's own secret key; previous: the version before, if any;
 *   rotation: a new value, so a new fingerprint (R1.6)
 */
export function checkDealing({ meta, version, dealing: { procedure, ciphertext, shares, commitments, fingerprint }, keys, previous, people, rotation = false }) {
  checkProcedureFor(meta, procedure, people);
  check(ciphertext && /^[0-9a-f]{24}$/.test(ciphertext.iv) && HEX.test(ciphertext.ct) && ciphertext.ct.length <= MAX_VALUE_HEX, 400, 'bad_ciphertext', 'ciphertext must be {iv, ct} in hex, at most 8 KiB');
  check(Array.isArray(shares), 400, 'bad_shares', 'shares must be a list');
  const tree = effectiveTree(procedure);
  const expected = [];
  for (const leaf of leaves(tree)) for (const r of receiversOf(leaf, keys)) expected.push(`${leaf.path} ${leaf.holder} ${leaf.key} ${r.key_id}`);
  const given = shares.map((s) => `${s.path} ${s.holder} ${s.key} ${s.key_id}`);
  check(expected.length === given.length && expected.every((e) => given.includes(e)), 400, 'bad_shares', 'shares must hold one wrapped share for each receiving key of each leaf', { expected });
  check(shares.every((s) => typeof s.wrapped === 'string' && HEX.test(s.wrapped) && s.wrapped.length < 512), 400, 'bad_shares', 'wrapped shares must be hex');
  // Verifiable dealing (spec/keys.md §6): one consistent dealing, and the vault's own share in it.
  const group = GROUPS[groupOf(meta)];
  const checks = JSON.stringify(commitments || null).length <= MAX_COMMITMENTS_CHARS ? commitmentsFromJson(commitments, group) : null;
  check(checks && verifyDealing(tree, checks), 400, 'bad_commitments', 'commitments must describe one consistent dealing over the procedure');
  check(typeof fingerprint === 'string' && /^[0-9a-f]{64}$/.test(fingerprint), 400, 'bad_fingerprint', 'fingerprint must be 64 hex digits');
  check(rotation || !previous?.fingerprint || previous.fingerprint === fingerprint, 409, 'fingerprint_changed', 'A new version keeps the value, so it keeps its fingerprint');
  const own = shares.find((s) => s.holder === 'vault');
  let mine;
  try {
    mine = unwrapShare(keys.vault.secretKey, hexToBytes(own.wrapped), { secret: meta.id, version, path: own.path, key: own.key }, group.ORDER);
  } catch {
    throw new VaultError(400, 'bad_vault_share', "The vault's share does not open at its place");
  }
  check(verifyShare(checks, own.path, mine), 400, 'bad_vault_share', "The vault's share does not match the commitments");
  return shares.map(({ path, holder, key, key_id, wrapped }) => ({ path, holder, key, key_id, wrapped }));
}
