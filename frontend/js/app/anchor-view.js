/**
 * Anchor mode (task W2): an old phone or tablet kept at a place. Pairing gives it its own key for
 * one secret; in anchor mode it shows a short code for each open request, changed every 15 seconds,
 * and releases the place share once everyone who must be there has typed a fresh code on their own
 * phone, or scanned the QR code beside it (packages/core/src/presence.js). Where the procedure asks for
 * phones to be seen and heard, it shows no codes: someone there starts a check (sense-check.js).
 * For an approval gate it holds no share: it tells the vault whom it saw (spec/anchors.md §6).
 *
 * Asking the vault every few seconds all year would cost far more than the secret does, so an anchor
 * nobody has touched for a while rests: it shows no codes and asks rarely. A touch wakes it (P15).
 */
import { MINUTE_MS } from '/lib/packages/core/durations.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { generateKeyPair } from '/lib/packages/core/hpke.js';
import { rewrapForRequest } from '/lib/packages/core/vault-crypto.js';
import { contribute } from '/lib/packages/core/reshare.js';
import { openShare } from '/lib/packages/core/keys.js';
import { ROTATE_MS, acceptPresence, everyonePresent, markPresent, mustBePresent, nearbyLink, newCode, newPresenceState, recordShown } from '/lib/packages/core/presence.js';
import { OBSERVED, PLACE_PROOF } from '/lib/packages/core/place-proof.js';
import { PROCEDURE_ONLY } from '/lib/packages/core/gates.js';
import { SENSED } from '/lib/packages/core/sense.js';
import { h, show } from './dom.js';
import { api, getConfig, sendStatement, vaultOrigin } from './session.js';
import { nearbyStatus, serveNearby } from './native.js';
import { loadAnchorKey, saveAnchorKey } from './store.js';
import { act } from './main.js';
import { qrImage } from './qr-image.js';
import { senseCheck } from './sense-check.js';
import { canSense } from './senses.js';

let running = 0; // the anchor screen that is polling, if any
/** How often an anchor asks the vault for news: awake, and resting. */
const AWAKE_MS = 3000;
const RESTING_MS = 10 * MINUTE_MS;
/** How long it stays awake after it starts or is touched. */
const WAKE_MS = 5 * MINUTE_MS;

/** What to do at an anchor, by how its place is checked. */
const howTo = (place, nearby) => place?.strength === 'sensed'
  ? 'If it is resting, touch it first. Choose your name when you are here, and have your phone ready.'
  : `If it is resting, touch it first. Type the code below on your own phone${nearby ? ', tap your phone on this device, read it by Bluetooth,' : ''} or scan the QR code.`;

/** Replaces what the anchor shows only when it changed, so a button under a finger stays. */
function refresh(list, next) {
  if (list.children.length !== 1 || !list.firstElementChild.isEqualNode(next)) list.replaceChildren(next);
}

/** The current code for a request, a new one every ROTATE_MS. */
function codeFor(codes, state, digest, now) {
  let shown = codes.get(digest);
  if (!shown || now - shown.at >= ROTATE_MS) {
    shown = { code: newCode(), at: now };
    codes.set(digest, shown);
    recordShown(state, { code: shown.code, request: digest, shown_at: now });
  }
  return shown.code;
}

/**
 * A request that still waits: with its code, or with a button per person whose phone must be checked.
 * @param {string} title
 * @param {{id: string, name: string}[]} missing who must still be seen
 * @param {{digest: string, code: string, check: ((person: {id: string, name: string}) => void) | null}} how
 */
function waitingRow(title, missing, { digest, code, check }) {
  return h('li', null, h('p', null, title),
    check
      ? missing.map((p) => h('button.big', { type: 'button', dataset: { request: digest, person: p.id }, onclick: () => check(p) }, `Check ${p.name}`))
      : h('p.code', { dataset: { request: digest } }, code.replace(/(.{4})/, '$1 ')),
    h('p.small', null, missing.length ? `Waiting for ${missing.map((p) => p.name).join(', ')}` : 'Waiting for approvals'));
}

/** Remembers which of a person's statements this anchor found good, until it says so. */
const observe = (observed, digest, { person, jti }) => observed.set(`${digest} ${person}`, jti);

