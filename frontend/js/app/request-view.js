/**
 * A request. Approvers see the context first (who asks, what for, when, the matching number) and
 * answer on one screen with large buttons (R3.5, R3.10, R10.6). The requester reveals once it is
 * approved, and the secret is re-keyed at once (master plan §3.2).
 */
import { recover, rewrapForRequest } from '/lib/packages/core/vault-crypto.js';
import { h, show } from './dom.js';
import { api, commitVersion, sendStatement } from './session.js';
import { unlockLeafKey } from './leaf.js';
import { deleteRequestKey, loadRequestKey } from './store.js';
import { act, route } from './main.js';

let timer = null;

async function approve(secret, view, me) {
  await act('Unlocking your share', async () => {
    await sendStatement(secret, view.digest, { typ: 'notjustme-answer/1', person: view.me, answer: 'approve' });
    const wrapped = {};
    for (const share of view.my_shares.filter((s) => s.holder === `person:${view.me}`)) {
      const key = me.keys.find((k) => k.key_id === share.key_id);
      if (!key || wrapped[share.path]) continue;
      const secretKey = await unlockLeafKey(key);
      wrapped[share.path] = rewrapForRequest({ secret, version: view.request.procedure_version, share, secretKey, ephemeralKey: view.request.ephemeral_key, digest: view.digest });
      secretKey.fill(0);
    }
    if (Object.keys(wrapped).length) await sendStatement(secret, view.digest, { typ: 'notjustme-release/1', holder: `person:${view.me}`, wrapped });
  });
  route();
}

/** Whether this person still has to show they are at a weak place. */
function needsPlace(place, view, mine, strength = 'weak') {
  if (place?.strength !== strength || !['open', 'ready'].includes(view.state)) return false;
  return place.who === 'everyone' || (place.who === 'requester') === mine;
}

async function shareLocation(secret, view) {
  await act('Finding where you are', async () => {
    const p = await new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 20000 }));
    await sendStatement(secret, view.digest, { typ: 'notjustme-place/1', person: view.me, lat_e6: Math.round(p.coords.latitude * 1e6), lon_e6: Math.round(p.coords.longitude * 1e6), accuracy_m: Math.ceil(p.coords.accuracy) });
  });
  route();
}

