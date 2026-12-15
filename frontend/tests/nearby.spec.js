// Anchors nearby (task M1, spec/anchors.md §2): an anchor in the app serves its codes as a link by
// NFC and Bluetooth. A tapped phone opens the link like any other, and the person confirms they are
// there; a phone can also read it by Bluetooth. The anchor checks the code as if it were typed.
import { test, expect } from '@playwright/test';
import { createAndInvite, person, refresh } from './helpers.js';

test('a tapped or Bluetooth-read anchor releases its share once the person confirms (M1)', async ({ browser }) => {
  test.setTimeout(120000);
  const me = await person(browser, 'acct_nfme', 'Uli', {}, { native: { platform: 'ios', hardware: 'secure-enclave' } });
  const wife = await person(browser, 'acct_nfwife', 'Vee');
  await createAndInvite(me, 'Safe', [['wife', wife, 'Vee']]);
  const secretPath = new URL(me.page.url()).hash;

  // The anchor is an old Android tablet running the app, signed in as Uli.
  const tablet = await person(browser, 'acct_nfme', 'Uli', {}, { existing: true, native: { platform: 'android', hardware: 'strongbox' } });
  await tablet.page.evaluate((hash) => { location.hash = hash; }, secretPath);
  await tablet.page.getByLabel('Short id for the place').fill('cabin');
  await tablet.page.getByLabel('Name of the place').fill('The cabin');
  await tablet.page.getByRole('button', { name: 'Pair this device' }).click();
  await expect(tablet.page.getByText(/tap your phone on this device/)).toBeVisible();

  await refresh(me.page);
  await me.page.getByLabel('How many of them').selectOption('any');
  await me.page.getByLabel('Only near a chosen place').check();
  await me.page.getByLabel(/The secret/).fill('Left 3, right 9');
  await me.page.getByRole('button', { name: 'Lock it' }).click();
  await expect(me.page.getByRole('heading', { name: 'What it takes to use it' })).toBeVisible();

  const ask = async (purpose) => {
    await me.page.evaluate((hash) => { location.hash = hash; }, secretPath);
    await me.page.getByLabel(/What for/).fill(purpose);
    await me.page.getByRole('button', { name: 'Ask' }).click();
    await expect(me.page.locator('#matching')).toBeVisible();
    const path = new URL(me.page.url()).hash;
    await wife.page.evaluate((hash) => { location.hash = hash; }, path);
    await wife.page.getByRole('button', { name: 'Approve' }).click();
    await expect(wife.page.locator('#state')).toHaveText('State: open');
    return path;
  };

  // NFC: the tablet serves a link with its current code; tapping opens it in Uli's app.
  const first = await ask('Passports');
  await expect.poll(() => tablet.page.evaluate(() => window.njmServed?.nfc || '')).toContain('/app/#/here/nfc/');
  const nfc = await tablet.page.evaluate(() => window.njmServed.nfc);
  await me.page.evaluate((url) => window.njmOpenUrl(url), nfc);
  await expect(me.page.getByRole('heading', { name: 'The cabin' })).toBeVisible();
  await expect(me.page.getByText(/tapped/)).toBeVisible();
  await me.page.getByRole('button', { name: 'I am at The cabin' }).click();
  await expect(tablet.page.getByText(/Passports — seen here, released/)).toBeVisible({ timeout: 20000 });
  await expect(async () => {
    await refresh(me.page);
    await expect(me.page.locator('#state')).toHaveText('State: ready', { timeout: 2000 });
  }).toPass({ timeout: 20000 });
  expect(new URL(me.page.url()).hash).toBe(first);

  // Bluetooth: Uli's phone reads the tablet's link instead.
  const second = await ask('Insurance papers');
  await expect.poll(() => tablet.page.evaluate(() => window.njmServed?.ble || '')).toContain(second.split('/r/')[1]);
  const ble = await tablet.page.evaluate(() => window.njmServed.ble);
  await me.page.evaluate((link) => { window.njmNearbyLink = link; }, ble);
  await me.page.evaluate((hash) => { location.hash = hash; }, second);
  await me.page.getByRole('button', { name: 'Read it from the anchor by Bluetooth' }).click();
  await expect(me.page.getByText(/found by Bluetooth/)).toBeVisible();
  await me.page.getByRole('button', { name: 'I am at The cabin' }).click();
  await expect(tablet.page.getByText(/Insurance papers — seen here, released/)).toBeVisible({ timeout: 20000 });

  // A link to another place, or a made-up one, sends nothing.
  await me.page.evaluate(() => { location.hash = '#/here/nfc/sec_nope/cabin/abc/ABCD2345'; });
  await expect(me.page.getByRole('heading', { name: 'Nothing to do here' })).toBeVisible();
  await me.page.evaluate(() => { location.hash = '#/here/typed/x/y/z/w'; });
  await expect(me.page.getByRole('heading', { name: 'Not an anchor link' })).toBeVisible();
  for (const p of [me, wife, tablet]) await p.context.close();
});

