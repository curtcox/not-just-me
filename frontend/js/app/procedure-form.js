/**
 * The procedure builder with its plain-language preview (R2.7). It locks a secret's first version,
 * and, filled in from the procedure in force, proposes a change to it (task L1).
 */
import { DAY_SECONDS, HOUR_SECONDS, SECOND_MS } from '/lib/packages/core/durations.js';
import { describeProcedure, validateProcedure } from '/lib/packages/core/procedure.js';
import { classifyChange, requiredWaitDays } from '/lib/packages/core/changes.js';
import { placeDefinition, weakPlace } from '/lib/packages/core/place.js';
import { h } from './dom.js';

const DAYS = [['mon', 'Mon'], ['tue', 'Tue'], ['wed', 'Wed'], ['thu', 'Thu'], ['fri', 'Fri'], ['sat', 'Sat'], ['sun', 'Sun']];
const WAITS = [[0, 'No wait'], [HOUR_SECONDS, '1 hour'], [DAY_SECONDS, '1 day'], [3 * DAY_SECONDS, '3 days'], [7 * DAY_SECONDS, '1 week'], [30 * DAY_SECONDS, '30 days']];

/**
 * The procedure a builder form describes.
 * @param {{people: string[], factors?: Record<string, any>, rule: string, k: number, selfApproval?: boolean, time?: {witness: string, tz: string, days: string[], from: string, to: string} | null, wait?: number, place?: {who: string, anchor?: string, sensed?: boolean, weak?: {radius_m: number, cells: string[]}} | null, liveness?: {person: string, after_days: number} | null}} form
 */
export function buildProcedure({ people, agents = [], owner, factors = {}, rule, k, selfApproval, time, wait, place, liveness }) {
  const of = people.map((person) => agents.includes(person) ? { agent: person } : { person, ...(factors[person] ? { factors: factors[person] } : {}) });
  const require = approvalRule(of, rule, k, owner);
  return {
    format: of.some((leaf) => 'agent' in leaf) ? 'notjustme-procedure/2' : 'notjustme-procedure/1', id: 'main', label: 'Main', require,
    ...(time ? { time: { witness: time.witness, tz: time.tz, windows: [{ days: time.days, from: time.from, to: time.to }] } } : {}),
    ...(wait ? { wait: { min_seconds: wait, veto: 'any_custodian' } } : {}),
    ...(place?.anchor ? { place: { strength: place.sensed ? 'sensed' : 'witnessed', anchor: place.anchor, who: place.who } } : {}),
    ...(place && !place.anchor ? { place: { strength: 'weak', who: place.who, weak: place.weak } } : {}),
    ...(liveness ? { liveness } : {}),
    ...(selfApproval ? { self_approval: true } : {}),
  };
}

function approvalRule(of, rule, k, owner) {
  if (rule === 'owner-threshold') {
    const first = of.find((leaf) => leaf.person === owner) || { person: owner };
    return { all: [first, { threshold: k, of: of.filter((leaf) => leaf.person !== owner) }] };
  }
  if (of.length === 1) return of[0];
  return rule === 'all' ? { all: of } : rule === 'any' ? { any: of } : { threshold: k, of };
}

/**
 * The form values a procedure the builder made would come from; null for one it cannot show.
 * @param {any} p
 */
export function formOf(p) {
  if (!p) return null;
  const approval = approvalForm(p.require);
  if (!approval) return null;
  return {
    ...approval,
    selfApproval: !!p.self_approval,
    time: p.time ? { witness: p.time.witness, tz: p.time.tz, ...p.time.windows[0] } : null,
    wait: p.wait?.min_seconds || 0,
    place: p.place ? { who: p.place.who, anchor: p.place.anchor, weak: p.place.weak, sensed: p.place.strength === 'sensed' } : null,
    liveness: p.liveness || null,
  };
}

function approvalForm(r) {
  const nested = r.all?.length === 2 && r.all[0].person && r.all[1].threshold ? r.all[1] : null;
  const leaves = nested ? [r.all[0], ...nested.of] : r.person ? [r] : r.all || r.any || r.of;
  if (!leaves?.every((x) => (x.person || x.agent) && choiceOf(x.factors) !== null)) return null;
  return {
    people: leaves.map((x) => x.person || x.agent),
    factors: Object.fromEntries(leaves.filter((x) => x.factors).map((x) => [x.person, x.factors])),
    rule: nested ? 'owner-threshold' : r.all ? 'all' : r.any ? 'any' : r.of ? 'threshold' : 'all',
    owner: nested ? r.all[0].person : null,
    k: nested?.threshold || r.threshold || 2,
  };
}

/** A person's factors as a choice of the builder's: '' for any key, `label:<l>` for one, 'all'. */
function choiceOf(f) {
  if (!f) return '';
  if (f.authenticator) return `label:${f.authenticator}`;
  if (f.all?.every((x) => x.authenticator)) return 'all';
  return null;
}

