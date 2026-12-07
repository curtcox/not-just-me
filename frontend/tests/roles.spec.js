// Duress answers in the app (STATUS PL3, spec/requests.md §8): an approval with the duress PIN looks
// ordinary to the requester, and only the alerted custodian sees it and can stop it.
import { test, expect } from '@playwright/test';
import { createAndInvite, person, refresh } from './helpers.js';

test('a duress approval looks ordinary to the requester and alerts another custodian, who stops it (PL3)', async ({ browser }) => {
  test.setTimeout(120000);
  const me = await person(browser, 'acct_drme', 'Lou');
  const wife = await person(browser, 'acct_drwife', 'Mia');
  const brother = await person(browser, 'acct_drbro', 'Ned');
  await createAndInvite(me, 'Gate code', [['wife', wife, 'Mia'], ['brother', brother, 'Ned']]);
  await me.page.getByLabel('How many of them').selectOption('threshold');
  await me.page.getByLabel('How many must approve').fill('2');
  await me.page.getByLabel(/The secret/).fill('1979');
  await me.page.getByRole('button', { name: 'Lock it' }).click();
  await expect(me.page.getByRole('heading', { name: 'What it takes to use it' })).toBeVisible();

  // Mia sets her two PINs at home.
  await wife.page.evaluate(() => { location.hash = '#/'; });
  await wife.page.getByText('If someone forces you to approve').click();
  await wife.page.getByLabel('Ordinary PIN').fill('2468');
  await wife.page.getByLabel('Duress PIN').fill('1357');
  await wife.page.getByRole('button', { name: 'Save PINs' }).click();
  await expect(wife.page.getByText('Your approval PINs')).toBeVisible();

  await me.page.getByLabel(/What for/).fill('Let the plumber in');
  await me.page.getByRole('button', { name: 'Ask' }).click();
  await expect(me.page.locator('#matching')).toBeVisible();
  const hash = new URL(me.page.url()).hash;

  // Mia approves with the duress PIN; Ned approves as usual.
  await wife.page.evaluate((h) => { location.hash = h; }, hash);
  await wife.page.getByLabel('Your approval PIN').fill('1357');
  await wife.page.getByRole('button', { name: 'Approve' }).click();
  await expect(wife.page.locator('#state')).toHaveText('State: open');
  await expect(wife.page.locator('#duress')).toHaveCount(0);

  await brother.page.evaluate((h) => { location.hash = h; }, hash);
  await expect(brother.page.locator('#duress')).toContainText('Mia approved this under duress');
  await brother.page.getByRole('button', { name: 'Approve' }).click();
  await expect(brother.page.getByText('Ned: approved')).toBeVisible({ timeout: 30000 });

  // Lou sees two approvals and an ordinary wait, and nothing else.
  await expect(async () => {
    await refresh(me.page);
    await expect(me.page.getByText('Ned: approved')).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 30000 });
  await expect(me.page.getByText('Mia: approved')).toBeVisible();
  await expect(me.page.locator('#state')).toHaveText('State: open');
  await expect(me.page.locator('ul.small')).toContainText('Released no sooner than');
  await expect(me.page.locator('body')).not.toContainText('duress');

  await refresh(brother.page);
  brother.page.once('dialog', (d) => d.accept());
  await brother.page.locator('#stop-duress').click();
  await expect(brother.page.locator('#state')).toHaveText('State: vetoed');
  for (const p of [me, wife, brother]) await p.context.close();
});
