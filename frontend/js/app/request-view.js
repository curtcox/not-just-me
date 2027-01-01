/**
 * A request. Approvers see the context first (who asks, what for, when, the matching number) and
 * answer on one screen with large buttons (R3.5, R3.10, R10.6). The requester reveals once it is
 * approved, and the secret is re-keyed at once (master plan §3.2).
 */
import { DAY_SECONDS, MINUTE_MS, SECOND_MS } from '/lib/packages/core/durations.js';
import { recover, rewrapForRequest } from '/lib/packages/core/vault-crypto.js';
import { contribute } from '/lib/packages/core/reshare.js';
import { openShare } from '/lib/packages/core/keys.js';
import { proveShare } from '/lib/packages/core/possession.js';
import { custodianName, h, show } from './dom.js';
import { api, commitVersion, sendStatement, signVersion } from './session.js';
import { forget, unlockLeafKey } from './leaf.js';
import { deleteRequestKey, loadRequestKey } from './store.js';
import { act, route } from './main.js';
import { commitMine, keyRequestBlock, partialsMine } from './key-view.js';
import { gateDetails } from './gate-view.js';
import { duressBlock } from './roles-view.js';
import { NEARBY_LINK, NEARBY_SERVICE } from '/lib/packages/core/presence.js';
import { appHash, canReadNearby, readNearby } from './native.js';
import { cellOf, placeOf } from './place.js';
import { withConsent } from './consent.js';

let timer = null;
/** When the person last did something, so that a forgotten tab asks the vault less often (P15). */
let active = Date.now();
for (const event of ['pointerdown', 'keydown', 'hashchange']) addEventListener(event, () => { active = Date.now(); });

/** Redraws an open request for news: every 5 seconds at first, then every minute, and only while it is on screen. */
function follow(digest) {
  const look = () => {
    if (!location.hash.endsWith(digest) || document.querySelector('#revealed')) return;
    if (document.hidden) document.addEventListener('visibilitychange', look, { once: true });
    else route();
  };
  timer = setTimeout(look, Date.now() - active < 2 * MINUTE_MS ? 5 * SECOND_MS : MINUTE_MS);
}

async function approve(secret, view, me, pin) {
  await act('Unlocking your share', async () => {
    await sendStatement(secret, view.digest, { typ: 'notjustme-answer/1', person: view.me, answer: 'approve' }, { pin: pin?.value });
    if (view.reshare) await contributeMine(secret, view, me);
    else if (view.request.kind === 'drill') await proveMine(secret, view, me);
    else if (view.request.kind === 'reveal') await releaseMine(secret, view, me);
    else if (view.request.kind === 'decrypt') await partialsMine(secret, view, me);
    else if (view.request.kind === 'sign') await commitMine(secret, view, me);
  });
  route();
}

/** Releases this person's shares to the request, wrapped to its ephemeral key. */
async function releaseMine(secret, view, me) {
  const wrapped = {};
  for (const share of view.my_shares.filter((s) => s.holder === `person:${view.me}`)) {
    const key = me.keys.find((k) => k.key_id === share.key_id);
    if (!key || wrapped[share.path]) continue;
    const secretKey = await unlockLeafKey(key, share);
    // The share is checked against the version's commitments first (spec/keys.md §6).
    wrapped[share.path] = rewrapForRequest({ secret, version: view.request.procedure_version, share, secretKey, ephemeralKey: view.request.ephemeral_key, digest: view.digest, commitments: view.commitments });
    forget(secretKey);
  }
  if (Object.keys(wrapped).length) await sendStatement(secret, view.digest, { typ: 'notjustme-release/1', holder: `person:${view.me}`, wrapped });
}

/**
 * For a re-shared change: deals each of this person's shares over the proposed procedure, so the new
 * version can be made without anyone seeing the value (spec/sharing.md §6).
 */
