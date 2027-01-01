/**
 * One check at the anchor (spec/anchors.md §5): says what will happen, and once someone there starts
 * it, turns the sensors on, shows the challenge and watches for the phone's answer. The sensors close
 * on success, refusal, timeout, cancel, a lost permission, or when this screen is left or hidden.
 */
import { SECOND_MS } from '/lib/packages/core/durations.js';
import { SENSE_MS, decideCheck, senseLink, startCheck } from '/lib/packages/core/sense.js';
import { h } from './dom.js';
import { qrImage } from './qr-image.js';
import { chime, openSensors } from './senses.js';
import { vaultOrigin } from './session.js';

const LOOK_MS = 250;
const ASK_MS = 2 * SECOND_MS;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Watches until the check is decided, or `ended` gives a reason to stop. */
async function watch(check, sensors, { answerTo, ended }) {
  let answer = null;
  let seen = '';
  let asked = -Infinity;
  while (!ended()) {
    const now = performance.now();
    const samples = sensors.listen();
    seen = (await sensors.look()) || seen;
    // Not awaited: the microphone must be read again before the browser forgets what it heard.
    if (!answer && seen && now - asked >= ASK_MS) {
      asked = now;
      answerTo(check.nonce).then((found) => { answer ||= found; }, () => {});
    }
    const result = decideCheck(check, { jws: answer?.jws || '', seen, samples, rate: sensors.rate, now });
    if (!result.waiting) return { ...result, answer };
    await pause(LOOK_MS);
  }
  return { ok: false, reason: ended() };
}

/** The sensors' part of a check, from the chime until they are off again. */
async function observe(about, panel, { audio, cancel, stop, answerTo, ended }) {
  const light = h('p.capture-light#capture-light', { role: 'status' }, 'Camera and microphone are on');
  let sensors = null;
  try {
    panel.replaceChildren(light, cancel);
    await audio.resume();
    await chime(audio);
    if (ended()) return { ok: false, reason: ended() };
    sensors = await openSensors(audio, { onLost: () => stop('the camera or microphone was turned off') });
    const check = startCheck({ request: about.request, anchor: about.anchor, person: about.person, now: performance.now() });
    const link = senseLink({ origin: vaultOrigin(), secret: about.secret, check });
    panel.replaceChildren(light,
      h('figure#sense-qr', { dataset: { link } }, qrImage(link, 'QR code of this check\'s link'), h('figcaption', null, `${about.name}: scan this with your phone's camera, then hold your phone's screen up to this device.`)),
      h('p.small', null, `The check ends by itself after ${SENSE_MS / SECOND_MS} seconds.`), cancel);
    return await watch(check, sensors, { answerTo, ended });
  } catch (error) {
    return { ok: false, reason: error.name === 'NotAllowedError' ? 'the camera and microphone were not allowed' : `the camera or microphone did not work (${error.name})` };
  } finally {
    sensors?.stop();
    await audio.close();
  }
}

/**
 * Runs one check in `panel`, which the caller replaces afterwards.
 * @param {{secret: string, anchor: string, request: string, person: string, name: string, purpose: string}} about
 * @param {HTMLElement} panel
 * @param {{answerTo: (nonce: string) => Promise<{jws: string, jti: string} | null>, here: () => boolean}} ways
 *   answerTo: the signed answer the vault holds for a challenge; here: whether the anchor screen is still open
 * @returns {Promise<{ok: boolean, reason?: string, answer?: {jws: string, jti: string} | null}>} answer: the person's statement
 */
export async function senseCheck(about, panel, { answerTo, here }) {
  let stopped = '';
  const stop = (why) => { stopped ||= why; };
  const ended = () => stopped || (here() ? '' : 'the anchor screen was closed') || (document.hidden ? 'the anchor screen was hidden' : '');
  const cancel = h('button#sense-cancel', { type: 'button', onclick: () => stop('it was cancelled') }, 'Cancel');
  let audio = null;
  const start = h('button.primary.big#sense-start', { type: 'button', onclick: () => { audio ||= new AudioContext(); } }, 'Start the check');
  panel.replaceChildren(
    h('h2', { tabindex: -1 }, `Check ${about.name}`),
    h('p', null, `${about.purpose}. This device's camera and microphone will be on for up to a minute, to see and hear ${about.name}'s phone.`),
    h('p', null, 'Pictures and sound stay on this device and are forgotten when the check ends. Ask anyone nearby to step out of view. Cancel if they cannot, or if a child is in the room.'),
    start, ' ', cancel);
  panel.querySelector('h2').focus();
  while (!audio && !ended()) await pause(LOOK_MS);
  return audio ? observe(about, panel, { audio, cancel, stop, answerTo, ended }) : { ok: false, reason: ended() };
}
