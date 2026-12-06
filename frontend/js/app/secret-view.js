/**
 * One secret: custodians and invitations while it is being set up, the procedure builder with its
 * plain-language preview (R2.7), and once active, what it takes to use it and its requests.
 */
import { bytesToHex } from '@noble/hashes/utils.js';
import { describeProcedure, validateProcedure } from '/lib/packages/core/procedure.js';
import { generateKeyPair } from '/lib/packages/core/hpke.js';
import { h, show } from './dom.js';
import { api, commitVersion, getConfig } from './session.js';
import { saveRequestKey } from './store.js';
import { act, route } from './main.js';
import { pairForm } from './anchor-view.js';

const STATES = { open: 'waiting for approvals', ready: 'approved', released: 'revealed', rehearsed: 'drill done', denied: 'denied', vetoed: 'vetoed', expired: 'expired', cancelled: 'cancelled' };

const DAYS = [['mon', 'Mon'], ['tue', 'Tue'], ['wed', 'Wed'], ['thu', 'Thu'], ['fri', 'Fri'], ['sat', 'Sat'], ['sun', 'Sun']];
const WAITS = [[0, 'No wait'], [3600, '1 hour'], [86400, '1 day'], [3 * 86400, '3 days'], [7 * 86400, '1 week']];

/**
 * The procedure a builder form describes.
 * @param {{people: string[], rule: string, k: number, selfApproval?: boolean, time?: {witness: string, tz: string, days: string[], from: string, to: string} | null, wait?: number, place?: {who: string, anchor?: string, lat_e6?: number, lon_e6?: number, radius_m?: number} | null, liveness?: {person: string, after_days: number} | null}} form
 */
export function buildProcedure({ people, rule, k, selfApproval, time, wait, place, liveness }) {
  const of = people.map((person) => ({ person }));
  const require = of.length === 1 ? of[0] : rule === 'all' ? { all: of } : rule === 'any' ? { any: of } : { threshold: k, of };
  return {
    format: 'notjustme-procedure/1', id: 'main', label: 'Main', require,
    ...(time ? { time: { witness: time.witness, tz: time.tz, windows: [{ days: time.days, from: time.from, to: time.to }] } } : {}),
    ...(wait ? { wait: { min_seconds: wait, veto: 'any_custodian' } } : {}),
    ...(place?.anchor ? { place: { strength: 'witnessed', anchor: place.anchor, who: place.who } } : {}),
    ...(place && !place.anchor ? { place: { strength: 'weak', who: place.who, weak: { lat_e6: place.lat_e6, lon_e6: place.lon_e6, radius_m: place.radius_m } } } : {}),
    ...(liveness ? { liveness } : {}),
    ...(selfApproval ? { self_approval: true } : {}),
  };
}

/** A place: seen by a paired anchor, or (weak) here, by this phone's location, within a radius. */
function placeControls(update, anchors) {
  const on = h('input#place-on', { type: 'checkbox' });
  const how = h('select#place-how', { 'aria-label': 'How the place is checked' }, anchors.map((a) => h('option', { value: `anchor:${a.id}` }, `Seen by the anchor at ${a.name}`)), h('option', { value: 'weak' }, "By each phone's location (weak)"));
  const radius = h('select#place-radius', { 'aria-label': 'How near' }, [[100, '100 m'], [250, '250 m'], [1000, '1 km'], [5000, '5 km']].map(([m, label]) => h('option', { value: m, selected: m === 250 }, label)));
  const who = h('select#place-who', { 'aria-label': 'Who must be there' }, h('option', { value: 'requester' }, 'The person asking'), h('option', { value: 'each_approver' }, 'Each person approving'), h('option', { value: 'everyone' }, 'Everyone involved'));
  const status = h('span.small', null, '');
  let centre = null;
  const here = h('button', { type: 'button', onclick: () => navigator.geolocation.getCurrentPosition((p) => {
    centre = { lat_e6: Math.round(p.coords.latitude * 1e6), lon_e6: Math.round(p.coords.longitude * 1e6) };
    status.textContent = ` Using where you are now (within about ${Math.round(p.coords.accuracy)} m).`;
    update();
  }, (e) => { status.textContent = ` No location: ${e.message}`; }, { enableHighAccuracy: true, timeout: 20000 }) }, 'Use where I am now');
  const weakBox = h('div', null, here, status, h('div', null, ' within ', radius));
  const sync = () => (weakBox.hidden = how.value !== 'weak');
  how.addEventListener('input', sync);
  sync();
  const box = h('div#place-box', { hidden: true }, how, ' ', who, weakBox,
    h('p.small', null, "A phone's location is weak evidence: it relies on the phone's own report, which can be faked. An anchor, a device kept at the place that shows codes, is stronger: pair one above."));
  on.addEventListener('input', () => (box.hidden = !on.checked));
  return {
    inputs: [on, how, radius, who],
    value: () => {
      if (!on.checked) return { place: null };
      if (how.value.startsWith('anchor:')) return { place: { who: who.value, anchor: how.value.slice(7) } };
      return { place: centre ? { who: who.value, ...centre, radius_m: Number(radius.value) } : null };
    },
    nodes: [h('h3', null, 'Where may it be used?'), h('label.check', { for: 'place-on' }, on, ' Only near a chosen place'), box],
  };
}

