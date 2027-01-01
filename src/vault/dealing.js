/**
 * Checking a dealing before it is stored as a version (spec/keys.md §3, §6). The vault cannot see the
 * value or the data key, but it checks everything it can: the procedure, a wrapped share for every
 * receiving key of every leaf and nothing else, Feldman commitments that describe one consistent
 * dealing, its own share against them, and a fingerprint that every later version keeps.
 */
import { hexToBytes } from '@noble/hashes/utils.js';
import {
  anchored, approverHolders, effectiveTree, validateProcedure, leaves, unwrapShare, receiversOf, GROUPS,
  commitmentsFromJson, verifyDealing, verifyShare,
} from '../../packages/core/index.js';
import { groupOf } from './util.js';
import { apiError, check } from './errors.js';

import { PROCEDURE_ONLY } from '../../packages/core/index.js';

const HEX = /^[0-9a-f]+$/;
const MAX_VALUE_HEX = 2 * 8192;
const MAX_COMMITMENTS_CHARS = 64 * 1024;

/**
 * Checks a procedure for a new version of this secret: valid, and naming only joined approvers and
 * paired anchors.
 * @param {any} meta
 * @param {any} procedure
 */
export function checkProcedureFor(meta, procedure) {
  const problems = validateProcedure(procedure, { allowAgents: true });
  check(!problems.length, 'bad_procedure', 'The procedure is not valid', { problems });
  if (anchored(procedure.place)) {
    check(meta.type !== PROCEDURE_ONLY, 'bad_procedure', 'Procedure-only gates cannot use anchors that hold a share');
    const anchor = meta.anchors?.[procedure.place.anchor];
    check(anchor, 'unknown_anchor', `Pair the anchor ${procedure.place.anchor} first`);
    check(procedure.place.strength !== 'sensed' || anchor.senses, 'bad_procedure', `The anchor ${procedure.place.anchor} was not paired to use its camera and microphone`);
  }
  if (procedure.liveness) {
    const watcher = meta.custodians[procedure.liveness.person];
    check(watcher?.account && watcher.role !== 'agent', 'not_custodian', `${procedure.liveness.person} has not joined this secret as a person`);
  }
  for (const [id, holder] of approverHolders(procedure)) {
    const entry = meta.custodians[id];
    const allowed = holder.startsWith('agent:') ? entry?.role === 'agent' && entry.confirmed : entry?.role !== 'agent' && entry?.role !== 'observer';
    check(entry?.account && allowed, 'not_custodian', `${id} has not joined this secret in the named role`);
  }
}

/**
 * The receiving keys each leaf must have a wrapped share for, as "path holder key key_id" lines.
 * @param {any} procedure
 * @param {any} keys as for receiversOf
 */
export function expectedShares(procedure, keys) {
  const recipients = leaves(effectiveTree(procedure)).map((leaf) => ({ leaf, receivers: receiversOf(leaf, keys) }));
  for (const { leaf, receivers } of recipients.filter(({ leaf }) => leaf.holder.startsWith('agent:'))) {
    check(receivers.length === 1, 'bad_key', `No confirmed receiving key for ${leaf.holder}`);
    const reused = recipients.some((other) => other.leaf.holder !== leaf.holder && other.receivers.some((key) => key.public_key === receivers[0].public_key));
    check(!reused, 'bad_key', `The receiving key for ${leaf.holder} already belongs to another holder`);
  }
  return recipients.flatMap(({ leaf, receivers }) => receivers.map((k) => `${leaf.path} ${leaf.holder} ${leaf.key} ${k.key_id}`));
}

/**
 * Checks a dealing and returns the shares to store.
 * @param {{rotation?: boolean, meta: any, version: number, dealing: {procedure: any, ciphertext: any, shares: any[], commitments: any, fingerprint: string}, keys: {vault: {key_id: string, public_key: string, secretKey: Uint8Array}, people: Record<string, any[]>, witnesses: Record<string, any>, anchors: Record<string, any>}, previous: any}} input
 *   keys: the receiving keys, with the vault's own secret key; previous: the version before, if any;
 *   rotation: a new value, so a new fingerprint (R1.6)
 */
export function checkDealing({ meta, version, dealing: { procedure, ciphertext, shares, commitments, fingerprint }, keys, previous, rotation = false }) {
  checkProcedureFor(meta, procedure);
  check(ciphertext && /^[0-9a-f]{24}$/.test(ciphertext.iv) && HEX.test(ciphertext.ct) && ciphertext.ct.length <= MAX_VALUE_HEX, 'bad_ciphertext', 'ciphertext must be {iv, ct} in hex, at most 8 KiB');
  check(Array.isArray(shares), 'bad_shares', 'shares must be a list');
  const tree = effectiveTree(procedure);
  const expected = expectedShares(procedure, keys);
  const given = shares.map((s) => `${s.path} ${s.holder} ${s.key} ${s.key_id}`);
  check(expected.length === given.length && expected.every((e) => given.includes(e)), 'bad_shares', 'shares must hold one wrapped share for each receiving key of each leaf', { expected });
  check(shares.every((s) => typeof s.wrapped === 'string' && HEX.test(s.wrapped) && s.wrapped.length < 512), 'bad_shares', 'wrapped shares must be hex');
  // Verifiable dealing (spec/keys.md §6): one consistent dealing, and the vault's own share in it.
  const group = GROUPS[groupOf(meta)];
  const checks = JSON.stringify(commitments || null).length <= MAX_COMMITMENTS_CHARS ? commitmentsFromJson(commitments, group) : null;
  check(checks && verifyDealing(tree, checks), 'bad_commitments', 'commitments must describe one consistent dealing over the procedure');
  check(typeof fingerprint === 'string' && /^[0-9a-f]{64}$/.test(fingerprint), 'bad_fingerprint', 'fingerprint must be 64 hex digits');
  check(rotation || !previous?.fingerprint || previous.fingerprint === fingerprint, 'fingerprint_changed', 'A new version keeps the value, so it keeps its fingerprint');
  const own = shares.find((s) => s.holder === 'vault');
  let mine;
  try {
    mine = unwrapShare(keys.vault.secretKey, hexToBytes(own.wrapped), { secret: meta.id, version, path: own.path, key: own.key }, group.ORDER);
  } catch {
    throw apiError('bad_vault_share', "The vault's share does not open at its place");
  }
  check(verifyShare(checks, own.path, mine), 'bad_vault_share', "The vault's share does not match the commitments");
  return shares.map(({ path, holder, key, key_id, wrapped }) => ({ path, holder, key, key_id, wrapped }));
}