function presenceForm(secret, view, info) {
  const { anchor } = info.procedure.place;
  const where = info.anchors.find((a) => a.id === anchor)?.name || anchor;
  const code = h('input#presence-code', { required: true, maxlength: 12, autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false' });
  return h('form.place', { onsubmit: async (e) => {
    e.preventDefault();
    await act('Sending the code', () => sendStatement(secret, view.digest, { typ: 'notjustme-presence/1', person: view.me, anchor, code: code.value }));
    route();
  } },
  h('label', { for: 'presence-code' }, `Code shown on the anchor at ${where}`), code,
  h('button', { type: 'submit' }, 'Send code'),
  h('p.small', null, 'This shows you were where the anchor could be seen, within the last minute.'));
}

async function reveal(secret, view, out) {
  const ephemeral = await loadRequestKey(view.digest);
  if (!ephemeral) return out.replaceChildren(h('p.warn', null, 'This request was opened in another browser. Reveal it there.'));
  const value = await act('Revealing', async () => {
    const r = await api('POST', `/secrets/${secret}/requests/${view.digest}/release`);
    if (r.kind === 'drill') return null;
    const bytes = recover({ secret, version: r.version, procedure: r.procedure, digest: r.digest, releases: r.releases, ephemeralSecretKey: ephemeral, ciphertext: r.ciphertext });
    // Re-key at once, so the shares released for this request are worthless from now on.
    await commitVersion(`/secrets/${secret}/requests/${view.digest}/rekey`, { secret, version: r.version + 1, procedure: r.procedure, value: bytes, person: view.me });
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

/** @param {string} secret @param {string} digest @param {any} me */
export async function requestView(secret, digest, me) {
  clearTimeout(timer);
  const [view, info] = await Promise.all([api('GET', `/secrets/${secret}/requests/${digest}`), api('GET', `/secrets/${secret}`)]);
  const names = Object.fromEntries(info.custodians.map((c) => [c.id, c.name]));
  const mine = view.request.requester === view.me;
  const answered = view.answers.filter((a) => a.typ === 'notjustme-answer/1').map((a) => a.person);
  const out = h('div#result');
  const when = new Date(view.request.opened_at * 1000).toLocaleString();
  show(
    h('h1', { tabindex: -1 }, mine ? 'Your request' : `${names[view.request.requester]} asks to use ${info.label}`),
    h('dl.context', null,
      h('dt', null, 'Secret'), h('dd', null, info.label),
      h('dt', null, 'Asked by'), h('dd', null, names[view.request.requester]),
      h('dt', null, 'For'), h('dd', null, view.request.purpose),
      h('dt', null, 'When'), h('dd', null, when),
      h('dt', null, 'Kind'), h('dd', null, view.request.kind === 'drill' ? 'Drill: nothing is revealed' : 'Reveal'),
      view.witness ? [h('dt', null, 'Time kept by'), h('dd', null, `${view.witness.id}, an independent witness`)] : null),
    h('p.matching', null, mine ? 'Read this number to the people approving: ' : `Check that ${names[view.request.requester]} sees the same number: `, h('strong#matching', null, view.matching_number)),
    h('h2', null, 'Answers'),
    h('ul', null, info.custodians.map((c) => {
      const a = view.answers.filter((x) => x.person === c.id && x.typ === 'notjustme-answer/1').at(-1);
      return h('li', null, `${c.name}: `, a ? (a.answer === 'approve' ? 'approved' : 'denied') : 'no answer yet');
    })),
    h('p#state', { dataset: { state: view.state } }, `State: ${view.state}`),
    view.failures.length && view.state === 'open' ? h('ul.small', null, view.failures.map((f) => h('li', null, f.message))) : null,
    !mine && view.state === 'open' && !answered.includes(view.me) ? h('div.answer', null,
      h('button.primary.big#approve', { onclick: () => approve(secret, view, me) }, 'Approve'),
      h('button.big.danger#deny', { onclick: async () => { await act('Denying', () => sendStatement(secret, digest, { typ: 'notjustme-answer/1', person: view.me, answer: 'deny' })); route(); } }, 'Deny')) : null,
    // Weak place evidence, when this person must be at the place (R5.2).
    needsPlace(info.procedure?.place, view, mine) ? h('div.place', null,
      h('button#share-location', { onclick: () => shareLocation(secret, view) }, 'Share where I am'),
      h('p.small', null, "Weak evidence: your phone reports where it is. It is shown to everyone involved as the phone's own claim.")) : null,
    // Seen at a place by its anchor: type the code the anchor shows.
    needsPlace(info.procedure?.place, view, mine, 'witnessed') && !view.released_by.includes(`place:${info.procedure.place.anchor}`) ? presenceForm(secret, view, info) : null,
    // The person a dead man's switch watches stops it by checking in.
    info.procedure?.liveness?.person === view.me && ['open', 'ready'].includes(view.state) ? h('button.primary.big#check-in', { onclick: async () => {
      await act('Checking in', () => api('POST', `/secrets/${secret}/checkin`));
      route();
    } }, "I'm well: check in") : null,
    // During a wait, any custodian can stop the request (R2.4); the witness honours it too.
    info.procedure?.wait?.min_seconds && info.procedure.wait.veto !== 'none' && ['open', 'ready'].includes(view.state) ? h('button.danger#veto', { onclick: async () => {
      if (!confirm('Stop this request? It cannot be used, and the person asking must start again.')) return;
      await act('Stopping', () => sendStatement(secret, digest, { typ: 'notjustme-veto/1', person: view.me }));
      route();
    } }, 'Stop this request') : null,
    mine && view.state === 'ready' ? h('button.primary.big#reveal', { onclick: () => reveal(secret, view, out) }, view.request.kind === 'drill' ? 'Finish the drill' : 'Reveal') : null,
    mine && ['open', 'ready'].includes(view.state) ? h('button#cancel', { onclick: async () => { await act('Cancelling', () => api('POST', `/secrets/${secret}/requests/${digest}/cancel`)); route(); } }, 'Cancel request') : null,
    out,
    h('p', null, h('a', { href: `#/s/${secret}` }, `Back to ${info.label}`)),
  );
  if (['open', 'ready'].includes(view.state)) timer = setTimeout(() => location.hash.endsWith(digest) && !document.querySelector('#revealed') && route(), 5000);
}
