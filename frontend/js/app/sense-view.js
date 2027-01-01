/**
 * The phone's side of a check at an anchor (spec/anchors.md §5): the screen the anchor's link opens.
 * It says what the answer shares, and once the person agrees signs the challenge, shows the answer as
 * a code and plays its sound until the anchor is satisfied or the check is over. This phone's own
 * camera and microphone are never used.
 */
import { SENSED, SENSE_MS, SOUND_MS, parseSense, responseText, soundOf, soundSamples } from '/lib/packages/core/sense.js';
import { h, show } from './dom.js';
import { api, sendSigned, signStatement } from './session.js';
import { act } from './main.js';
import { qrImage } from './qr-image.js';
import { needsPlace } from './request-view.js';
import { playSamples } from './senses.js';

/** The silence between one playing of the sound and the next. */
const GAP_MS = 400;

/** Plays the answer until the anchor has released its share, the time is up, or the screen is left. */
async function playAnswer(audio, samples, shown, { secret, request, anchor }) {
  const until = performance.now() + SENSE_MS;
  for (let round = 1; shown.isConnected && performance.now() < until; round++) {
    playSamples(audio, samples);
    await new Promise((resolve) => setTimeout(resolve, SOUND_MS + GAP_MS));
    if (round % 2) continue;
    const view = await api('GET', `/secrets/${secret}/requests/${request}`).catch(() => null);
    if (view?.released_by.includes(`place:${anchor}`)) return true;
  }
  return false;
}

/** Signs and sends the answer, then shows and plays it. */
async function answerCheck(link, { me, place, back }) {
  // Made while the press still counts, so that the browser lets it play.
  const audio = new AudioContext();
  try {
    const text = await act('Answering', async () => {
      const signed = await signStatement(link.request, { typ: SENSED, person: me, anchor: link.anchor, nonce: link.nonce });
      await sendSigned(link.secret, link.request, signed);
      return responseText(signed.jws);
    });
    const shown = h('figure#sense-code', { dataset: { answer: text } }, qrImage(text, 'QR code of your answer'), h('figcaption', null, 'Turn your sound up. Keep the code in front of its camera until this screen changes.'));
    show(h('h1', { tabindex: -1 }, `Hold this up to the device at ${place.name}`), shown, back('Stop'));
    const done = await playAnswer(audio, soundSamples(soundOf(link.nonce, text), audio.sampleRate), shown, link);
    // Another screen, perhaps another check's answer, is open now.
    if (!shown.isConnected) return;
    show(h('h1', { tabindex: -1 }, done ? `Seen and heard at ${place.name}` : 'The sound has stopped'),
      h('p', null, done ? 'The place has done its part.' : 'The device there says whether it worked. If it did not, start again there: more light, more sound and holding still help.'),
      back('Back to the request'));
  } finally {
    await audio.close();
  }
}

/** @param {string[]} parts the route after `#/sense/` */
export async function senseView(parts) {
  const link = parseSense(parts);
  if (!link) return show(h('h1', { tabindex: -1 }, 'Not an anchor link'), h('p', null, 'This link does not come from a Not Just Me anchor.'));
  const info = await api('GET', `/secrets/${link.secret}`).catch(() => null);
  const view = info && await api('GET', `/secrets/${link.secret}/requests/${link.request}`).catch(() => null);
  const place = info?.anchors.find((a) => a.id === link.anchor);
  const needed = view && place && info.procedure?.place?.anchor === link.anchor && needsPlace(info.procedure.place, view, view.request.requester === view.me, 'sensed');
  if (!needed) return show(h('h1', { tabindex: -1 }, 'Nothing to do here'), h('p', null, 'This check is not for you, or it is over.'));
  const back = (label) => h('a.button', { href: `#/s/${link.secret}/r/${link.request}` }, label);
  return show(
    h('h1', { tabindex: -1 }, place.name),
    h('p', null, `The device there asks for your phone, for ${info.label}: ${view.request.purpose}.`),
    h('p', null, 'Your phone signs an answer, shows it as a code and plays a short sound. Everyone involved will see that you answered here, and when. Your phone\'s own camera and microphone stay off.'),
    h('button.primary.big#sense-answer', { onclick: () => answerCheck(link, { me: view.me, place, back }) }, 'Show my answer'), ' ', back('Not now'));
}
