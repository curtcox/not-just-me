/**
 * Anchor mode (task W2): an old phone or tablet kept at a place. Pairing gives it its own key for
 * one secret; in anchor mode it shows a short code for each open request, changed every 15 seconds,
 * and releases the place share once everyone who must be there has typed a fresh code on their own
 * phone, or scanned the QR code beside it (packages/core/src/presence.js).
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
import { ROTATE_MS, acceptPresence, everyonePresent, mustBePresent, nearbyLink, newCode, newPresenceState, recordShown } from '/lib/packages/core/presence.js';
import { encodeQr, qrPath } from '/lib/packages/core/qr.js';
import { h, show } from './dom.js';
import { api, sendStatement, vaultOrigin } from './session.js';
import { nearbyStatus, serveNearby } from './native.js';
import { loadAnchorKey, saveAnchorKey } from './store.js';
import { act } from './main.js';

let running = 0; // the anchor screen that is polling, if any
/** How often an anchor asks the vault for news: awake, and resting. */
const AWAKE_MS = 3000;
const RESTING_MS = 10 * MINUTE_MS;
/** How long it stays awake after it starts or is touched. */
const WAKE_MS = 5 * MINUTE_MS;
const SVG = 'http://www.w3.org/2000/svg';

/** A QR code of a link, as SVG with the standard quiet zone; a phone's camera opens the link. */
function qrImage(link) {
  const qr = encodeQr(link);
  const side = qr.size + 8;
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', `0 0 ${side} ${side}`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'QR code of this anchor\'s link');
  const back = document.createElementNS(SVG, 'rect');
  for (const [k, v] of Object.entries({ width: side, height: side, fill: '#fff' })) back.setAttribute(k, String(v));
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', qrPath(qr));
  path.setAttribute('fill', '#000');
  svg.append(back, path);
  return svg;
}

