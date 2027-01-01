// Checks by an anchor's camera and microphone (task place-challenge, spec/anchors.md §5). The camera and
// its code reader are stand-ins: a test gives the anchor what it "sees". The sound is real samples
// through WebAudio, so the anchor's listening is the code people run. Reading a code off a real phone
// and hearing one across a real room are for the pilot.
import { test, expect } from '@playwright/test';
import { createAndInvite, person, refresh } from './helpers.js';

/** A camera that sees what `njmSeen` says and a microphone that hears what `njmHear` plays. */
function fakeSenses() {
  window.njmSeen = '';
  window.njmTracks = [];
  window.BarcodeDetector = class {
    static getSupportedFormats = async () => ['qr_code'];
    detect = async () => (window.njmSeen ? [{ rawValue: window.njmSeen }] : []);
  };
  navigator.mediaDevices.getUserMedia = async () => {
    const audio = new AudioContext();
    const mic = audio.createMediaStreamDestination();
    const canvas = Object.assign(document.createElement('canvas'), { width: 64, height: 64 });
    canvas.getContext('2d').fillRect(0, 0, 64, 64);
    const stream = new MediaStream([...canvas.captureStream(5).getTracks(), ...mic.stream.getTracks()]);
    window.njmTracks = stream.getTracks();
    window.njmHear = async (nonce, text) => {
      const { soundOf, soundSamples } = await import('/lib/packages/core/sense.js');
      const samples = soundSamples(soundOf(nonce, text), audio.sampleRate);
      const buffer = audio.createBuffer(1, samples.length + audio.sampleRate / 2, audio.sampleRate);
      buffer.copyToChannel(samples, 0);
      const source = audio.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      source.connect(mic);
      source.start();
    };
    return stream;
  };
}

const live = (page) => page.evaluate(() => window.njmTracks.filter((t) => t.readyState === 'live').length);

test('an anchor releases its share once it has seen and heard the phone', async ({ browser }) => {
  test.setTimeout(150000);
  // This browser cannot read codes, as many cannot, so it is not offered the choice below.
  const me = await person(browser, 'acct_snme', 'Ann', {}, { prepare: (context) => context.addInitScript(() => { delete window.BarcodeDetector; }) });
  const wife = await person(browser, 'acct_snwife', 'Bea');
  await createAndInvite(me, 'Cellar', [['wife', wife, 'Bea']]);
  const secretPath = new URL(me.page.url()).hash;

  await expect(me.page.getByLabel('Name of the place')).toBeVisible();
  await expect(me.page.getByLabel(/Its camera and microphone may check/)).toBeHidden();
  const tablet = await person(browser, 'acct_snme', 'Ann', {}, { existing: true, prepare: (context) => context.addInitScript(fakeSenses) });
  await tablet.page.evaluate((hash) => { location.hash = hash; }, secretPath);
  await tablet.page.getByLabel('Short id for the place').fill('cellar');
  await tablet.page.getByLabel('Name of the place').fill('The cellar');
  await expect(tablet.page.getByLabel(/Its camera and microphone may check/)).not.toBeChecked();
  await tablet.page.getByLabel(/Its camera and microphone may check/).check();
  await tablet.page.getByRole('button', { name: 'Pair this device' }).click();
  await expect(tablet.page.getByText('No open requests.')).toBeVisible();

  await refresh(me.page);
  await me.page.getByLabel('How many of them').selectOption('any');
  await me.page.getByLabel('Only near a chosen place').check();
  await me.page.getByLabel('How the place is checked').selectOption('sensed:cellar');
  await expect(me.page.locator('.preview')).toContainText('phone seen and heard by a device kept there');
  await me.page.getByLabel(/The secret/).fill('Shelf 3');
  await me.page.getByRole('button', { name: 'Lock it' }).click();
  await expect(me.page.getByRole('heading', { name: 'What it takes to use it' })).toBeVisible();
  await me.page.getByLabel(/What for/).fill('Open the cellar');
  await me.page.getByRole('button', { name: 'Ask' }).click();
  await expect(me.page.locator('#matching')).toBeVisible();
  const requestPath = new URL(me.page.url()).hash;
  await expect(me.page.locator('#sense-how')).toContainText('At The cellar');
  await expect(me.page.getByLabel(/Code shown on the anchor/)).toHaveCount(0);
  await wife.page.evaluate((hash) => { location.hash = hash; }, requestPath);
  await wife.page.getByRole('button', { name: 'Approve' }).click();

  // The sensors stay off until someone at the anchor starts, and there are no codes to pass on.
  const check = tablet.page.getByRole('button', { name: 'Check Ann' });
  await expect(check).toBeVisible({ timeout: 10000 });
  await expect(tablet.page.locator('.code, #anchor-qr svg')).toHaveCount(0);
  await check.click();
  await expect(tablet.page.getByText(/camera and microphone will be on/)).toBeVisible();
  expect(await live(tablet.page)).toBe(0);
  await tablet.page.getByRole('button', { name: 'Cancel' }).click();
  await expect(tablet.page.locator('#sense-result')).toContainText('it was cancelled');

  // Cancelled while they are on: they go off, and the light with them.
  const begin = async () => {
    await check.click();
    await tablet.page.getByRole('button', { name: 'Start the check' }).click();
    await expect(tablet.page.locator('#capture-light')).toBeVisible();
    return new URL(await tablet.page.locator('#sense-qr').getAttribute('data-link'));
  };
  const first = await begin();
  expect(await live(tablet.page)).toBe(2);
  await tablet.page.getByRole('button', { name: 'Cancel' }).click();
  await expect(tablet.page.locator('#sense-result')).toContainText('it was cancelled');
  await expect(tablet.page.locator('#capture-light')).toHaveCount(0);
  expect(await live(tablet.page)).toBe(0);

  // A new challenge for the retry. What the tablet sends from here on must hold nothing it saw or heard.
  const sent = [];
  tablet.page.on('request', (r) => { if (r.method() !== 'GET') sent.push(r.postData() || ''); });
  const second = await begin();
  expect(second.hash).not.toBe(first.hash);
  await me.page.evaluate((hash) => { location.hash = hash; }, second.hash);
  await expect(me.page.getByRole('heading', { name: 'The cellar' })).toBeVisible();
  await me.page.getByRole('button', { name: 'Show my answer' }).click();
  const answer = await me.page.locator('#sense-code').getAttribute('data-answer');
  const nonce = second.hash.split('/').at(-1);

  // Seen but not heard, then heard with another challenge's sound: not enough.
  await tablet.page.evaluate((text) => { window.njmSeen = text; }, answer);
  await tablet.page.evaluate(([n, text]) => window.njmHear(n, text), [first.hash.split('/').at(-1), answer]);
  await tablet.page.waitForTimeout(4000);
  await expect(tablet.page.locator('#capture-light')).toBeVisible();
  await tablet.page.getByRole('button', { name: 'Cancel' }).click();
  expect(sent).toEqual([]);

  // Both, for the same challenge.
  const third = await begin();
  await me.page.evaluate((hash) => { location.hash = hash; }, third.hash);
  await me.page.getByRole('button', { name: 'Show my answer' }).click();
  const code = me.page.locator('#sense-code');
  await expect(code).toBeVisible();
  const text = await code.getAttribute('data-answer');
  expect(text).not.toBe(answer);
  expect(third.hash.split('/').at(-1)).not.toBe(nonce);
  await tablet.page.evaluate((t) => { window.njmSeen = t; }, text);
  await tablet.page.evaluate(([n, t]) => window.njmHear(n, t), [third.hash.split('/').at(-1), text]);
  await expect(tablet.page.getByText(/Open the cellar — seen here, released/)).toBeVisible({ timeout: 20000 });
  expect(await live(tablet.page)).toBe(0);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain('notjustme-release/1');
  expect(sent[0]).not.toContain(text);
  await expect(me.page.getByRole('heading', { name: 'Seen and heard at The cellar' })).toBeVisible({ timeout: 10000 });
  await me.page.getByRole('link', { name: 'Back to the request' }).click();
  await me.page.getByRole('button', { name: 'Reveal' }).click();
  await expect(me.page.locator('#revealed')).toHaveText('Shelf 3');
  for (const p of [me, wife, tablet]) await p.context.close();
});

