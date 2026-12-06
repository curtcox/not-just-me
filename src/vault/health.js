/**
 * Path health and dependency warnings (STATUS L4, R9.8, T5). A drill asks each holder to prove it can
 * open its share (packages/core/src/possession.js); the vault keeps when each person last did. From
 * that it says whether the people proven so far could still open the secret, and who it depends on.
 * The vault, the time witness and anchors are checked by their own pings, so they count as working.
 */
import { effectiveTree } from '../../packages/core/src/procedure.js';
import { coefficients, leaves } from '../../packages/core/src/sharing.js';
import { verifyPossession } from '../../packages/core/src/possession.js';
import { check } from './errors.js';

/**
 * Checks a holder's possession proofs for a drill and returns the paths proven.
 * @param {{r: any, version: any, holder: string, payload: any, digest: string}} input
 */
export function checkPossession({ r, version, holder, payload, digest, group = 'p256' }) {
  check(r.request.kind === 'drill', 409, 'not_a_drill', 'Possession proofs are for drills');
  const mine = new Set(version.shares.filter((s) => s.holder === holder).map((s) => s.path));
  const proofs = Object.entries(payload.proofs || {});
  check(proofs.length >= 1 && proofs.length <= 16, 400, 'bad_proof', 'proofs must map 1 to 16 of your leaf paths to proofs');
  for (const [path, proof] of proofs) {
    check(mine.has(path), 403, 'not_your_share', 'You can prove only your own shares');
    check(version.commitments && verifyPossession({ commitments: version.commitments, path, digest, proof, group }), 400, 'bad_proof', `The proof for ${path} does not check out: that share may no longer open`);
  }
  return proofs.map(([path]) => path);
}

/**
 * What a drill found: the holders it asked who proved they can open their shares, and those who did not.
 * @param {any} version
 * @param {any} r the request
 * @param {string[]} approved people approving it
 */
export function drillResult(version, r, approved) {
  const asked = [...new Set([r.request.requester, ...approved])];
  const holders = new Set(leaves(effectiveTree(version.procedure)).map((l) => l.holder));
  const proven = Object.values(r.proven || {});
  const people = asked.filter((p) => holders.has(`person:${p}`));
  return { proven: people.filter((p) => proven.includes(`person:${p}`)), unproven: people.filter((p) => !proven.includes(`person:${p}`)) };
}

/**
 * The secret's health under its current version.
 * @param {any} meta with health: {"person:x": ISO time last proven}
 * @param {any} version
 * @returns {{people: {person: string, proven_at: string | null}[], proven_paths: boolean, depends_on: string[]}}
 *   proven_paths: whether the people proven so far could open it; depends_on: people without whom nobody could
 */
export function pathHealth(meta, version) {
  const tree = effectiveTree(version.procedure);
  const all = leaves(tree);
  const persons = [...new Set(all.filter((l) => l.holder.startsWith('person:')).map((l) => l.holder.slice(7)))];
  const health = meta.health || {};
  const working = all.filter((l) => !l.holder.startsWith('person:') || health[l.holder]).map((l) => l.path);
  return {
    people: persons.map((person) => ({ person, proven_at: health[`person:${person}`] || null })),
    proven_paths: !!coefficients(tree, working),
    depends_on: persons.filter((p) => !coefficients(tree, all.filter((l) => l.holder !== `person:${p}`).map((l) => l.path))),
  };
}