/**
 * Which of a person's keys must take part (spec/keys.md §7): any of them, one by its label, or all of
 * them together. A label only on keys that cannot leave their device binds the share to that device.
 * @param {string} person
 * @param {{label: string, bound: boolean}[]} labels
 * @param {any} initial the person's factors in force
 */
function factorControl(person, labels, initial) {
  const was = choiceOf(initial);
  const known = new Set(labels.map((l) => l.label));
  const extra = was?.startsWith('label:') && !known.has(was.slice(6)) ? [{ label: was.slice(6), bound: false }] : [];
  const all = [...labels, ...extra];
  const select = h('select', { id: `f-${person}`, 'aria-label': `Which of ${person}’s keys` },
    h('option', { value: '' }, 'with any of their keys'),
    all.map((l) => h('option', { value: `label:${l.label}`, selected: was === `label:${l.label}` }, `only with “${l.label}”${l.bound ? ' (stays on that device)' : ''}`)),
    all.length > 1 || was === 'all' ? h('option', { value: 'all', selected: was === 'all' }, 'with all of these keys together') : null);
  return {
    select,
    value: () => select.value === 'all' ? { all: all.map((l) => ({ authenticator: l.label })) } : select.value.startsWith('label:') ? { authenticator: select.value.slice(6) } : null,
  };
}

/**
 * A place: seen by a paired anchor, or (weak) here, by this phone's location, within a radius. A
 * weak place leaves this device only as salted cells (spec/procedure.md §3.1); `definition` is what
 * gets sealed to the custodians. A change starts from the place in force, and keeps its salt and grid
 * once `opened` gives its definition, so a smaller area reads as strengthening.
 * @param {() => void} update
 * @param {any[]} anchors
 * @param {any} initial the form's place, if any
 * @param {() => Promise<any>} [opened] the definition of the place in force (may ask for a key)
 */
function placeControls(update, anchors, initial, opened) {
  const on = h('input#place-on', { type: 'checkbox', checked: !!initial });
  const how = h('select#place-how', { 'aria-label': 'How the place is checked' }, anchors.map((a) => h('option', { value: `anchor:${a.id}`, selected: initial?.anchor === a.id && !initial.sensed }, `Seen by the anchor at ${a.name}`)),
    anchors.filter((a) => a.senses).map((a) => h('option', { value: `sensed:${a.id}`, selected: initial?.anchor === a.id && initial.sensed }, `Phone seen and heard by the anchor at ${a.name}`)), h('option', { value: 'weak', selected: !!initial && !initial.anchor }, "By each phone's location (weak)"));
  const radius = h('select#place-radius', { 'aria-label': 'How near' }, [[100, '100 m'], [250, '250 m'], [1000, '1 km'], [5000, '5 km']].map(([m, label]) => h('option', { value: m, selected: m === (initial?.weak?.radius_m || 250) }, label)));
  const who = h('select#place-who', { 'aria-label': 'Who must be there' }, [['requester', 'The person asking'], ['each_approver', 'Each person approving'], ['everyone', 'Everyone involved']].map(([v, label]) => h('option', { value: v, selected: initial?.who === v }, label)));
  const status = h('span.small', null, initial?.weak ? ' Using the place chosen before.' : '');
  let centre = null;
  let base = null; // the definition of the place in force, once opened
  const made = new Map(); // one definition (and salt) per centre and radius, so the preview and the seal agree
  const definition = () => {
    const at = centre || base;
    if (!at) return null;
    const key = `${at.lat_e6}|${at.lon_e6}|${radius.value}`;
    if (!made.has(key)) made.set(key, placeDefinition({ lat_e6: at.lat_e6, lon_e6: at.lon_e6, radius_m: Number(radius.value) }, { like: base }));
    return made.get(key);
  };
  const openBase = async () => {
    if (base || !initial?.weak || !opened) return;
    base = await opened().catch(() => null);
  };
  const here = h('button', { type: 'button', onclick: async () => {
    await openBase();
    navigator.geolocation.getCurrentPosition((p) => {
      centre = { lat_e6: Math.round(p.coords.latitude * 1e6), lon_e6: Math.round(p.coords.longitude * 1e6) };
      status.textContent = ` Using where you are now (within about ${Math.round(p.coords.accuracy)} m).`;
      update();
    }, (e) => { status.textContent = ` No location: ${e.message}`; }, { enableHighAccuracy: true, timeout: 20 * SECOND_MS });
  } }, 'Use where I am now');
  radius.addEventListener('input', async () => {
    await openBase();
    if (!centre && !base && initial?.weak) status.textContent = ' Choose the place again to change how near.';
    update();
  });
  const weakBox = h('div', null, here, status, h('div', null, ' within ', radius));
  const sync = () => (weakBox.hidden = how.value !== 'weak');
  how.addEventListener('input', sync);
  sync();
  const box = h('div#place-box', { hidden: !initial }, how, ' ', who, weakBox,
    h('p.small', null, "A phone's location is weak evidence: it relies on the phone's own report, which can be faked. An anchor, a device kept at the place that shows codes, is stronger: pair one above. The place itself is sealed to the people involved; the vault sees only scrambled map squares."));
  on.addEventListener('input', () => (box.hidden = !on.checked));
  return {
    inputs: [on, how, radius, who],
    value: () => {
      if (!on.checked) return { place: null };
      if (how.value.startsWith('anchor:')) return { place: { who: who.value, anchor: how.value.slice(7) } };
      if (how.value.startsWith('sensed:')) return { place: { who: who.value, anchor: how.value.slice(7), sensed: true } };
      const d = definition();
      if (d) return { place: { who: who.value, weak: weakPlace(d), definition: d } };
      // Unchanged, and not opened on this device: the place in force, as it is.
      if (initial?.weak && Number(radius.value) === initial.weak.radius_m) return { place: { who: who.value, weak: initial.weak } };
      return { place: null };
    },
    nodes: [h('h3', null, 'Where may it be used?'), h('label.check', { for: 'place-on' }, on, ' Only near a chosen place'), box],
  };
}