test('an anchor in a browser shows a QR code of its link; scanning it opens the confirm screen (W2)', async ({ browser }) => {
  test.setTimeout(90000);
  const me = await person(browser, 'acct_qrme', 'Wes');
  const wife = await person(browser, 'acct_qrwife', 'Xia');
  await createAndInvite(me, 'Locker', [['wife', wife, 'Xia']]);
  const secretPath = new URL(me.page.url()).hash;

  // A plain browser anchor: no NFC or Bluetooth, but the QR code is there.
  const tablet = await person(browser, 'acct_qrme', 'Wes', {}, { existing: true });
  await tablet.page.evaluate((hash) => { location.hash = hash; }, secretPath);
  await tablet.page.getByLabel('Short id for the place').fill('shed');
  await tablet.page.getByLabel('Name of the place').fill('The shed');
  await tablet.page.getByRole('button', { name: 'Pair this device' }).click();
  await expect(tablet.page.getByText(/own phone or scan the QR code/)).toBeVisible();
  await expect(tablet.page.locator('#anchor-qr')).toBeHidden();

  await refresh(me.page);
  await me.page.getByLabel('How many of them').selectOption('any');
  await me.page.getByLabel('Only near a chosen place').check();
  await me.page.getByLabel(/The secret/).fill('Combination 12-4');
  await me.page.getByRole('button', { name: 'Lock it' }).click();
  await expect(me.page.getByRole('heading', { name: 'What it takes to use it' })).toBeVisible();
  await me.page.getByLabel(/What for/).fill('Mower key');
  await me.page.getByRole('button', { name: 'Ask' }).click();
  await expect(me.page.locator('#matching')).toBeVisible();
  const requestPath = new URL(me.page.url()).hash;
  await wife.page.evaluate((hash) => { location.hash = hash; }, requestPath);
  await wife.page.getByRole('button', { name: 'Approve' }).click();
  await expect(wife.page.locator('#state')).toHaveText('State: open');

  // The QR code shows, and it encodes exactly the link with the current code.
  const qr = tablet.page.locator('#anchor-qr');
  await expect(qr.locator('svg')).toBeVisible({ timeout: 10000 });
  const link = await qr.getAttribute('data-link');
  expect(link).toContain(`/app/#/here/qr/`);
  expect(link).toContain(requestPath.split('/r/')[1]);
  const drawn = await tablet.page.evaluate(async (l) => {
    const { encodeQr, qrPath } = await import('/lib/packages/core/qr.js');
    return document.querySelector('#anchor-qr path').getAttribute('d') === qrPath(encodeQr(l));
  }, link);
  expect(drawn).toBe(true);

  // Wes's phone camera opens the link: the confirm screen says it was scanned.
  await me.page.evaluate((url) => { location.href = url; }, link);
  await expect(me.page.getByRole('heading', { name: 'The shed' })).toBeVisible();
  await expect(me.page.getByText(/scanned/)).toBeVisible();
  await me.page.getByRole('button', { name: 'I am at The shed' }).click();
  await expect(tablet.page.getByText(/Mower key — seen here, released/)).toBeVisible({ timeout: 20000 });
  await expect(tablet.page.locator('#anchor-qr')).toBeHidden();
  for (const p of [me, wife, tablet]) await p.context.close();
});

test('an anchor nobody touches rests: it shows no codes and asks rarely, until it is touched (P15)', async ({ browser }) => {
  test.setTimeout(90000);
  const me = await person(browser, 'acct_rsme', 'Yan');
  const wife = await person(browser, 'acct_rswife', 'Zoe');
  await createAndInvite(me, 'Boat', [['wife', wife, 'Zoe']]);
  const secretPath = new URL(me.page.url()).hash;
  const tablet = await person(browser, 'acct_rsme', 'Yan', {}, { existing: true });
  await tablet.page.evaluate((hash) => { location.hash = hash; }, secretPath);
  await tablet.page.getByLabel('Short id for the place').fill('dock');
  await tablet.page.getByLabel('Name of the place').fill('The dock');
  await tablet.page.getByRole('button', { name: 'Pair this device' }).click();
  await expect(tablet.page.getByText('No open requests.')).toBeVisible();

  await refresh(me.page);
  await me.page.getByLabel('How many of them').selectOption('any');
  await me.page.getByLabel('Only near a chosen place').check();
  await me.page.getByLabel(/The secret/).fill('Key under the mat');
  await me.page.getByRole('button', { name: 'Lock it' }).click();
  await me.page.getByLabel(/What for/).fill('A sail');
  await me.page.getByRole('button', { name: 'Ask' }).click();
  await expect(me.page.locator('#matching')).toBeVisible();

  // Five minutes without a touch: it rests, and says someone is asking.
  await tablet.page.evaluate(() => {
    const now = performance.now.bind(performance);
    performance.now = () => now() + 6 * 60_000;
  });
  await expect(tablet.page.getByText('Someone is asking. Touch this screen')).toBeVisible();
  await expect(tablet.page.locator('.code')).toHaveCount(0);
  await expect(tablet.page.locator('#anchor-qr')).toBeHidden();
  let calls = 0;
  tablet.page.on('request', (r) => { if (r.url().includes('/api/')) calls += 1; });
  await tablet.page.waitForTimeout(7000); // awake, it would have asked at least twice
  expect(calls).toBe(0);

  await tablet.page.locator('#resting').click();
  await expect(tablet.page.locator('.code')).toBeVisible();
  await expect(tablet.page.locator('#anchor-qr')).toBeVisible();
  for (const p of [me, wife, tablet]) await p.context.close();
});
