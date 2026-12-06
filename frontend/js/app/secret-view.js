/**
 * One secret: custodians and invitations while it is being set up, the procedure builder with its
 * plain-language preview (R2.7), and once active, what it takes to use it and its requests.
 */
import { bytesToHex } from '@noble/hashes/utils.js';
import { describeProcedure, validateProcedure } from '/lib/packages/core/procedure.js';
import { deal } from '/lib/packages/core/vault-crypto.js';
import { generateKeyPair } from '/lib/packages/core/hpke.js';
import { h, show } from './dom.js';
import { api } from './session.js';
import { saveRequestKey } from './store.js';
import { act, route } from './main.js';

const STATES = { open: 'waiting for approvals', ready: 'approved', released: 'revealed', rehearsed: 'drill done', denied: 'denied', vetoed: 'vetoed', expired: 'expired', cancelled: 'cancelled' };

/** The procedure a builder form describes. */
export function buildProcedure({ people, rule, k, selfApproval }) {
  const of = people.map((person) => ({ person }));
  const require = of.length === 1 ? of[0] : rule === 'all' ? { all: of } : rule === 'any' ? { any: of } : { threshold: k, of };
  return { format: 'notjustme-procedure/1', id: 'main', label: 'Main', require, ...(selfApproval ? { self_approval: true } : {}) };
}

function inviteForm(secret) {
  const id = h('input#invite-id', { required: true, pattern: '[a-z0-9][a-z0-9_\\-]{0,63}', placeholder: 'wife' });
  const name = h('input#invite-name', { required: true, maxlength: 80, placeholder: 'Their name' });
  const out = h('div.invite-result');
  return h('form', { onsubmit: async (e) => {
    e.preventDefault();
    const { person, code } = await act('Inviting', () => api('POST', `/secrets/${secret.id}/invites`, { body: { person: id.value, name: name.value } }));
    const link = `${location.origin}/app/#/join/${secret.id}/${code}`;
    out.replaceChildren(h('p', null, `Give this link to ${name.value} yourself, in person or by a message they expect. It works once.`), h('input.link', { readonly: true, value: link, 'aria-label': `Invitation link for ${person}` }));
    id.value = '';
    name.value = '';
  } },
  h('h3', null, 'Invite someone'),
  h('label', { for: 'invite-id' }, 'Short id'), id,
  h('label', { for: 'invite-name' }, 'Name'), name,
  h('button', { type: 'submit' }, 'Create invitation'), out);
}

function builder(secret) {
  const joined = secret.custodians.filter((c) => c.joined);
  const boxes = joined.map((c) => h('input', { type: 'checkbox', value: c.id, checked: true, id: `p-${c.id}` }));
  const rule = h('select#rule', null, h('option', { value: 'all' }, 'All of them'), h('option', { value: 'threshold' }, 'At least…'), h('option', { value: 'any' }, 'Any one of them'));
  const k = h('input#k', { type: 'number', min: 1, value: Math.min(2, joined.length), max: Math.max(1, joined.length), 'aria-label': 'How many must approve' });
  const self = h('input#self', { type: 'checkbox' });
  const value = h('textarea#value', { required: true, rows: 3, maxlength: 4000, autocomplete: 'off', spellcheck: 'false' });
  const preview = h('ul.preview', { 'aria-live': 'polite' });
  const names = Object.fromEntries(secret.custodians.map((c) => [c.id, c.name]));
  const current = () => buildProcedure({ people: boxes.filter((b) => b.checked).map((b) => b.value), rule: rule.value, k: Number(k.value), selfApproval: self.checked });
  const update = () => {
    k.hidden = rule.value !== 'threshold';
    k.disabled = k.hidden;
    const people = boxes.filter((b) => b.checked);
    if (!people.length) return preview.replaceChildren(h('li', null, 'Choose at least one person.'));
    const p = current();
    const problems = validateProcedure(p);
    preview.replaceChildren(...(problems.length ? problems.map((x) => h('li.warn', null, x.message)) : describeProcedure(p, names).map((line) => h('li', null, line))));
  };
  [rule, k, self, ...boxes].forEach((el) => el.addEventListener('input', update));
  update();
  return h('form', { onsubmit: async (e) => {
    e.preventDefault();
    await act('Locking the secret', async () => {
      const procedure = current();
      const keys = await api('GET', `/secrets/${secret.id}/keys`);
      const dealt = deal({ secret: secret.id, version: 1, procedure, value: new TextEncoder().encode(value.value), keys });
      value.value = '';
      await api('POST', `/secrets/${secret.id}/versions`, { body: { procedure, ...dealt } });
    });
    route();
  } },
  h('h3', null, 'Who must approve each use?'),
  h('fieldset', null, h('legend', null, 'People'), joined.map((c, i) => h('label.check', { for: `p-${c.id}` }, boxes[i], ` ${c.name}`))),
  h('label', { for: 'rule' }, 'How many of them'), rule, k,
  h('label.check', { for: 'self' }, self, ' The person asking may approve their own request'),
  h('h3', null, 'In plain words'), preview,
  h('label', { for: 'value' }, 'The secret (a PIN, a password, a short note)'), value,
  h('p.small', null, 'It is encrypted in this browser. The vault, devicebasedauth.org and every custodian hold only pieces of the key.'),
  h('button.primary', { type: 'submit' }, 'Lock it'));
}