/** A dead man's switch: only after someone has not checked in for a while (task W3). */
function livenessControls(custodians, initial) {
  const on = h('input#live-on', { type: 'checkbox', checked: !!initial });
  const person = h('select#live-person', { 'aria-label': 'Who must have gone quiet' }, custodians.map((c) => h('option', { value: c.id, selected: initial?.person === c.id }, c.name)));
  const choices = [...new Set([7, 30, 90, 365, initial?.after_days || 30])].sort((a, b) => a - b);
  const days = h('select#live-days', { 'aria-label': 'For how long' }, choices.map((d) => h('option', { value: d, selected: d === (initial?.after_days || 30) }, `${d} days`)));
  const box = h('div#live-box', { hidden: !initial }, person, ' has not checked in for ', days);
  on.addEventListener('input', () => (box.hidden = !on.checked));
  return {
    inputs: [on, person, days],
    value: () => ({ liveness: on.checked ? { person: person.value, after_days: Number(days.value) } : null }),
    nodes: [h('label.check', { for: 'live-on' }, on, " Only if someone has gone quiet (a dead man's switch)"), box,
      h('p.small', null, 'They can check in any time in the app, and are asked to when someone requests the secret.')],
  };
}

/** Time and wait controls; time needs a witness this vault works with. */
function timeControls(witness, initial, initialWait) {
  const days0 = initial?.days || ['mon', 'tue', 'wed', 'thu', 'fri'];
  const on = h('input#time-on', { type: 'checkbox', disabled: !witness, checked: !!initial });
  const days = DAYS.map(([d]) => h('input', { type: 'checkbox', value: d, checked: days0.includes(d), id: `day-${d}` }));
  const from = h('input#time-from', { type: 'time', value: initial?.from || '09:00', 'aria-label': 'From' });
  const to = h('input#time-to', { type: 'time', value: initial?.to || '17:00', 'aria-label': 'Until' });
  const tz = h('input#time-tz', { value: initial?.tz || Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Chicago', 'aria-label': 'Time zone', spellcheck: 'false' });
  const box = h('fieldset#time-box', { hidden: !initial }, h('legend', null, 'Days and hours'),
    DAYS.map(([d, label], i) => h('label.check', { for: `day-${d}` }, days[i], ` ${label}`)), h('div', null, from, ' to ', to, ' ', tz));
  const waits = WAITS.some(([s]) => s === initialWait) ? WAITS : [...WAITS, [initialWait, `${Math.round(initialWait / HOUR_SECONDS)} hours`]];
  const wait = h('select#wait', null, waits.map(([s, label]) => h('option', { value: s, selected: s === initialWait }, label)));
  on.addEventListener('input', () => (box.hidden = !on.checked));
  return {
    inputs: [on, from, to, tz, wait, ...days],
    value: () => ({
      time: on.checked ? { witness: initial?.witness || witness, tz: tz.value.trim(), days: days.filter((d) => d.checked).map((d) => d.value), from: from.value, to: to.value } : null,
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

/** What a change would need before it applies, in plain words (D10, P4). */
function changeLines(before, after, names) {
  const c = classifyChange(before, after);
  if (c.class === 'neutral') return [h('li', null, 'This does not change who can use it. It applies once approved under the current procedure.')];
  const days = requiredWaitDays(c);
  const removed = c.removed_people.map((p) => names[p] || p);
  return [
    h('li', null, c.class === 'strengthening' ? 'This makes it harder to use. It applies once approved under the current procedure, with no extra wait.'
      : `This makes it easier to use, so everyone is told and it waits ${days} days, during which anyone involved can stop it.`),
    removed.length ? h('li', null, `${removed.join(' and ')} would no longer be asked. The others approve it, and ${removed.length > 1 ? 'their' : 'a'} veto alone does not stop it.`) : null,
  ];
}

/**
 * The builder's controls and preview.
 * @param {any} secret the secret, with its custodians and anchors
 * @param {string | undefined} witness the time witness to offer for new time rules
 * @param {any} [before] the procedure in force, for a change; the form starts from it
 * @param {{openPlace?: () => Promise<any>}} [options] openPlace: the definition of the weak place in force
 * @returns {{nodes: any[], current: () => any, placeDefinition: () => any}}
 */
export function procedureForm(secret, witness, before, { openPlace, labels = {} } = {}) {
  const initial = formOf(before) || {};
  const joined = secret.custodians.filter((c) => c.joined && c.role !== 'observer');
  const timing = timeControls(witness, initial.time, initial.wait || 0);
  const placing = placeControls(() => update(), secret.anchors || [], initial.place, openPlace);
  const agents = joined.filter((c) => c.role === 'agent').map((c) => c.id);
  const owner = initial.owner || (secret.owner ? secret.me : null);
  const living = livenessControls(joined.filter((c) => c.role !== 'agent'), initial.liveness);
  const boxes = joined.map((c) => h('input', { type: 'checkbox', value: c.id, checked: initial.people ? initial.people.includes(c.id) : true, id: `p-${c.id}` }));
  const keyed = joined.map((c) => !agents.includes(c.id) && (labels[c.id]?.length || initial.factors?.[c.id]) ? factorControl(c.id, labels[c.id] || [], initial.factors?.[c.id]) : null);
  const factors = () => Object.fromEntries(joined.map((c, i) => [c.id, keyed[i]?.value()]).filter(([, f]) => f));
  const rules = [['all', 'All of them'], ['threshold', 'At least…'], ['any', 'Any one of them'], ...(owner && joined.length > 1 ? [['owner-threshold', 'Owner and at least this many others']] : [])];
  const rule = h('select#rule', null, rules.map(([v, label]) => h('option', { value: v, selected: initial.rule === v }, label)));
  const k = h('input#k', { type: 'number', min: 1, value: initial.k || Math.min(2, joined.length), max: Math.max(1, joined.length), 'aria-label': 'How many must approve' });
  const self = h('input#self', { type: 'checkbox', checked: !!initial.selfApproval });
  const preview = h('ul.preview', { 'aria-live': 'polite' });
  const names = Object.fromEntries(secret.custodians.map((c) => [c.id, c.name]));
  const current = () => buildProcedure({ people: boxes.filter((b) => b.checked).map((b) => b.value), agents, owner, factors: factors(), rule: rule.value, k: Number(k.value), selfApproval: self.checked, ...timing.value(), ...placing.value(), ...living.value() });
  const update = () => {
    const ownerBox = boxes.find((box) => box.value === owner);
    if (ownerBox) {
      ownerBox.disabled = rule.value === 'owner-threshold';
      if (ownerBox.disabled) ownerBox.checked = true;
    }
    k.hidden = !['threshold', 'owner-threshold'].includes(rule.value);
    k.disabled = k.hidden;
    if (!boxes.some((b) => b.checked)) return preview.replaceChildren(h('li', null, 'Choose at least one person.'));
    const p = current();
    const problems = validateProcedure(p, { allowAgents: true });
    if (problems.length) return preview.replaceChildren(...problems.map((x) => h('li.warn', null, x.message)));
    preview.replaceChildren(...describeProcedure(p, names).map((line) => h('li', null, line)), ...(before ? changeLines(before, p, names) : []));
  };
  [rule, k, self, ...boxes, ...keyed.filter(Boolean).map((x) => x.select), ...timing.inputs, ...placing.inputs, ...living.inputs].forEach((el) => el.addEventListener('input', update));
  update();
  return {
    current,
    /** A new weak place's definition, to seal to the custodians; null when there is none. */
    placeDefinition: () => placing.value().place?.definition || null,
    nodes: [
      h('h3', null, 'Who must approve each use?'),
      h('fieldset', null, h('legend', null, 'Approvers'), joined.map((c, i) => h('div.person', null, h('label.check', { for: `p-${c.id}` }, boxes[i], ` ${c.name}${agents.includes(c.id) ? ' (software agent)' : ''}`), keyed[i] ? [' ', keyed[i].select] : null))),
      h('label', { for: 'rule' }, 'How many of them'), rule, k,
      h('label.check', { for: 'self' }, self, ' The person asking may approve their own request'),
      timing.nodes, placing.nodes, living.nodes,
      h('h3', null, 'In plain words'), preview,
    ],
  };
}