/** A dead man's switch: only after someone has not checked in for a while (STATUS W3). */
function livenessControls(custodians) {
  const on = h('input#live-on', { type: 'checkbox' });
  const person = h('select#live-person', { 'aria-label': 'Who must have gone quiet' }, custodians.map((c) => h('option', { value: c.id }, c.name)));
  const days = h('select#live-days', { 'aria-label': 'For how long' }, [7, 30, 90, 365].map((d) => h('option', { value: d, selected: d === 30 }, `${d} days`)));
  const box = h('div#live-box', { hidden: true }, person, ' has not checked in for ', days);
  on.addEventListener('input', () => (box.hidden = !on.checked));
  return {
    inputs: [on, person, days],
    value: () => ({ liveness: on.checked ? { person: person.value, after_days: Number(days.value) } : null }),
    nodes: [h('label.check', { for: 'live-on' }, on, " Only if someone has gone quiet (a dead man's switch)"), box,
      h('p.small', null, 'They can check in any time in the app, and are asked to when someone requests the secret.')],
  };
}

/** Time and wait controls; time needs a witness this vault works with. */
function timeControls(witness) {
  const on = h('input#time-on', { type: 'checkbox', disabled: !witness });
  const days = DAYS.map(([d]) => h('input', { type: 'checkbox', value: d, checked: !['sat', 'sun'].includes(d), id: `day-${d}` }));
  const from = h('input#time-from', { type: 'time', value: '09:00', 'aria-label': 'From' });
  const to = h('input#time-to', { type: 'time', value: '17:00', 'aria-label': 'Until' });
  const tz = h('input#time-tz', { value: Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Chicago', 'aria-label': 'Time zone', spellcheck: 'false' });
  const box = h('fieldset#time-box', { hidden: true }, h('legend', null, 'Days and hours'),
    DAYS.map(([d, label], i) => h('label.check', { for: `day-${d}` }, days[i], ` ${label}`)), h('div', null, from, ' to ', to, ' ', tz));
  const wait = h('select#wait', null, WAITS.map(([s, label]) => h('option', { value: s }, label)));
  on.addEventListener('input', () => (box.hidden = !on.checked));
  return {
    inputs: [on, from, to, tz, wait, ...days],
    value: () => ({
      time: on.checked ? { witness, tz: tz.value.trim(), days: days.filter((d) => d.checked).map((d) => d.value), from: from.value, to: to.value } : null,
      wait: Number(wait.value),
    }),
    nodes: [
      h('h3', null, 'When may it be used?'),
      h('label.check', { for: 'time-on' }, on, witness ? ' Only on certain days and hours, kept by an independent time witness' : ' Only on certain days and hours (no time witness is set up here yet)'),
      box,
      h('label', { for: 'wait' }, 'Wait after approval, during which anyone involved can stop it'), wait,
    ],
  };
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

function builder(secret, witness) {
  const timing = timeControls(witness);
  const placing = placeControls(() => update(), secret.anchors || []);
  const joined = secret.custodians.filter((c) => c.joined);
  const living = livenessControls(joined);
  const boxes = joined.map((c) => h('input', { type: 'checkbox', value: c.id, checked: true, id: `p-${c.id}` }));
  const rule = h('select#rule', null, h('option', { value: 'all' }, 'All of them'), h('option', { value: 'threshold' }, 'At least…'), h('option', { value: 'any' }, 'Any one of them'));
  const k = h('input#k', { type: 'number', min: 1, value: Math.min(2, joined.length), max: Math.max(1, joined.length), 'aria-label': 'How many must approve' });
  const self = h('input#self', { type: 'checkbox' });
  const value = h('textarea#value', { required: true, rows: 3, maxlength: 4000, autocomplete: 'off', spellcheck: 'false' });
  const preview = h('ul.preview', { 'aria-live': 'polite' });
  const names = Object.fromEntries(secret.custodians.map((c) => [c.id, c.name]));
  const current = () => buildProcedure({ people: boxes.filter((b) => b.checked).map((b) => b.value), rule: rule.value, k: Number(k.value), selfApproval: self.checked, ...timing.value(), ...placing.value(), ...living.value() });
  const update = () => {
    k.hidden = rule.value !== 'threshold';
    k.disabled = k.hidden;
    const people = boxes.filter((b) => b.checked);
    if (!people.length) return preview.replaceChildren(h('li', null, 'Choose at least one person.'));
    const p = current();
    const problems = validateProcedure(p);
    preview.replaceChildren(...(problems.length ? problems.map((x) => h('li.warn', null, x.message)) : describeProcedure(p, names).map((line) => h('li', null, line))));
  };
  [rule, k, self, ...boxes, ...timing.inputs, ...placing.inputs, ...living.inputs].forEach((el) => el.addEventListener('input', update));
  update();
  return h('form', { onsubmit: async (e) => {
    e.preventDefault();
    await act('Locking the secret', async () => {
      const bytes = new TextEncoder().encode(value.value);
      value.value = '';
      await commitVersion(`/secrets/${secret.id}/versions`, { secret: secret.id, version: 1, procedure: current(), value: bytes, person: secret.me });
    });
    route();
  } },
  h('h3', null, 'Who must approve each use?'),
  h('fieldset', null, h('legend', null, 'People'), joined.map((c, i) => h('label.check', { for: `p-${c.id}` }, boxes[i], ` ${c.name}`))),
  h('label', { for: 'rule' }, 'How many of them'), rule, k,
  h('label.check', { for: 'self' }, self, ' The person asking may approve their own request'),
  timing.nodes,
  placing.nodes,
  living.nodes,
  h('h3', null, 'In plain words'), preview,
  h('label', { for: 'value' }, 'The secret (a PIN, a password, a short note)'), value,
  h('p.small', null, 'It is encrypted in this browser. The vault, devicebasedauth.org and every custodian hold only pieces of the key.'),
  h('button.primary', { type: 'submit' }, 'Lock it'));
}

/** For the person a dead man's switch watches: say they are well. */
function checkInBlock(secret) {
  if (secret.procedure?.liveness?.person !== secret.me) return null;
  return h('div.checkin', null,
    h('p', null, `This secret can be used if you do not check in for ${secret.procedure.liveness.after_days} days.`, secret.checked_in_at ? ` You last checked in on ${new Date(secret.checked_in_at).toLocaleDateString()}.` : ''),
    h('button#check-in', { onclick: async () => { await act('Checking in', () => api('POST', `/secrets/${secret.id}/checkin`)); route(); } }, "I'm well: check in"));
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
      secret.owner ? [inviteForm(secret), pairForm(secret), builder(secret, (await getConfig()).witnesses?.[0]?.id)] : h('p', null, 'The owner is still choosing who must approve.'),
    );
  }
  const { requests } = await api('GET', `/secrets/${id}/requests`);
  const names = Object.fromEntries(secret.custodians.map((c) => [c.id, c.name]));
  return show(
    h('h1', { tabindex: -1 }, secret.label),
    h('h2', null, 'What it takes to use it'), h('ul.preview', null, secret.description.map((line) => h('li', null, line))),
    h('h2', null, 'Custodians'), people,
    checkInBlock(secret),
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
