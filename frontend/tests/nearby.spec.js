// Anchors nearby (STATUS M1, spec/anchors.md §2): an anchor in the app serves its codes as a link by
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