/** Checks the codes people sent since the last round. */
function acceptCodes(view, { state, seen, observed, anchor, now }) {
  for (const a of view.answers.filter((x) => x.typ === 'notjustme-presence/1' && !seen.has(x.jti))) {
    seen.add(a.jti);
    if (acceptPresence(state, { ...a, request: view.digest }, { anchor, now }).ok) observe(observed, view.digest, a);
  }
}

/** An approval gate's request: tells the vault who was seen, and shows who still must be. */
async function gateRow(title, view, required, { secretId, anchor, place, names, observed, code, check }) {
  let proofs = view.place_proofs;
  for (const person of required) {
    const seen = observed.get(`${view.digest} ${person}`);
    if (!seen) continue;
    observed.delete(`${view.digest} ${person}`);
    ({ place_proofs: proofs } = await sendStatement(secretId, view.digest, { typ: PLACE_PROOF, person, anchor, method: OBSERVED[place.strength].method, seen }));
  }
  const missing = required.filter((p) => !proofs[p]).map((id) => ({ id, name: names[id] || id }));
  return required.length && !missing.length ? h('li', null, `${title} — seen here`) : waitingRow(title, missing, { digest: view.digest, code, check });
}

/** The place's shares, wrapped to the requester's one-time key. */
function rewrapped(secretId, view, shares, secretKey) {
  const where = { secret: secretId, version: view.request.procedure_version, digest: view.digest };
  return Object.fromEntries(shares.map((share) => [share.path, rewrapForRequest({ ...where, share, secretKey, ephemeralKey: view.request.ephemeral_key, commitments: view.commitments })]));
}

/** Runs one check in place of the list, whose buttons are hidden meanwhile. Resolves with the person's answer if it passed. */
async function checkPhone(about, { list, panel, here }) {
  list.hidden = true;
  const { ok, reason, answer } = await senseCheck(about, panel, { here, answerTo: (nonce) => answerFor(about.secret, about, nonce) });
  list.hidden = false;
  panel.replaceChildren(ok
    ? h('p#sense-result', { role: 'status' }, `${about.name}'s phone was seen and heard.`)
    : h('p.warn#sense-result', { role: 'status' }, `${about.name} was not checked: ${reason}. You can start again.`));
  return ok ? answer : null;
}

/** The signed answer the vault holds to one challenge, or null. */
async function answerFor(secretId, { request, person }, nonce) {
  const view = await api('GET', `/secrets/${secretId}/requests/${request}`);
  return view.answers.find((a) => a.typ === SENSED && a.person === person && a.nonce === nonce) || null;
}

/** The owner's form, on the device that will stay at the place. */
export function pairForm(secret) {
  const id = h('input#anchor-id', { required: true, pattern: '[a-z0-9][a-z0-9_\\-]{0,63}', placeholder: 'parents' });
  const name = h('input#anchor-name', { required: true, maxlength: 80, placeholder: "Parents' house" });
  const senses = h('input#anchor-senses', { type: 'checkbox' });
  const sensing = h('label.check', { for: 'anchor-senses', hidden: true }, senses, ' Its camera and microphone may check phones held up to it, when someone here starts a check');
  Promise.all([getConfig(), canSense()]).then(([cfg, can]) => { sensing.hidden = !(cfg.place_sensors && can); }, () => {});
  return h('form', { onsubmit: async (e) => {
    e.preventDefault();
    await act('Pairing this device', async () => {
      const pair = generateKeyPair();
      await saveAnchorKey(secret.id, id.value, pair.secretKey);
      const key = await api('POST', '/me/keys', { body: { public_key: bytesToHex(pair.publicKey), label: `anchor-${id.value}` } });
      await api('POST', `/secrets/${secret.id}/anchors`, { body: { anchor: id.value, name: name.value, key_id: key.key_id, ...(senses.checked ? { senses: true } : {}) } });
    });
    location.hash = `#/anchor/${secret.id}/${id.value}`;
  } },
  h('h3', null, 'Use this device as an anchor'),
  h('p.small', null, 'Do this on an old phone or tablet that will stay at the place, signed in as you. ', secret.type === PROCEDURE_ONLY
    ? 'It will say when people are there. The service behind the gate learns the short id below and which phone was there, never a name or where the place is.'
    : 'It will hold the place\'s piece of the key and show codes to people who are there.'),
  h('label', { for: 'anchor-id' }, 'Short id for the place'), id,
  h('label', { for: 'anchor-name' }, 'Name of the place'), name, sensing,
  h('button', { type: 'submit' }, 'Pair this device'));
}

