/**
 * The camera, microphone and speaker for a check at an anchor (spec/anchors.md §5). Everything the
 * sensors give stays in this module's memory: no frame or sound is stored, logged or sent, and
 * `stop` clears what is left. The app turns the sensors on only from a button pressed at the anchor.
 */
import { isResponse } from '/lib/packages/core/sense.js';

const WINDOW = 32768; // the most sound the browser hands over at once
const KEEP_S = 3.5; // enough for one whole sound, wherever it starts

/** Whether this device and browser can check: a camera, a microphone, and a reader for the code. */
export async function canSense() {
  if (!navigator.mediaDevices?.getUserMedia || !('BarcodeDetector' in window)) return false;
  return (await window.BarcodeDetector.getSupportedFormats().catch(() => [])).includes('qr_code');
}

/** Plays samples once, through the speaker. */
export function playSamples(audio, samples) {
  const buffer = audio.createBuffer(1, samples.length, audio.sampleRate);
  buffer.copyToChannel(samples, 0);
  const source = audio.createBufferSource();
  source.buffer = buffer;
  source.connect(audio.destination);
  source.start();
}

/** The sound people hear before the sensors open: lower than the phone's, so it is never taken for it. */
export async function chime(audio) {
  const length = Math.floor(audio.sampleRate / 2);
  playSamples(audio, Float32Array.from({ length }, (_, n) => 0.5 * (1 - n / length) * Math.sin((2 * Math.PI * 660 * n) / audio.sampleRate)));
  await new Promise((resolve) => setTimeout(resolve, 600));
}

/** The last few seconds of sound, kept in memory. */
function recentSound(audio, stream) {
  const analyser = audio.createAnalyser();
  analyser.fftSize = WINDOW;
  audio.createMediaStreamSource(stream).connect(analyser);
  const heard = new Float32Array(WINDOW);
  const kept = new Float32Array(Math.ceil(KEEP_S * audio.sampleRate));
  let last = audio.currentTime;
  return {
    listen() {
      const fresh = Math.min(Math.round((audio.currentTime - last) * audio.sampleRate), WINDOW);
      last = audio.currentTime;
      analyser.getFloatTimeDomainData(heard);
      kept.copyWithin(0, fresh);
      kept.set(heard.subarray(WINDOW - fresh), kept.length - fresh);
      return kept;
    },
    clear() {
      heard.fill(0);
      kept.fill(0);
    },
  };
}

/**
 * Opens the camera and the microphone. Resolves with what they observe, and `stop`, which turns both
 * off and forgets everything.
 * @param {AudioContext} audio
 * @param {{onLost: () => void}} options onLost: a sensor was taken away or its permission withdrawn
 */
export async function openSensors(audio, { onLost }) {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: 'user', width: { ideal: 1280 } },
    // Filters meant for speech would remove the tones.
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  const sound = recentSound(audio, stream);
  const video = document.createElement('video');
  const stop = () => {
    for (const track of stream.getTracks()) track.stop();
    video.srcObject = null;
    sound.clear();
  };
  try {
    for (const track of stream.getTracks()) track.addEventListener('ended', onLost);
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await video.play();
    const reader = new window.BarcodeDetector({ formats: ['qr_code'] });
    return {
      stop,
      rate: audio.sampleRate,
      listen: sound.listen,
      /** The phone's code if it is in view now, else ''. */
      look: async () => (await reader.detect(video).catch(() => [])).map((c) => c.rawValue).find(isResponse) || '',
    };
  } catch (error) {
    stop();
    throw error;
  }
}
