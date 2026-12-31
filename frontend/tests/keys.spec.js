// Keys used in place in the app (task U1–U4, spec/inplace.md): three people make a key together,
// keep a document under it and open it with two approvals; and sign a message with a signing key.
// The phase 5 exit, in the browser.
import { test, expect } from '@playwright/test';
import { ed25519 } from '@noble/curves/ed25519.js';
import { hexToBytes } from '@noble/hashes/utils.js';
import { readFileSync } from 'node:fs';
import { createAndInvite, person, refresh } from './helpers.js';

/** The owner chooses "any 2 of us" and everyone adds their part of the key. */
async function makeKeyTogether(people) {
  const [me] = people;
  await me.page.getByLabel('How many of them').selectOption('threshold');
  await me.page.getByLabel('How many must approve').fill('2');
  await me.page.getByRole('button', { name: 'Make the key together' }).click();
  for (const who of people) {
    await refresh(who.page);
    await who.page.getByRole('button', { name: 'Add my part' }).click();
  }
  await refresh(me.page);
  await expect(me.page.locator('#public-key')).toBeVisible();
}

/** Opens a request page in each of the others' browsers. */
async function goTo(people, hash) {
  for (const who of people) await who.page.evaluate((h) => { location.hash = h; }, hash);
}

test('three people keep a document under a key nobody holds, and open it with two approvals (U1, U3, U4)', async ({ browser }) => {
  test.setTimeout(150000);
  const me = await person(browser, 'acct_kme', 'Ida');
  const wife = await person(browser, 'acct_kwife', 'Jon');
  const brother = await person(browser, 'acct_kbro', 'Kim');
  await createAndInvite(me, 'Family papers', [['wife', wife, 'Jon'], ['brother', brother, 'Kim']], { kind: 'A document safe' });
  await makeKeyTogether([me, wife, brother]);

  await me.page.getByLabel('Add a document').setInputFiles({ name: 'deed.txt', mimeType: 'text/plain', buffer: Buffer.from('Deed to the lake house') });
  await me.page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(me.page.locator('#documents')).toContainText('deed.txt');

  me.page.once('dialog', (dialog) => dialog.accept('Sell the lake house'));
  await me.page.getByRole('button', { name: 'Ask to open deed.txt' }).click();
  await expect(me.page.locator('dl.context')).toContainText('Open a document');
  const requestPath = new URL(me.page.url()).hash;
  await goTo([wife, brother], requestPath);
  for (const who of [wife, brother]) {
    await who.page.getByRole('button', { name: 'Approve' }).click();
    await expect(who.page.locator('#state')).toHaveText(/State: (open|ready)/);
  }
  await refresh(me.page);
  await me.page.getByRole('button', { name: 'Open the document' }).click();
  const link = me.page.locator('#download');
  await expect(link).toHaveText('Save deed.txt');
  const [download] = await Promise.all([me.page.waitForEvent('download'), link.click()]);
  expect(download.suggestedFilename()).toBe('deed.txt');
  expect(readFileSync(await download.path(), 'utf8')).toBe('Deed to the lake house');
  for (const p of [me, wife, brother]) await p.context.close();
});

test('three people sign a message with a key nobody holds (U2)', async ({ browser }) => {
  test.setTimeout(150000);
  // Lee's key is in StrongBox (M1): his share and his sealed nonces open through the hardware's dh step alone.
  const me = await person(browser, 'acct_sme', 'Lee', {}, { native: { platform: 'android', hardware: 'strongbox' } });
  const wife = await person(browser, 'acct_swife', 'Mae');
  const brother = await person(browser, 'acct_sbro', 'Ned');
  await createAndInvite(me, 'Family signing key', [['wife', wife, 'Mae'], ['brother', brother, 'Ned']], { kind: 'A signing key' });
  await makeKeyTogether([me, wife, brother]);
  const publicKey = await me.page.locator('#public-key').textContent();

  const message = 'We transfer the boat to Hana.';
  await me.page.getByLabel(/The message to sign/).fill(message);
  await me.page.getByLabel(/Why sign it/).fill('Boat title');
  await me.page.getByRole('button', { name: 'Ask to sign' }).click();
  await expect(me.page.locator('#sign-target')).toHaveText(message);
  await me.page.getByRole('button', { name: 'Take part in signing' }).click();
  const requestPath = new URL(me.page.url()).hash;
  await goTo([wife, brother], requestPath);
  for (const who of [wife, brother]) {
    await expect(who.page.locator('#sign-target')).toHaveText(message);
    await who.page.getByRole('button', { name: 'Approve' }).click();
  }
  // Whoever is in the session signs on their next visit. The button may show late, or only once the others'
  // nonces arrive: keep giving each person a visit until the signature is shown.
  await expect(async () => {
    for (const who of [me, wife, brother]) {
      await refresh(who.page);
      const sign = who.page.getByRole('button', { name: 'Sign now' });
      if (await sign.isVisible()) {
        await sign.click();
        await expect(sign).toHaveCount(0, { timeout: 15000 });
      }
    }
    await refresh(me.page);
    await expect(me.page.locator('#signature')).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 60000 });
  const signature = await me.page.locator('#signature').textContent();
  expect(await me.page.evaluate(() => window.njmAgreeCalls)).toBeGreaterThan(0);
  expect(ed25519.verify(hexToBytes(signature), new TextEncoder().encode(message), hexToBytes(publicKey))).toBe(true);
  for (const p of [me, wife, brother]) await p.context.close();
});
