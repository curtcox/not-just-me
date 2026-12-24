/**
 * Duress answers and role hand-off in the app (task PL3, spec/requests.md §8, spec/changes.md §5):
 * setting the two approval PINs, choosing who hears about a duress answer on a secret, the alert an
 * alerted custodian sees on a request, and handing a role to another custodian for a while.
 */
import { DAY_MS, SECOND_MS } from '/lib/packages/core/durations.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { generateKeyPair } from '/lib/packages/core/hpke.js';
import { replacePerson } from '/lib/packages/core/procedure.js';
import { h } from './dom.js';
import { api, sendStatement } from './session.js';
import { saveRequestKey } from './store.js';
import { act, route } from './main.js';

const pinField = (id) => h(`input#${id}`, { type: 'password', inputmode: 'numeric', autocomplete: 'off', required: true, pattern: '[0-9]{4,8}', maxlength: 8 });

/** Home: the two approval PINs. */
export function pinSection(me) {
  const current = me.pins_set ? pinField('pin-current') : null;
  const pin = pinField('pin-normal');
  const duress = pinField('pin-duress');
  return h('details#pins', null, h('summary', null, me.pins_set ? 'Your approval PINs' : 'If someone forces you to approve'),
    h('p', null, 'Choose two PINs. Once set, every approval asks for one. Your ordinary PIN approves as usual. Your duress PIN looks exactly the same to anyone watching, but it holds the request for a day, quietly tells the custodians you choose, and lets them stop it.'),
    h('form', { onsubmit: async (e) => {
      e.preventDefault();
      await act('Saving your PINs', () => api('PUT', '/me/pins', { body: { current: current?.value, pin: pin.value, duress_pin: duress.value } }));
      route();
    } },
    current ? [h('label', { for: 'pin-current' }, 'Your current ordinary PIN'), current] : null,
    h('label', { for: 'pin-normal' }, 'Ordinary PIN (4 to 8 digits)'), pin,
    h('label', { for: 'pin-duress' }, 'Duress PIN (different)'), duress,
    h('button', { type: 'submit' }, 'Save PINs')));
}

/** A secret: who hears if this person answers under duress. */
export function duressChooser(secret) {
  const others = secret.custodians.filter((c) => c.joined && c.id !== secret.me && c.role !== 'observer');
  if (!others.length) return null;
  const boxes = others.map((c) => h('input', { type: 'checkbox', value: c.id, checked: secret.my_duress_alert.includes(c.id), id: `alert-${c.id}` }));
  return h('details#duress-alert', null, h('summary', null, 'Who hears if you approve under duress'),
    h('p.small', null, 'Nobody else learns of it, and never the person asking. If you choose nobody, everyone else here hears.'),
    others.map((c, i) => h('label.check', { for: `alert-${c.id}` }, boxes[i], ` ${c.name}`)),
    h('button', { onclick: async () => {
      await act('Saving', () => api('PUT', `/secrets/${secret.id}/duress`, { body: { alert: boxes.filter((b) => b.checked).map((b) => b.value) } }));
      route();
    } }, 'Save'));
}

/** A request: what an alerted custodian sees, and how they stop it. */
export function duressBlock(secret, view, names) {
  if (!view.duress || !['open', 'ready'].includes(view.state)) return null;
  return h('div.warn#duress', null,
    h('p', null, h('strong', null, `${names[view.duress.person] || view.duress.person} approved this under duress.`), ` Only you and the others they chose can see this. It cannot be used before ${new Date(view.duress.hold_until).toLocaleString()}.`),
    h('p', null, 'Check on them in person or by phone before anything else. Stopping it is safe: the request ends and nothing is revealed.'),
    h('button.danger.big#stop-duress', { onclick: async () => {
      await act('Stopping', () => sendStatement(secret, view.digest, { typ: 'notjustme-veto/1', person: view.me }));
      route();
    } }, 'Stop this request'));
}

async function proposeHandoff(secret, proposal, handoff, purpose) {
  const eph = generateKeyPair();
  const view = await act('Proposing the hand-off', async () => {
    const opened = await api('POST', `/secrets/${secret.id}/requests`, { body: { kind: 'change', purpose, ephemeral_key: bytesToHex(eph.publicKey), proposal, handoff } });
    await saveRequestKey(opened.digest, eph.secretKey);
    return opened;
  });
  location.hash = `#/s/${secret.id}/r/${view.digest}`;
}

/** A secret: an ongoing hand-off, handing it back, or handing one's own role to someone. */
export function handoffBlock(secret, changePending) {
  const procedure = secret.procedure;
  if (!procedure) return null;
  const names = Object.fromEntries(secret.custodians.map((c) => [c.id, c.name]));
  const named = JSON.stringify(procedure);
  const isNamed = (id) => named.includes(`"person":"${id}"`);
  const h_ = secret.handoff;
  if (h_) {
    const ended = Date.now() / SECOND_MS >= h_.until;
    return h('section#handoff', null, h('h2', null, 'Role handed off'),
      h('p', null, `${names[h_.to]} holds ${names[h_.from]}'s role${h_.until ? ` until ${new Date(h_.until * SECOND_MS).toLocaleDateString()}` : ''}.`, ended ? ' That time has passed.' : ''),
      secret.me === h_.to && !changePending ? h('button#hand-back', { onclick: () => proposeHandoff(secret, replacePerson(procedure, h_.to, h_.from), { from: h_.to, to: h_.from, until: 0 }, `Hand ${names[h_.from]}'s role back`) }, `Hand the role back to ${names[h_.from]}`) : null);
  }
  if (!isNamed(secret.me) || changePending) return null;
  const candidates = secret.custodians.filter((c) => c.joined && !['agent', 'observer'].includes(c.role) && !isNamed(c.id) && c.id !== secret.me);
  if (!candidates.length) return null;
  const to = h('select#handoff-to', null, candidates.map((c) => h('option', { value: c.id }, c.name)));
  const until = h('input#handoff-until', { type: 'date', required: true, min: new Date(Date.now() + 2 * DAY_MS).toISOString().slice(0, 10), max: new Date(Date.now() + 180 * DAY_MS).toISOString().slice(0, 10) });
  return h('details#handoff', null, h('summary', null, 'Hand my role to someone for a while'),
    h('p.small', null, 'For a holiday or a hospital stay. It is a change like any other: everyone is told, it waits a week, and anyone can stop it. Your pieces of the secret move to them, and come back when they hand the role back. Someone who already has a role here cannot take yours.'),
    h('form', { onsubmit: (e) => {
      e.preventDefault();
      const end = Math.floor(Date.parse(`${until.value}T12:00:00`) / SECOND_MS);
      proposeHandoff(secret, replacePerson(procedure, secret.me, to.value), { from: secret.me, to: to.value, until: end }, `Hand my role to ${names[to.value]} until ${until.value}`);
    } },
    h('label', { for: 'handoff-to' }, 'To'), to,
    h('label', { for: 'handoff-until' }, 'Until'), until,
    h('button', { type: 'submit' }, 'Propose the hand-off')));
}