/** Draws the anchor's screen; returns the parts of it that change. */
function anchorScreen(info, place, nearby) {
  const how = h('span', null, howTo(info.procedure?.place, nearby));
  const panel = h('div#anchor-check');
  const list = h('div#anchor-requests', { 'aria-live': 'polite' });
  // The QR code holds the same link as NFC and Bluetooth do, so any phone's camera can open it.
  const qr = h('figure#anchor-qr', { hidden: true }, h('figcaption.small', null, 'Or scan this with your phone\'s camera.'));
  show(h('h1', { tabindex: -1 }, place.name), h('p', null, `Anchor for ${info.label}. Keep this screen on. `, how), panel, list, qr);
  return { how, panel, list, qr };
}

/** Anchor mode for one secret and place. */
export async function anchorView(secretId, anchor) {
  const mine = ++running;
  const secretKey = await loadAnchorKey(secretId, anchor);
  const info = await api('GET', `/secrets/${secretId}`);
  const place = info.anchors.find((a) => a.id === anchor);
  if (!secretKey || !place?.mine) return show(h('h1', { tabindex: -1 }, 'Not an anchor'), h('p', null, 'This device was not paired as that anchor.'));
  const names = Object.fromEntries(info.custodians.map((c) => [c.id, c.name]));
  const state = newPresenceState();
  const codes = new Map(); // request digest -> {code, at}
  const seen = new Set();
  const observed = new Map(); // request digest and person -> the jti of their good answer, until told to the vault
  const released = new Map(); // request digest -> what was done, shown while the request is open
  let shownLink = '';
  navigator.wakeLock?.request('screen').catch(() => {});
  // In the apps, the anchor also serves its codes nearby: a tap (NFC) or Bluetooth (spec/anchors.md §2).
  const nearby = (await nearbyStatus())?.serve;
  let served = '';
  const serve = async (links) => {
    const key = JSON.stringify(links);
    if (!nearby || key === served) return;
    served = key;
    await serveNearby(links);
  };
  const { how, panel, list, qr } = anchorScreen(info, place, nearby);

  const showQr = (link) => {
    qr.hidden = !link;
    if (!link || link === shownLink) return;
    shownLink = link;
    qr.dataset.link = link;
    qr.querySelector('svg')?.remove();
    qr.prepend(qrImage(link, 'QR code of this anchor\'s link'));
  };
  const here = () => mine === running && location.hash.startsWith(`#/anchor/${secretId}/${anchor}`);
  // performance.now() never jumps, unlike a tablet's clock being set.
  let awakeUntil = performance.now() + WAKE_MS;
  const awake = () => performance.now() < awakeUntil;
  const seenHere = (r) => !released.has(r.digest) && state.present.get(r.digest)?.size;
  const tick = async () => {
    const now = Date.now();
    const { requests } = await api('GET', `/secrets/${secretId}/requests`);
    const open = requests.filter((r) => ['open', 'ready'].includes(r.state));
    // Resting: say whether anyone is asking. Once someone was seen here, an approval may be all that was
    // missing, so look properly.
    if (!awake() && !open.some(seenHere)) {
      codes.clear();
      await serve(null);
      showQr(null);
      return refresh(list, h('p.big#resting', null, open.length ? 'Someone is asking. Touch this screen to begin.' : 'Resting. Touch this screen when you are here.'));
    }
    // The secret may have been locked, or re-keyed, since anchor mode started.
    const current = await api('GET', `/secrets/${secretId}`);
    if (current.procedure?.place?.anchor !== anchor) {
      await serve(null);
      showQr(null);
      return refresh(list, h('p', null, 'No open requests.'));
    }
    const sensed = current.procedure.place.strength === 'sensed';
    how.textContent = howTo(current.procedure.place, nearby);
    const rows = [];
    for (const r of open) {
      if (released.has(r.digest)) {
        rows.push(h('li', null, released.get(r.digest)));
        continue;
      }
      const code = sensed ? '' : codeFor(codes, state, r.digest, now);
      const view = await api('GET', `/secrets/${secretId}/requests/${r.digest}`);
      acceptCodes(view, { state, seen, observed, anchor, now });
      const required = mustBePresent(current.procedure.place, { requester: view.request.requester, approved: view.approved.filter((p) => !current.custodians.some((c) => c.id === p && c.role === 'agent')) });
      const title = `${names[r.requester]}: ${r.purpose}`;
      const ask = sensed ? (p) => check(r, p) : null;
      if (current.type === PROCEDURE_ONLY) {
        rows.push(await gateRow(title, view, required, { secretId, anchor, place: current.procedure.place, names, observed, code, check: ask }));
        continue;
      }
      const placeShares = view.my_shares.filter((s) => s.holder === `place:${anchor}`);
      // A change is re-shared: the anchor passes its share on under the proposal instead (L2).
      if (view.reshare && everyonePresent(state, r.digest, required) && !placeShares.every((s) => view.contributed_by.includes(s.path))) {
        const keys = await api('GET', `/secrets/${secretId}/keys`);
        const version = view.request.procedure_version;
        const contributions = placeShares.map((share) => contribute({ secret: secretId, version: version + 1, from: share.path, share: openShare(secretKey, share, { secret: secretId, version }), procedure: view.proposal.procedure, keys }));
        await sendStatement(secretId, r.digest, { typ: 'notjustme-contribution/1', holder: `place:${anchor}`, contributions });
        released.set(r.digest, `${title} — seen here, passed on`);
        rows.push(h('li', null, released.get(r.digest)));
        continue;
      }
      if (!view.reshare && everyonePresent(state, r.digest, required) && !view.released_by.includes(`place:${anchor}`)) {
        await sendStatement(secretId, r.digest, { typ: 'notjustme-release/1', holder: `place:${anchor}`, wrapped: rewrapped(secretId, view, placeShares, secretKey) });
        released.set(r.digest, `${title} — seen here, released`);
        rows.push(h('li', null, released.get(r.digest)));
        continue;
      }
      const missing = required.filter((p) => !state.present.get(r.digest)?.has(p)).map((id) => ({ id, name: names[id] || id }));
      rows.push(waitingRow(title, missing, { digest: r.digest, code, check: ask }));
    }
    const live = open.filter((r) => !sensed && !released.has(r.digest)).map((r) => ({ request: r.digest, code: codes.get(r.digest).code }));
    const link = (via) => nearbyLink({ origin: vaultOrigin(), via, secret: secretId, anchor, codes: live });
    await serve(live.length ? { nfc: link('nfc'), ble: link('ble') } : null);
    showQr(live.length ? link('qr') : null);
    refresh(list, rows.length ? h('ul.cards', null, rows) : h('p', null, 'No open requests.'));
  };
  // Each round starts after the last one ends: overlapping rounds could release twice, and overwrite
  // what the other one showed.
  let timer = null;
  let busy = false;
  const round = async () => {
    clearTimeout(timer);
    busy = true;
    if (here()) await tick().catch((e) => list.prepend(h('p.warn', null, e.message)));
    busy = false;
    if (here()) timer = setTimeout(round, awake() ? AWAKE_MS : RESTING_MS);
    else {
      for (const event of ['pointerdown', 'keydown']) document.removeEventListener(event, touched);
      if (mine === running) await serve(null);
    }
  };
  const check = async (r, { id: person, name }) => {
    const about = { secret: secretId, anchor, request: r.digest, person, name, purpose: r.purpose };
    const answer = await checkPhone(about, { list, panel, here });
    if (!answer) return;
    markPresent(state, about);
    observe(observed, r.digest, answer);
    if (!busy) round();
  };
  const touched = () => {
    const resting = !awake();
    awakeUntil = performance.now() + WAKE_MS;
    // A round under way sees the new time when it ends.
    if (resting && !busy) round();
  };
  for (const event of ['pointerdown', 'keydown']) document.addEventListener(event, touched);
  await round();
}