function askForm(secret) {
  const purpose = h('input#purpose', { required: true, maxlength: 500, placeholder: 'Pay the property tax' });
  const drill = h('input#drill', { type: 'checkbox' });
  return h('form', { onsubmit: async (e) => {
    e.preventDefault();
    const eph = generateKeyPair();
    const view = await act('Asking', async () => {
      const opened = await api('POST', `/secrets/${secret.id}/requests`, { body: { kind: drill.checked ? 'drill' : 'reveal', purpose: purpose.value, ephemeral_key: bytesToHex(eph.publicKey) } });
      await saveRequestKey(opened.digest, eph.secretKey);
      return opened;
    });
    location.hash = `#/s/${secret.id}/r/${view.digest}`;
  } },
  h('h3', null, 'Ask to use it'),
  h('label', { for: 'purpose' }, 'What for? Everyone who approves sees this.'), purpose,
  h('label.check', { for: 'drill' }, drill, ' Drill only: check the approvals, reveal nothing'),
  h('button.primary', { type: 'submit' }, 'Ask'));
}

/** @param {string} id @param {any} me */
export async function secretView(id, me) {
  const secret = await api('GET', `/secrets/${id}`);
  const people = h('ul', null, secret.custodians.map((c) => h('li', null, c.name, c.id === secret.me ? ' (you)' : '', c.joined ? '' : ' (invited)')));
  if (secret.status === 'draft') {
    return show(
      h('h1', { tabindex: -1 }, secret.label), h('p.badge', null, 'Setting up'),
      h('h2', null, 'Custodians'), people,
      secret.owner ? [inviteForm(secret), builder(secret)] : h('p', null, 'The owner is still choosing who must approve.'),
    );
  }
  const { requests } = await api('GET', `/secrets/${id}/requests`);
  const names = Object.fromEntries(secret.custodians.map((c) => [c.id, c.name]));
  return show(
    h('h1', { tabindex: -1 }, secret.label),
    h('h2', null, 'What it takes to use it'), h('ul.preview', null, secret.description.map((line) => h('li', null, line))),
    h('h2', null, 'Custodians'), people,
    askForm(secret),
    h('h2', null, 'Requests'),
    requests.length
      ? h('ul.cards', null, requests.map((r) => h('li', null,
        h('a', { href: `#/s/${id}/r/${r.digest}` }, `${names[r.requester] || r.requester}: ${r.purpose}`), ' ',
        h('span.badge', { dataset: { state: r.state } }, STATES[r.state] || r.state),
        r.state === 'open' && r.requester !== secret.me && !r.my_answer ? h('strong', null, ' Needs your answer') : null)))
      : h('p', null, 'No requests yet.'),
    h('p.small', null, `You are signed in as ${me.name}.`),
  );
}