/** The owner's form, on the device that will stay at the place. */
export function pairForm(secret) {
  const id = h('input#anchor-id', { required: true, pattern: '[a-z0-9][a-z0-9_\\-]{0,63}', placeholder: 'parents' });
  const name = h('input#anchor-name', { required: true, maxlength: 80, placeholder: "Parents' house" });
  return h('form', { onsubmit: async (e) => {
    e.preventDefault();
    await act('Pairing this device', async () => {
      const pair = generateKeyPair();
      await saveAnchorKey(secret.id, id.value, pair.secretKey);
      const key = await api('POST', '/me/keys', { body: { public_key: bytesToHex(pair.publicKey), label: `anchor-${id.value}` } });
      await api('POST', `/secrets/${secret.id}/anchors`, { body: { anchor: id.value, name: name.value, key_id: key.key_id } });
    });
    location.hash = `#/anchor/${secret.id}/${id.value}`;
  } },
  h('h3', null, 'Use this device as an anchor'),
  h('p.small', null, 'Do this on an old phone or tablet that will stay at the place, signed in as you. It will hold the place\'s piece of the key and show codes to people who are there.'),
  h('label', { for: 'anchor-id' }, 'Short id for the place'), id,
  h('label', { for: 'anchor-name' }, 'Name of the place'), name,
  h('button', { type: 'submit' }, 'Pair this device'));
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
  const released = new Map(); // request digest -> what was done, shown while the request is open
  const list = h('div#anchor-requests', { 'aria-live': 'polite' });
  // The QR code holds the same link as NFC and Bluetooth do, so any phone's camera can open it.
  const qr = h('figure#anchor-qr', { hidden: true }, h('figcaption.small', null, 'Or scan this with your phone\'s camera.'));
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
  show(h('h1', { tabindex: -1 }, place.name),
    h('p', null, `Anchor for ${info.label}. Keep this screen on. If it is resting, touch it first. Type the code below on your own phone${nearby ? ', tap your phone on this device, read it by Bluetooth,' : ''} or scan the QR code.`), list, qr);

  const showQr = (link) => {
    qr.hidden = !link;
    if (!link || link === shownLink) return;
    shownLink = link;
    qr.dataset.link = link;
    qr.querySelector('svg')?.remove();
    qr.prepend(qrImage(link));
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
      return list.replaceChildren(h('p.big#resting', null, open.length ? 'Someone is asking. Touch this screen to show the codes.' : 'Resting. Touch this screen when you are here to show the codes.'));
    }
    // The secret may have been locked, or re-keyed, since anchor mode started.
    const current = await api('GET', `/secrets/${secretId}`);
    if (current.procedure?.place?.anchor !== anchor) {
      await serve(null);
      showQr(null);
      return list.replaceChildren(h('p', null, 'No open requests.'));
    }
    const rows = [];
    for (const r of open) {
      if (released.has(r.digest)) {
        rows.push(h('li', null, released.get(r.digest)));
        continue;
      }
      let shown = codes.get(r.digest);
      if (!shown || now - shown.at >= ROTATE_MS) {
        shown = { code: newCode(), at: now };
        codes.set(r.digest, shown);
        recordShown(state, { code: shown.code, request: r.digest, shown_at: now });
      }
      const view = await api('GET', `/secrets/${secretId}/requests/${r.digest}`);
      for (const a of view.answers.filter((x) => x.typ === 'notjustme-presence/1' && !seen.has(x.jti))) {
        seen.add(a.jti);
        acceptPresence(state, { ...a, request: r.digest }, { anchor, now });
      }
      const required = mustBePresent(current.procedure.place, { requester: view.request.requester, approved: view.approved.filter((p) => !current.custodians.some((c) => c.id === p && c.role === 'agent')) });
      const placeShares = view.my_shares.filter((s) => s.holder === `place:${anchor}`);
      // A change is re-shared: the anchor passes its share on under the proposal instead (L2).
      if (view.reshare && everyonePresent(state, r.digest, required) && !placeShares.every((s) => view.contributed_by.includes(s.path))) {
        const keys = await api('GET', `/secrets/${secretId}/keys`);
        const version = view.request.procedure_version;
        const contributions = placeShares.map((share) => contribute({ secret: secretId, version: version + 1, from: share.path, share: openShare(secretKey, share, { secret: secretId, version }), procedure: view.proposal.procedure, keys }));
        await sendStatement(secretId, r.digest, { typ: 'notjustme-contribution/1', holder: `place:${anchor}`, contributions });
        released.set(r.digest, `${names[r.requester]}: ${r.purpose} — seen here, passed on`);
        rows.push(h('li', null, released.get(r.digest)));
        continue;
      }
      if (!view.reshare && everyonePresent(state, r.digest, required) && !view.released_by.includes(`place:${anchor}`)) {
        const wrapped = {};
        for (const share of placeShares) {
          wrapped[share.path] = rewrapForRequest({ secret: secretId, version: view.request.procedure_version, share, secretKey, ephemeralKey: view.request.ephemeral_key, digest: r.digest, commitments: view.commitments });
        }
        await sendStatement(secretId, r.digest, { typ: 'notjustme-release/1', holder: `place:${anchor}`, wrapped });
        released.set(r.digest, `${names[r.requester]}: ${r.purpose} — seen here, released`);
        rows.push(h('li', null, released.get(r.digest)));
        continue;
      }
      const waiting = required.filter((p) => !state.present.get(r.digest)?.has(p)).map((p) => names[p] || p);
      rows.push(h('li', null, h('p', null, `${names[r.requester]}: ${r.purpose}`), h('p.code', { dataset: { request: r.digest } }, shown.code.replace(/(.{4})/, '$1 ')),
        h('p.small', null, waiting.length ? `Waiting for ${waiting.join(', ')}` : 'Waiting for approvals')));
    }
    const live = open.filter((r) => !released.has(r.digest)).map((r) => ({ request: r.digest, code: codes.get(r.digest).code }));
    const link = (via) => nearbyLink({ origin: vaultOrigin(), via, secret: secretId, anchor, codes: live });
    await serve(live.length ? { nfc: link('nfc'), ble: link('ble') } : null);
    showQr(live.length ? link('qr') : null);
    list.replaceChildren(rows.length ? h('ul.cards', null, rows) : h('p', null, 'No open requests.'));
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
  const touched = () => {
    const resting = !awake();
    awakeUntil = performance.now() + WAKE_MS;
    // A round under way sees the new time when it ends.
    if (resting && !busy) round();
  };
  for (const event of ['pointerdown', 'keydown']) document.addEventListener(event, touched);
  await round();
}
