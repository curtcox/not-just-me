/**
 * "You are at the anchor" (spec/anchors.md §2): the screen a nearby link opens, from a tapped NFC
 * anchor, one read by Bluetooth, or the QR code on its screen. It names the place and each request
 * the anchor is showing, and sends the code only once the person confirms, as typing it would.
 */
import { parseNearby } from '/lib/packages/core/presence.js';
import { h, show } from './dom.js';
import { api, sendStatement } from './session.js';
import { act } from './main.js';
import { needsPlace } from './request-view.js';

const HOW = { nfc: 'tapped', ble: 'found by Bluetooth', qr: 'scanned' };

/** @param {string[]} parts the route after `#/here/` */
export async function nearbyView(parts) {
  const link = parseNearby(parts);
  if (!link) return show(h('h1', { tabindex: -1 }, 'Not an anchor link'), h('p', null, 'This link does not come from a Not Just Me anchor.'));
  const info = await api('GET', `/secrets/${link.secret}`).catch(() => null);
  const place = info?.anchors.find((a) => a.id === link.anchor);
  if (!place || info.procedure?.place?.anchor !== link.anchor) {
    return show(h('h1', { tabindex: -1 }, 'Nothing to do here'), h('p', null, 'This anchor is not for a secret you are in, or the secret no longer uses it.'));
  }
  const names = Object.fromEntries(info.custodians.map((c) => [c.id, c.name]));
  const rows = [];
  for (const { request, code } of link.codes) {
    const view = await api('GET', `/secrets/${link.secret}/requests/${request}`).catch(() => null);
    if (!view || view.released_by.includes(`place:${link.anchor}`)) continue;
    if (!needsPlace(info.procedure.place, view, view.request.requester === view.me, 'witnessed')) continue;
    rows.push(h('li', null,
      h('p', null, `${names[view.request.requester] || view.request.requester}: ${view.request.purpose}`),
      h('button.primary', { onclick: async () => {
        await act('Sending', () => sendStatement(link.secret, request, { typ: 'notjustme-presence/1', person: view.me, anchor: link.anchor, code, via: link.via }));
        location.hash = `#/s/${link.secret}/r/${request}`;
      } }, `I am at ${place.name}`)));
  }
  return show(
    h('h1', { tabindex: -1 }, place.name),
    h('p', null, `The anchor for ${info.label}, ${HOW[link.via]}. Confirm only if you are there now: a code is good for a minute.`),
    rows.length ? h('ul.cards', null, rows) : h('p', null, 'No request here needs you to be seen at this place.'),
    h('a.button', { href: '#/' }, 'Not now'));
}
