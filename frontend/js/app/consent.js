/**
 * Label-bound leaves and final-loss consent in the app (spec/keys.md §7, D8, task L3). A procedure
 * only device-bound keys can open loses the secret for good when those devices are lost, so the vault
 * refuses it until everyone it names has agreed; this asks the person here, and shows the others
 * what they are asked to agree to.
 */
import { describeProcedure } from '/lib/packages/core/procedure.js';
import { h } from './dom.js';
import { act, route } from './main.js';
import { api } from './session.js';

const WARNING = 'Only keys that cannot leave their devices could use this secret. If those devices are lost or broken, the secret is gone for good, and nobody, not even the vault, can get it back.';

/**
 * Each person's key labels, for choosing which of their keys must take part. Anchor keys are left
 * out: they belong to places, not people.
 * @param {string} secret
 * @returns {Promise<Record<string, {label: string, bound: boolean}[]>>}
 */
export async function keyLabels(secret) {
  const { people } = await api('GET', `/secrets/${secret}/keys`);
  const out = {};
  for (const [person, keys] of Object.entries(people || {})) {
    const seen = new Map();
    for (const k of keys) if (!k.label.startsWith('anchor-')) seen.set(k.label, { label: k.label, bound: !k.backup_eligible || !!seen.get(k.label)?.bound });
    out[person] = [...seen.values()];
  }
  return out;
}

/**
 * Runs `fn`; if the vault asks for final-loss consent, asks this person, records their agreement and
 * tries once more. Throws, naming who else must agree, if others still have to.
 * @template T
 * @param {{id: string, me: string, custodians: {id: string, name: string}[]}} secret
 * @param {any} procedure
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withConsent(secret, procedure, fn) {
  try {
    return await fn();
  } catch (error) {
    if (error.code !== 'final_loss_consent') throw error;
    const missing = error.details?.missing || [];
    if (missing.includes(secret.me)) {
      if (!confirm(`${WARNING}\n\nDo you agree?`)) throw new Error('Not changed: you did not agree to losing it for good.', { cause: error });
      await api('POST', `/secrets/${secret.id}/consent`, { body: { procedure } });
    }
    const others = missing.filter((p) => p !== secret.me);
    if (!others.length) return fn();
    const names = Object.fromEntries(secret.custodians.map((c) => [c.id, c.name]));
    throw new Error(`Waiting for ${others.map((p) => names[p] || p).join(', ')} to agree on their own devices that it could be lost for good. Try again once they have.`, { cause: error });
  }
}

/**
 * Procedures this person is asked to agree may lose the secret for good, with a button to agree.
 * @param {any} secret the secret's view, with final_loss
 */
export function consentBlock(secret) {
  const mine = (secret.final_loss || []).filter((f) => f.missing.includes(secret.me));
  if (!mine.length) return null;
  const names = Object.fromEntries(secret.custodians.map((c) => [c.id, c.name]));
  return h('section#final-loss', null, h('h2', null, 'Agree that it could be lost for good?'),
    mine.map((f) => h('div.card', null,
      h('p.warn', null, WARNING),
      h('p', null, `${f.consented.map((p) => names[p] || p).join(', ') || 'Nobody'} agreed so far. The procedure:`),
      h('ul.preview', null, describeProcedure(f.procedure, names).map((line) => h('li', null, line))),
      h('button', { onclick: async () => {
        await act('Agreeing', () => api('POST', `/secrets/${secret.id}/consent`, { body: { procedure: f.procedure } }));
        route();
      } }, 'I agree'))));
}
