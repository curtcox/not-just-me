// Deleting an account from the app (task M2): refused while a secret still needs the person, and
// done at once, with sign-out, when none does.
import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { createAndInvite, person } from './helpers.js';

test('a person deletes their account, but only once no secret needs them (M2)', async ({ browser }) => {
  test.setTimeout(90000);
  const me = await person(browser, 'acct_dlme', 'Pat');
  const friend = await person(browser, 'acct_dlfriend', 'Sam');
  await createAndInvite(me, 'Shed key', [['friend', friend, 'Sam']]);

  friend.page.on('dialog', (d) => d.accept());
  await friend.page.evaluate(() => { location.hash = '#/'; });
  await friend.page.getByText('Delete your account').click();
  await friend.page.getByRole('button', { name: 'Delete my account' }).click();
  await expect(friend.page.locator('#delete-result')).toContainText('First leave or destroy each secret');
  await expect(friend.page.locator('#delete-result').getByRole('link', { name: 'Shed key' })).toBeVisible();

  const loner = await person(browser, 'acct_dlloner', 'Lou');
  loner.page.on('dialog', (d) => d.accept());
  await loner.page.getByText('Delete your account').click();
  await loner.page.getByRole('button', { name: 'Delete my account' }).click();
  await expect(loner.page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  for (const p of [me, friend, loner]) await p.context.close();
});

test('a person downloads everything the vault holds about them (^ledger-export)', async ({ browser }) => {
  test.setTimeout(90000);
  const me = await person(browser, 'acct_exme', 'Pat');
  const friend = await person(browser, 'acct_exfriend', 'Sam');
  await createAndInvite(me, 'Shed key', [['friend', friend, 'Sam']]);
  await me.page.evaluate(() => { location.hash = '#/'; });
  await me.page.getByText('Download your data').click();
  await me.page.getByRole('button', { name: 'Gather my data' }).click();
  const [download] = await Promise.all([me.page.waitForEvent('download'), me.page.locator('#export-download').click()]);
  expect(download.suggestedFilename()).toBe('notjustme-export.json');
  const data = JSON.parse(readFileSync(await download.path(), 'utf8'));
  expect(data).toMatchObject({ format: 'notjustme-export/1', account: { account: expect.stringMatching(/^acct_exme/), name: 'Pat' }, billing: { entries: [] } });
  expect(data.secrets.map((s) => s.secret.label)).toEqual(['Shed key']);
  expect(data.secrets[0].audit.length).toBeGreaterThan(0);
  for (const p of [me, friend]) await p.context.close();
});
