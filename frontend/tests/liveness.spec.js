// Dead man's switches in the native apps (task M1, spec/native.md §5): reminders scheduled on the
// phone before the switch could fire, a check-in each time the app opens once turned on, and links to
// notjustme.us/app/ opening at the same screen.
import { test, expect } from '@playwright/test';
import { createAndInvite, person } from './helpers.js';

test("the app reminds and checks in for a dead man's switch, and opens app links (M1)", async ({ browser }) => {
  test.setTimeout(90000);
  const me = await person(browser, 'acct_bgme', 'Rae', {}, { native: { platform: 'android', hardware: 'strongbox' } });
  const wife = await person(browser, 'acct_bgwife', 'Ola');
  await createAndInvite(me, 'Will', [['wife', wife, 'Ola']]);
  await me.page.getByLabel('How many of them').selectOption('any');
  await me.page.getByLabel(/a dead man's switch/).check();
  await me.page.getByLabel('Who must have gone quiet').selectOption({ label: 'Rae' });
  await me.page.getByLabel(/The secret/).fill('Under the stairs');
  await me.page.getByRole('button', { name: 'Lock it' }).click();
  await expect(me.page.getByRole('button', { name: "I'm well: check in" })).toBeVisible();
  const secretHash = new URL(me.page.url()).hash;

  // Coming back to the app schedules reminders a week and a day before the 30 days run out.
  await me.page.evaluate(() => window.njmResume());
  await expect.poll(() => me.page.evaluate(() => window.njmScheduled().length)).toBe(2);
  const reminders = await me.page.evaluate(() => window.njmScheduled());
  const days = reminders.map((r) => Math.round((Date.parse(r.schedule.at) - Date.now()) / 86400000)).sort((a, b) => a - b);
  expect(days).toEqual([23, 29]);
  expect(reminders[0].body).toContain('“Will”');

  // Tapping one opens the secret; a reminder cannot send the app anywhere else.
  await me.page.evaluate(() => { location.hash = '#/'; });
  await me.page.evaluate(() => window.njmTapReminder({ hash: 'javascript:alert(1)' }));
  await me.page.evaluate((hash) => window.njmTapReminder({ hash }), secretHash);
  await expect(me.page.getByRole('button', { name: "I'm well: check in" })).toBeVisible();
  await expect(me.page.locator('.checkin')).not.toContainText('You last checked in');

  // With the setting on, opening the app checks in.
  await me.page.evaluate(() => { location.hash = '#/'; });
  const checkInPath = `/api/v1${secretHash.replace('#/s/', '/secrets/')}/checkin`;
  const [checkIn] = await Promise.all([
    me.page.waitForResponse((response) => response.request().method() === 'POST'
      && new URL(response.url()).pathname === checkInPath),
    me.page.getByLabel(/Check in for me whenever I open this app/).check(),
  ]);
  expect(checkIn.status()).toBe(200);
  await me.page.evaluate((hash) => { location.hash = hash; }, secretHash);
  await expect(me.page.locator('.checkin')).toContainText('You last checked in');

  // An App Link opens the screen it names, and only links to the vault's own /app/ count.
  await me.page.evaluate(() => { location.hash = '#/'; });
  await me.page.evaluate((hash) => window.njmOpenUrl(`https://evil.example/app/${hash}`), secretHash);
  await expect(me.page.getByRole('heading', { name: 'Hello, Rae' })).toBeVisible();
  await me.page.evaluate((hash) => window.njmOpenUrl(`${location.origin}/app/${hash}`), secretHash);
  await expect(me.page.getByRole('button', { name: "I'm well: check in" })).toBeVisible();
  for (const p of [me, wife]) await p.context.close();
});