async function contributeMine(secret, view, me) {
  const keys = await api('GET', `/secrets/${secret}/keys`);
  const version = view.request.procedure_version;
  const contributions = [];
  for (const share of view.my_shares.filter((s) => s.holder === `person:${view.me}`)) {
    const key = me.keys.find((k) => k.key_id === share.key_id);
    if (!key || contributions.some((c) => c.from === share.path)) continue;
    const secretKey = await unlockLeafKey(key, share);
    contributions.push(contribute({ secret, version: version + 1, from: share.path, share: openShare(secretKey, share, { secret, version }), procedure: view.proposal.procedure, keys }));
    forget(secretKey);
  }
  if (contributions.length) await sendStatement(secret, view.digest, { typ: 'notjustme-contribution/1', holder: `person:${view.me}`, contributions });
}

/** In a drill: proves this person can still open each of their shares, without showing them (R9.8). */
async function proveMine(secret, view, me) {
  const proofs = {};
  for (const share of view.my_shares.filter((s) => s.holder === `person:${view.me}`)) {
    const key = me.keys.find((k) => k.key_id === share.key_id);
    if (!key || proofs[share.path]) continue;
    const secretKey = await unlockLeafKey(key, share);
    proofs[share.path] = proveShare({ commitments: view.commitments, path: share.path, share: openShare(secretKey, share, { secret, version: view.request.procedure_version }), digest: view.digest });
    forget(secretKey);
  }
  if (Object.keys(proofs).length) await sendStatement(secret, view.digest, { typ: 'notjustme-possession/1', holder: `person:${view.me}`, proofs });
}

/** What a finished drill found. */
function drillBlock(drill, names) {
  const list = (ids) => ids.map((p) => names[p] || p).join(', ');
  return h('section#drill-result', null, h('h2', null, 'What the drill found'),
    drill.proven.length ? h('p', null, `Proved they can still open their pieces: ${list(drill.proven)}.`) : null,
    drill.unproven.length ? h('p.warn', null, `Did not prove it: ${list(drill.unproven)}. If they have lost a device, they should set up a new one, and the secret should be changed to use it.`) : null,
    h('p', null, drill.would_open ? 'The people who proved it could open the secret together.' : 'The people who proved it could not open the secret on their own.'));
}

/** Whether an anchor has already done its part: its share is here, or for a gate it saw this person lately. */
export const placeDone = (view, anchor) => view.released_by.includes(`place:${anchor}`) || !!view.place_proofs?.[view.me];

/** Whether this person still has to show they are at a weak place. */
export function needsPlace(place, view, mine, strength = 'weak') {
  if (place?.strength !== strength || !['open', 'ready'].includes(view.state)) return false;
  return place.who === 'everyone' || (place.who === 'requester') === mine;
}

/**
 * Weak place evidence (R5.2, R5.4): the phone names the salted cell it is in, using this person's
 * copy of the place, so the vault never learns where they are.
 */
async function shareLocation(info, view, me) {
  await act('Finding where you are', async () => {
    const definition = await placeOf(info, me);
    if (!definition) throw new Error('This place has not been shared with your key yet. It will be once someone involved opens the secret.');
    const p = await new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 20 * SECOND_MS }));
    await sendStatement(info.id, view.digest, { typ: 'notjustme-place/1', person: view.me, cell: cellOf(definition, p.coords), accuracy_m: Math.ceil(p.coords.accuracy) });
  });
  route();
}

/** Reads the anchor by Bluetooth, where this phone or browser can; its link opens the confirm screen. */
function nearbyButton() {
  const button = h('button#read-nearby', { type: 'button', hidden: true, onclick: async () => {
    const link = await act('Looking for the anchor', () => readNearby({ service: NEARBY_SERVICE, characteristic: NEARBY_LINK }));
    const hash = appHash(link);
    if (!hash?.startsWith('#/here/')) throw new Error('That device is not a Not Just Me anchor');
    location.hash = hash;
  } }, 'Read it from the anchor by Bluetooth');
  canReadNearby().then((yes) => { button.hidden = !yes; });
  return button;
}

/** Where to go to have this person's phone seen and heard, if they must; the check starts there. */
function senseHow(info, view, mine) {
  const place = info.procedure?.place;
  if (!needsPlace(place, view, mine, 'sensed') || placeDone(view, place.anchor)) return null;
  const where = info.anchors.find((a) => a.id === place.anchor)?.name || place.anchor;
  return h('p.place#sense-how', null, `At ${where}, touch the screen of the device there and choose your name. It will ask for your phone.`);
}

