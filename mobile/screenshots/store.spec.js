// Screenshots for the stores (STATUS M2): a family's secret, a request to approve and the secure
// hardware setup, on an iPhone (6.9"), an iPad (13") and an Android phone. Not part of the test run.
import { test, expect } from '@playwright/test';
import { createAndInvite, person } from '../../frontend/tests/helpers.js';

const DEVICES = [
  { name: 'iphone-6.9', platform: 'ios', hardware: 'secure-enclave', viewport: { width: 440, height: 956 }, deviceScaleFactor: 3 },
  { name: 'ipad-13', platform: 'ios', hardware: 'secure-enclave', viewport: { width: 1032, height: 1376 }, deviceScaleFactor: 2 },
  { name: 'android-phone', platform: 'android', hardware: 'strongbox', viewport: { width: 360, height: 640 }, deviceScaleFactor: 3 },
];

for (const device of DEVICES) {
  test(`store screenshots: ${device.name}`, async ({ browser }) => {
    const options = { viewport: device.viewport, deviceScaleFactor: device.deviceScaleFactor, isMobile: device.name !== 'ipad-13', hasTouch: true };
    const native = { platform: device.platform, hardware: device.hardware };
    const id = device.name.replace(/\W/g, '_');
    const shot = (page, n) => page.screenshot({ path: `_screenshots/${device.name}/${n}.png` });
    const me = await person(browser, `acct_shot_${id}`, 'Maya', options, { native });
    const wife = await person(browser, `acct_shotw_${id}`, 'Ruth', options, { native });
    const brother = await person(browser, `acct_shotb_${id}`, 'Omar', options, { native });
    await shot(me.page, '1-home');
    await createAndInvite(me, 'Safe deposit box PIN', [['wife', wife, 'Ruth'], ['brother', brother, 'Omar']]);
    await me.page.getByLabel('How many of them').selectOption('threshold');
    await me.page.getByLabel('How many must approve').fill('2');
    await me.page.getByLabel(/The secret/).fill('4471');
    await shot(me.page, '2-procedure');
    await me.page.getByRole('button', { name: 'Lock it' }).click();
    await expect(me.page.getByRole('heading', { name: 'What it takes to use it' })).toBeVisible();
    await shot(me.page, '3-secret');
    await me.page.getByLabel(/What for/).fill('Renew the lease on the box');
    await me.page.getByRole('button', { name: 'Ask' }).click();
    await expect(me.page.locator('#matching')).toBeVisible();
    const hash = new URL(me.page.url()).hash;
    await wife.page.evaluate((h) => { location.hash = h; }, hash);
    await expect(wife.page.getByRole('button', { name: 'Approve' })).toBeVisible();
    await shot(wife.page, '4-approve');
    for (const p of [me, wife, brother]) await p.context.close();
  });
}