test('the sensors go off when the anchor screen is left, and another person cannot answer', async ({ browser }) => {
  test.setTimeout(120000);
  const me = await person(browser, 'acct_slme', 'Cal');
  const wife = await person(browser, 'acct_slwife', 'Dot');
  await createAndInvite(me, 'Attic', [['wife', wife, 'Dot']]);
  const secretPath = new URL(me.page.url()).hash;
  const tablet = await person(browser, 'acct_slme', 'Cal', {}, { existing: true, prepare: (context) => context.addInitScript(fakeSenses) });
  await tablet.page.evaluate((hash) => { location.hash = hash; }, secretPath);
  await tablet.page.getByLabel('Short id for the place').fill('attic');
  await tablet.page.getByLabel('Name of the place').fill('The attic');
  await tablet.page.getByLabel(/Its camera and microphone may check/).check();
  await tablet.page.getByRole('button', { name: 'Pair this device' }).click();
  await expect(tablet.page.getByText('No open requests.')).toBeVisible();
  await refresh(me.page);
  await me.page.getByLabel('How many of them').selectOption('any');
  await me.page.getByLabel('Only near a chosen place').check();
  await me.page.getByLabel('How the place is checked').selectOption('sensed:attic');
  await me.page.getByLabel(/The secret/).fill('Box 2');
  await me.page.getByRole('button', { name: 'Lock it' }).click();
  await expect(me.page.getByRole('heading', { name: 'What it takes to use it' })).toBeVisible();
  await me.page.getByLabel(/What for/).fill('Old photos');
  await me.page.getByRole('button', { name: 'Ask' }).click();
  await expect(me.page.locator('#matching')).toBeVisible();

  await tablet.page.getByRole('button', { name: 'Check Cal' }).click({ timeout: 10000 });
  await tablet.page.getByRole('button', { name: 'Start the check' }).click();
  const link = new URL(await tablet.page.locator('#sense-qr').getAttribute('data-link'));
  // The place is for whoever asks, so the other person's phone has nothing to answer.
  await wife.page.evaluate((hash) => { location.hash = hash; }, link.hash);
  await expect(wife.page.getByRole('heading', { name: 'Nothing to do here' })).toBeVisible();
  expect(await live(tablet.page)).toBe(2);
  await tablet.page.evaluate(() => { location.hash = '#/'; });
  await expect.poll(() => live(tablet.page)).toBe(0);
  for (const p of [me, wife, tablet]) await p.context.close();
});