function presenceForm(secret, view, info) {
  const { anchor } = info.procedure.place;
  const where = info.anchors.find((a) => a.id === anchor)?.name || anchor;
  const code = h('input#presence-code', { required: true, maxlength: 12, autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false' });
  return h('form.place', { onsubmit: async (e) => {
    e.preventDefault();
    await act('Sending the code', () => sendStatement(secret, view.digest, { typ: 'notjustme-presence/1', person: view.me, anchor, code: code.value, via: 'typed' }));
    route();
  } },
  h('label', { for: 'presence-code' }, `Code shown on the anchor at ${where}`), code,
  h('button', { type: 'submit' }, 'Send code'),
  nearbyButton(),
  h('p.small', null, 'This shows you were where the anchor could be seen, within the last minute.'));
}

/**
 * Applies an approved change by re-sharing (spec/sharing.md §6): the proposer adds their own
 * contributions, and the vault combines them with the others', the time witness's and an anchor's.
 * Nobody sees the value. A time witness in the proposal must hold the new version, so the proposer
 * signs it on the same call (spec/witness.md §1).
 */
async function applyChange(secret, view, me) {
  await act('Applying the change', async () => {
    const mine = view.my_shares.filter((s) => s.holder === `person:${view.me}`);
    if (!mine.every((s) => view.contributed_by.includes(s.path))) await contributeMine(secret, view, me);
    const { procedure } = view.proposal;
    const signed = procedure.time || view.procedure_gate ? await signVersion({ secret, version: view.request.procedure_version + 1, procedure, fingerprint: view.fingerprint, gate: view.procedure_gate, person: view.me }) : null;
    const apply = () => api('POST', `/secrets/${secret}/requests/${view.digest}/reshare`, signed ? { body: { statement: signed.payload }, statement: signed.jws } : {});
    await withConsent(await api('GET', `/secrets/${secret}`), procedure, apply);
  });
  route();
}

/** Once a rotate request is approved: the new value, locked under the same procedure (R1.6). */
function rotateForm(secret, view) {
  const value = h('textarea#new-value', { required: true, rows: 3, maxlength: 4000, autocomplete: 'off', spellcheck: 'false' });
  return h('form', { onsubmit: async (e) => {
    e.preventDefault();
    await act('Locking the new value', async () => {
      const info = await api('GET', `/secrets/${secret}`);
      const bytes = new TextEncoder().encode(value.value);
      value.value = '';
      await commitVersion(`/secrets/${secret}/requests/${view.digest}/rotate`, { secret, version: view.request.procedure_version + 1, procedure: info.procedure, value: bytes, person: view.me });
    });
    route();
  } }, h('label', { for: 'new-value' }, 'The new value'), value, h('button.primary', { type: 'submit' }, 'Replace it'));
}

/** What a proposed change does and what it needs, for everyone deciding on it. */
function proposalBlock(proposal, names) {
  const removed = proposal.removed_people.map((p) => names[p] || p);
  return h('section.proposal', null,
    h('h2', null, 'The proposed procedure'), h('ul.preview', null, proposal.description.map((line) => h('li', null, line))),
    h('p#change-class', { dataset: { class: proposal.class } }, proposal.class === 'weakening'
      ? `This makes the secret easier to use. It cannot apply for ${Math.round(proposal.wait_seconds / DAY_SECONDS)} days, and anyone involved can stop it until then.`
      : proposal.class === 'strengthening' ? 'This makes the secret harder to use.' : 'This does not change who can use it.'),
    removed.length ? h('p', null, `${removed.join(' and ')} would no longer be asked; the others decide.`) : null,
    h('p.small', null, 'Nobody sees the secret to apply this: each person approving, and any time witness or anchor, passes on their piece of it under the new procedure.'));
}

async function reveal(secret, view, out, me) {
  if (view.request.kind === 'drill') {
    await act('Finishing the drill', async () => {
      if (!view.proven.some((p) => view.my_shares.some((s) => s.path === p))) await proveMine(secret, view, me);
      await api('POST', `/secrets/${secret}/requests/${view.digest}/release`);
    });
    return route();
  }
  const ephemeral = await loadRequestKey(view.digest);
  if (!ephemeral) return out.replaceChildren(h('p.warn', null, 'This request was opened in another browser. Reveal it there.'));
  const value = await act('Revealing', async () => {
    const r = await api('POST', `/secrets/${secret}/requests/${view.digest}/release`);
    if (r.kind === 'drill') return null;
    const { value: bytes, fingerprintKey } = recover({ ...r, secret, ephemeralSecretKey: ephemeral });
    // Re-key at once, so the shares released for this request are worthless from now on.
    await commitVersion(`/secrets/${secret}/requests/${view.digest}/rekey`, { secret, version: r.version + 1, procedure: r.procedure, value: bytes, person: view.me, fingerprintKey });
    return new TextDecoder().decode(bytes);
  });
  await deleteRequestKey(view.digest);
  if (value === null) return route();
  const shown = h('output#revealed', null, value);
  out.replaceChildren(
    h('h2', null, 'The secret'), shown,
    h('p.small', null, 'It is shown only here, now. Change it where it is used if you can: it has been seen.'),
    h('button', { onclick: () => { shown.textContent = ''; out.replaceChildren(h('p', null, 'Hidden.')); } }, 'Hide'),
  );
}

function matchingLine(view, mine, requester) {
  const label = view.gate ? 'Match this number with the DBA request: ' : mine ? 'Read this number to the people approving: ' : `Check that ${requester} sees the same number: `;
  return h('p.matching', null, label, h('strong#matching', null, view.gate?.number ?? view.matching_number));
}

function canAnswer(mine, view, info) {
  return !mine || Boolean(view.gate && info.procedure?.self_approval);
}

/** The request details people see before deciding how to answer. */
function requestContext(view, label, requester) {
  const when = new Date(view.request.opened_at * SECOND_MS).toLocaleString();
  const kind = { drill: 'Drill: nothing is revealed', change: 'Change what it takes', rotate: 'Replace the value', destroy: 'Destroy it for good', decrypt: 'Open a document', sign: 'Sign a message' }[view.request.kind] || 'Reveal';
  return h('dl.context', null,
    h('dt', null, 'Secret'), h('dd', null, label),
    h('dt', null, 'Asked by'), h('dd', null, requester),
    view.requested_by ? [h('dt', null, 'Requesting app origin'), h('dd.request-origin', null, h('code', null, view.requested_by))] : null,
    h('dt', null, 'For'), h('dd', null, view.request.purpose),
    h('dt', null, 'When'), h('dd', null, when),
    h('dt', null, 'Kind'), h('dd', null, kind),
    view.witness ? [h('dt', null, 'Time kept by'), h('dd', null, `${view.witness.id}, an independent witness`)] : null);
}

/** @param {string} secret @param {string} digest @param {any} me */
export async function requestView(secret, digest, me) {
  clearTimeout(timer);
  const [view, info] = await Promise.all([api('GET', `/secrets/${secret}/requests/${digest}`), api('GET', `/secrets/${secret}`)]);
  const names = Object.fromEntries(info.custodians.map((c) => [c.id, custodianName(c)]));
  const mine = view.request.requester === view.me;
  const observer = info.custodians.find((c) => c.id === view.me)?.role === 'observer';
  const change = view.request.kind === 'change';
  const answered = view.answers.filter((a) => a.typ === 'notjustme-answer/1').map((a) => a.person);
  const out = h('div#result');
  const pinInput = h('input#pin', { type: 'password', inputmode: 'numeric', autocomplete: 'off', pattern: '[0-9]{4,8}', maxlength: 8 });
  show(
    h('h1', { tabindex: -1 }, mine ? (change ? 'Your proposed change' : 'Your request') : change ? `${names[view.request.requester]} proposes a change to ${info.label}` : `${names[view.request.requester]} asks to use ${info.label}`),
    requestContext(view, info.label, names[view.request.requester]),
    gateDetails(secret, view, mine),
    matchingLine(view, mine, names[view.request.requester]),
    change && view.proposal ? proposalBlock(view.proposal, names) : null,
    keyRequestBlock(secret, view, me, names, out),
    view.drill ? drillBlock(view.drill, names) : null,
    h('h2', null, 'Answers'),
    h('ul', null, info.custodians.filter((c) => c.role !== 'observer').map((c) => {
      const a = view.answers.filter((x) => x.person === c.id && x.typ === 'notjustme-answer/1').at(-1);
      return h('li', null, `${custodianName(c)}: `, a ? (a.answer === 'approve' ? 'approved' : 'denied') : 'no answer yet');
    })),
    h('p#state', { dataset: { state: view.state } }, `State: ${view.state}`),
    view.failures.length && view.state === 'open' ? h('ul.small', null, view.failures.map((f) => h('li', null, f.message))) : null,
    observer ? h('p.small', null, 'You can see this request, but not answer it.') : null,
    duressBlock(secret, view, names),
    !observer && canAnswer(mine, view, info) && view.state === 'open' && !answered.includes(view.me) ? h('div.answer', null,
      me.pins_set ? [h('label', { for: 'pin' }, 'Your approval PIN'), pinInput] : null,
      h('button.primary.big#approve', { onclick: () => approve(secret, view, me, me.pins_set ? pinInput : null) }, 'Approve'),
      h('button.big.danger#deny', { onclick: async () => { await act('Denying', () => sendStatement(secret, digest, { typ: 'notjustme-answer/1', person: view.me, answer: 'deny' })); route(); } }, 'Deny')) : null,
    // Weak place evidence, when this person must be at the place (R5.2).
    needsPlace(info.procedure?.place, view, mine) ? h('div.place', null,
      h('button#share-location', { onclick: () => shareLocation(info, view, me) }, 'Share where I am'),
      h('p.small', null, "Weak evidence: your phone reports where it is. It is shown to everyone involved as the phone's own claim.")) : null,
    // Seen at a place by its anchor: type the code the anchor shows.
    needsPlace(info.procedure?.place, view, mine, 'witnessed') && !placeDone(view, info.procedure.place.anchor) ? presenceForm(secret, view, info) : null,
    senseHow(info, view, mine),
    // The person a dead man's switch watches stops it by checking in.
    info.procedure?.liveness?.person === view.me && ['open', 'ready'].includes(view.state) ? h('button.primary.big#check-in', { onclick: async () => {
      await act('Checking in', () => api('POST', `/secrets/${secret}/checkin`));
      route();
    } }, "I'm well: check in") : null,
    // During a wait, any custodian can stop the request (R2.4); the witness honours it too.
    !observer && ((change && view.proposal?.wait_seconds) || view.request.kind === 'destroy' || (info.procedure?.wait?.min_seconds && info.procedure.wait.veto !== 'none')) && ['open', 'ready'].includes(view.state) ? h('button.danger#veto', { onclick: async () => {
      if (!confirm('Stop this request? It cannot be used, and the person asking must start again.')) return;
      await act('Stopping', () => sendStatement(secret, digest, { typ: 'notjustme-veto/1', person: view.me }));
      route();
    } }, 'Stop this request') : null,
    mine && view.request.kind === 'rotate' && view.state === 'ready' ? rotateForm(secret, view) : null,
    mine && view.request.kind === 'destroy' && view.state === 'ready' ? h('button.big.danger#destroy', { onclick: async () => {
      if (!confirm(`Destroy ${info.label} for good? Nobody will ever be able to use it again.`)) return;
      await act('Destroying', () => api('POST', `/secrets/${secret}/requests/${digest}/destroy`));
      location.hash = `#/s/${secret}`;
    } }, 'Destroy it') : null,
    mine && change && view.state === 'ready' ? h('button.primary.big#apply', { onclick: () => applyChange(secret, view, me) }, 'Apply the change') : null,
    mine && ['reveal', 'drill'].includes(view.request.kind) && view.state === 'ready' ? h('button.primary.big#reveal', { onclick: () => reveal(secret, view, out, me) }, view.request.kind === 'drill' ? 'Finish the drill' : 'Reveal') : null,
    mine && ['open', 'ready'].includes(view.state) ? h('button#cancel', { onclick: async () => { await act('Cancelling', () => api('POST', `/secrets/${secret}/requests/${digest}/cancel`)); route(); } }, 'Cancel request') : null,
    out,
    h('p', null, h('a', { href: `#/s/${secret}` }, `Back to ${info.label}`)),
  );
  if (['open', 'ready'].includes(view.state)) follow(digest);
}
