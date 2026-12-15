// Changes re-shared with a time witness taking part (task L2): the witness judges the change by its
// own clock and contributes its share, and the proposer signs the version it will hold. Nobody sees
// the value.
import { test, expect } from '@playwright/test';
import { createAndInvite, person } from './helpers.js';

test('a change to a secret the time witness keeps is re-shared without showing it (L2)', async ({ browser }) => {
  test.setTimeout(90000);
  const me = await person(browser, 'acct_wcme', 'Rae');
  const wife = await person(browser, 'acct_wcwife', 'Sol');
  await createAndInvite(me, 'Gate code', [['wife', wife, 'Sol']]);
  // Every day at any hour, so the test passes whenever it runs.
  await me.page.getByLabel('How many of them').selectOption('any');
  await me.page.getByLabel(/Only on certain days and hours/).check();
  for (const day of ['Sat', 'Sun']) await me.page.getByLabel(day, { exact: true }).check();
  await me.page.getByLabel('From').fill('00:00');
  await me.page.getByLabel('Until').fill('23:59');
  await me.page.getByLabel('Time zone').fill('America/Chicago');
  await me.page.getByLabel(/The secret/).fill('1357');
  await me.page.getByRole('button', { name: 'Lock it' }).click();
  await expect(me.page.getByRole('heading', { name: 'What it takes to use it' })).toBeVisible();

  // "All of us" is stricter, so Rae's proposal is enough under "any one of us"; the witness agrees.
  await me.page.getByText('Change what it takes').click();
  await me.page.getByLabel('How many of them').selectOption('all');
  await me.page.getByLabel(/Why\?/).fill('Both of us');
  await me.page.getByRole('button', { name: 'Propose the change' }).click();
  await expect(me.page.locator('#state')).toHaveText('State: ready');
  await expect(me.page.locator('.proposal')).toContainText('Nobody sees the secret to apply this');
  await me.page.getByRole('button', { name: 'Apply the change' }).click();
  await expect(me.page.locator('#state')).toHaveText('State: released');
  await me.page.getByRole('link', { name: 'Back to Gate code' }).click();
  await expect(me.page.locator('ul.preview').first()).toContainText('Rae and Sol must all approve');
  await expect(me.page.locator('ul.preview').first()).toContainText('checked by clock');
  for (const p of [me, wife]) await p.context.close();
});
