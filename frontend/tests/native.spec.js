// The native apps' hardware leaf keys (task M1, spec/native.md §2), with a stand-in for the shell:
// two custodians keep their keys in "hardware" that only answers the Diffie-Hellman step, and their
// shares still open a secret with the owner, who uses a passkey on the web.
import { test, expect } from '@playwright/test';
import { createAndInvite, person, refresh } from './helpers.js';

test('custodians with keys in secure hardware approve a reveal (M1)', async ({ browser }) => {
  test.setTimeout(120000);
  const me = await person(browser, 'acct_nme', 'Ivy');
  const wife = await person(browser, 'acct_nwife', 'Jo', {}, { native: { platform: 'ios', hardware: 'secure-enclave' } });
  const brother = await person(browser, 'acct_nbro', 'Kit', {}, { native: { platform: 'android', hardware: 'strongbox' } });
  await expect(wife.page.locator('ul.keys')).toContainText('in this device’s secure hardware');
  // Jo turns on notices on her phone: an FCM token, not a browser subscription.
  await wife.page.getByRole('button', { name: 'Turn on notices on this phone' }).click();
  await expect(wife.page.getByText('1 device gets notices about requests.')).toBeVisible();

  await createAndInvite(me, 'Locker code', [['wife', wife, 'Jo'], ['brother', brother, 'Kit']]);
  await me.page.getByLabel('How many of them').selectOption('threshold');
  await me.page.getByLabel('How many must approve').fill('2');
  await me.page.getByLabel(/The secret/).fill('7-7-31');
  await me.page.getByRole('button', { name: 'Lock it' }).click();
  await expect(me.page.getByRole('heading', { name: 'What it takes to use it' })).toBeVisible();

  await me.page.getByLabel(/What for/).fill('Gym bag');
  await me.page.getByRole('button', { name: 'Ask' }).click();
  await expect(me.page.locator('#matching')).toBeVisible();
  const requestPath = new URL(me.page.url()).hash;
  // Tapping the notice opens the request; a notice cannot send the app anywhere else.
  await wife.page.evaluate(() => window.njmTapNotice({ url: 'https://evil.example/' }));
  await wife.page.evaluate((url) => window.njmTapNotice({ url }), `/app/${requestPath}`);
  await expect(wife.page.getByRole('button', { name: 'Approve' })).toBeVisible();
  for (const who of [wife, brother]) {
    await who.page.evaluate((hash) => { location.hash = hash; }, requestPath);
    await who.page.getByRole('button', { name: 'Approve' }).click();
    await expect(who.page.getByText(`${who === wife ? 'Jo' : 'Kit'}: approved`)).toBeVisible({ timeout: 30000 });
    // One prompt per share, and the private key never left the "hardware".
    expect(await who.page.evaluate(() => window.njmAgreeCalls)).toBe(1);
  }

  await expect(async () => {
    await refresh(me.page);
    await expect(me.page.locator('#state')).toHaveText('State: ready', { timeout: 2000 });
  }).toPass({ timeout: 30000 });
  await me.page.getByRole('button', { name: 'Reveal' }).click();
  await expect(me.page.locator('#revealed')).toHaveText('7-7-31');
  for (const p of [me, wife, brother]) await p.context.close();
});

test('a share bound to a phone needs everyone to agree it could be lost for good (L3, D8)', async ({ browser }) => {
  test.setTimeout(120000);
  const me = await person(browser, 'acct_lme', 'Lou');
  const brother = await person(browser, 'acct_lbro', 'Max', {}, { native: { platform: 'android', hardware: 'strongbox' } });
  await createAndInvite(me, 'Deed box', [['brother', brother, 'Max']]);
  // Max must use the key that stays on his phone; Lou's passkey can be restored, his cannot.
  await me.page.getByLabel('Which of brother’s keys').selectOption({ label: 'only with “phone” (stays on that device)' });
  await expect(me.page.locator('.preview')).toContainText('Max (using phone)');
  await me.page.getByLabel(/The secret/).fill('DB-42');
  me.page.once('dialog', (d) => { expect(d.message()).toContain('gone for good'); d.accept(); });
  await me.page.getByRole('button', { name: 'Lock it' }).click();
  await expect(me.page.locator('#notice')).toContainText('Waiting for Max to agree');
  await expect(me.page.getByLabel(/The secret/)).toHaveValue('DB-42');

  // Max reads what he is agreeing to on his own device, and agrees; then Lou locks it.
  await refresh(brother.page);
  await expect(brother.page.locator('#final-loss')).toContainText('Lou agreed so far');
  await expect(brother.page.locator('#final-loss')).toContainText('Max (using phone)');
  await brother.page.getByRole('button', { name: 'I agree' }).click();
  await expect(brother.page.locator('#final-loss')).toHaveCount(0);
  await me.page.getByRole('button', { name: 'Lock it' }).click();
  await expect(me.page.getByRole('heading', { name: 'What it takes to use it' })).toBeVisible();
  await expect(me.page.locator('#final-loss')).toHaveCount(0);
  // A change starts from the procedure in force, Max's key choice included.
  await me.page.getByText('Change what it takes').click();
  await expect(me.page.getByLabel('Which of brother’s keys')).toHaveValue('label:phone');
  for (const p of [me, brother]) await p.context.close();
});
